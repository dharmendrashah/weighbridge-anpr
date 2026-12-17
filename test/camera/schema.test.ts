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

describe('cameraHost and maskSecrets', () => {
  it('gives the address in the url', () => {
    expect(cameraHost(URL1)).toBe('172.19.22.2');
  });

  it('hides the password in any text', () => {
    expect(maskSecrets(`failed ${URL1} twice, then ${URL1}`)).not.toContain('s3cret');
    expect(maskSecrets(`could not open ${URL1}: refused`)).toContain('admin:***@172.19.22.2');
  });
});
