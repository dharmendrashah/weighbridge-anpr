import { describe, expect, it } from 'vitest';
import { cameraHost, maskSecrets, readCameraSettings } from '../../src/camera/schema.js';

const URL1 = 'rtsp://admin:s3cret@172.19.22.2:554/live/ch0';
const on = (extra: object = {}): unknown => ({
  ledger: { enabled: true },
  cameras: { enabled: true, cameras: { 'lf-l': { url: URL1 } }, ...extra },
});

describe('readCameraSettings', () => {
  it('is off without a cameras key', () => {
    expect(readCameraSettings({ ledger: { enabled: true } })).toEqual({ kind: 'off' });
  });

  it('is off when cameras.enabled is false', () => {
    expect(readCameraSettings({ cameras: { enabled: false } })).toEqual({ kind: 'off' });
  });

  it('applies the defaults', () => {
    const r = readCameraSettings(on());
    expect(r.kind).toBe('on');
    if (r.kind !== 'on') return;
    expect(r.config).toMatchObject({
      engine: 'auto',
      skipFrames: 8,
      captureTimeoutMs: 10_000,
      minFrameBytes: 1_000_000,
      spoolMaxMb: 15_360,
      spoolMaxHours: 72,
      ledgerPath: '/app/data/ledger',
    });
    expect(r.config.cameras['lf-l']?.url).toBe(URL1);
  });

  it('refuses to start without the ledger (CM-N36)', () => {
    const r = readCameraSettings({ cameras: { enabled: true, cameras: {} } });
    expect(r).toMatchObject({ kind: 'error' });
    expect(JSON.stringify(r)).toContain('ledger.enabled');
  });

  it('refuses an unknown camera name, an unknown key and a non-rtsp url', () => {
    expect(readCameraSettings(on({ cameras: { left: { url: URL1 } } })).kind).toBe('error');
    expect(readCameraSettings(on({ surprise: 1 })).kind).toBe('error');
    expect(readCameraSettings(on({ cameras: { 'lf-l': { url: 'http://x' } } })).kind).toBe('error');
  });

  it('never repeats a password in the error', () => {
    const r = readCameraSettings(
      on({ cameras: { 'lf-l': { url: URL1.replace('rtsp', 'http') } } }),
    );
    expect(r.kind).toBe('error');
    expect(JSON.stringify(r)).not.toContain('s3cret');
  });

  it('takes the ledger path from the controller block', () => {
    const r = readCameraSettings({
      ...(on() as object),
      ledger: { enabled: true, path: '/x/led' },
    });
    expect(r.kind === 'on' && r.config.ledgerPath).toBe('/x/led');
  });
});

describe('readCameraSettings: site name and WhatsApp (the controller watchman block)', () => {
  const wa = {
    gatewayUrl: 'https://gw.example/send',
    contentSid: 'HX1',
    phoneNumbers: ['+96800000000'],
  };

  it('takes the weighbridge name and the watchman WhatsApp block', () => {
    const r = readCameraSettings({
      ...(on() as object),
      weighbridgeId: 'WB01',
      watchman: { whatsapp: wa },
    });
    expect(r.kind === 'on' && r.config.weighbridgeId).toBe('WB01');
    expect(r.kind === 'on' && r.config.whatsapp).toEqual({ ...wa, timeoutMs: 10_000 });
  });

  it('has no WhatsApp when the block is missing, null or wrong, and does not stop the cameras', () => {
    for (const watchman of [undefined, {}, { whatsapp: null }, { whatsapp: { gatewayUrl: 'x' } }]) {
      const r = readCameraSettings({ ...(on() as object), watchman });
      expect(r.kind).toBe('on');
      expect(r.kind === 'on' && r.config.whatsapp).toBeNull();
    }
  });

  it('uses a plain name when the weighbridge name is missing', () => {
    const r = readCameraSettings(on());
    expect(r.kind === 'on' && r.config.weighbridgeId).toBe('WB');
  });
});

describe('readCameraSettings: cameras.gcs', () => {
  const gcs = { bucket: 'linqhaul-production', keyFile: '/app/config/gcs-key.json' };

  it('has no upload unless cameras.gcs is set', () => {
    const r = readCameraSettings(on());
    expect(r.kind === 'on' && r.config.gcs).toBeUndefined();
  });

  it('applies the upload defaults', () => {
    const r = readCameraSettings(on({ gcs }));
    expect(r.kind === 'on' && r.config.gcs).toEqual({ ...gcs, prefix: 'vehicle-cycles' });
    expect(r.kind === 'on' && r.config.timeZone).toBe('Asia/Muscat');
    expect(r.kind === 'on' && r.config.uploadConcurrency).toBe(4);
  });

  it('takes a prefix, a time zone and a concurrency', () => {
    const r = readCameraSettings(
      on({ gcs: { ...gcs, prefix: 'test-cycles' }, timeZone: 'UTC', uploadConcurrency: 2 }),
    );
    expect(r.kind === 'on' && r.config.gcs?.prefix).toBe('test-cycles');
    expect(r.kind === 'on' && r.config.timeZone).toBe('UTC');
    expect(r.kind === 'on' && r.config.uploadConcurrency).toBe(2);
  });

  it('refuses a missing bucket, a prefix with a slash at the ends, an unknown key and a bad time zone', () => {
    for (const bad of [
      { gcs: { keyFile: gcs.keyFile } },
      { gcs: { ...gcs, prefix: '/x/' } },
      { gcs: { ...gcs, extra: 1 } },
      { gcs, timeZone: 'Mars/Base' },
    ]) {
      expect(readCameraSettings(on(bad)).kind).toBe('error');
    }
  });
});

describe('readCameraSettings: cameras.backend', () => {
  const gcs = { bucket: 'b', keyFile: '/k.json' };
  const backend = { url: 'https://backend.example/api/tms/camera/add-images', token: 'tok' };

  it('has no post unless cameras.backend is set', () => {
    const r = readCameraSettings(on({ gcs }));
    expect(r.kind === 'on' && r.config.backend).toBeUndefined();
  });

  it('takes the address and the token', () => {
    const r = readCameraSettings(on({ gcs, backend }));
    expect(r.kind === 'on' && r.config.backend).toEqual(backend);
  });

  it('needs the bucket, a full address and a token, and never repeats the token', () => {
    for (const bad of [
      { backend },
      { gcs, backend: { ...backend, url: 'not a url' } },
      { gcs, backend: { url: backend.url } },
      { gcs, backend: { ...backend, extra: 1 } },
    ]) {
      expect(readCameraSettings(on(bad)).kind).toBe('error');
    }
    const r = readCameraSettings(
      on({ gcs, backend: { ...backend, token: 'sekret-xyz', extra: 1 } }),
    );
    expect(r.kind).toBe('error');
    expect(JSON.stringify(r)).not.toContain('sekret-xyz');
  });
});

describe('cameraHost and maskSecrets', () => {
  it('gives the address in the url', () => {
    expect(cameraHost(URL1)).toBe('172.19.22.2');
  });

  it('hides the password in any text', () => {
    expect(maskSecrets(`failed ${URL1} twice, then ${URL1}`)).not.toContain('s3cret');
    expect(maskSecrets(`could not open ${URL1}: refused`)).toContain('admin:***@172.19.22.2');
  });
});
