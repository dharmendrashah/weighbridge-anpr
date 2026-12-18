import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  maskSecrets,
  parseConfig,
} from '../../src/infrastructure/config/load-config.js';

const root = resolve(import.meta.dirname, '../..');
const example = JSON.parse(readFileSync(resolve(root, 'config.example.json'), 'utf8')) as Record<
  string,
  Record<string, unknown>
>;

function load(mutate: (c: Record<string, Record<string, unknown>>) => void = () => undefined) {
  const copy = structuredClone(example);
  mutate(copy);
  return parseConfig(JSON.stringify(copy), root);
}
const fails = (mutate: Parameters<typeof load>[0], text: string) =>
  expect(() => load(mutate)).toThrow(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

describe('config', () => {
  it('accepts the shipped example', () => {
    const c = load();
    expect(c.weighbridgeId).toBe('WB-01');
    expect(c.audio.clips.moveForward).toBe(resolve(root, 'assets/audio/move-forward.wav'));
  });

  it('applies the documented defaults', () => {
    const c = load((x) => {
      delete x.cycle;
      delete x.http?.host;
      delete x.adam?.timeoutMs;
      delete x.sensors?.pollIntervalMs;
    });
    expect(c.cycle).toMatchObject({
      positionStableMs: 5000,
      cooldownAfterReleaseS: 10,
      placeholderNumbers: ['0'],
    });
    expect(c.http.host).toBe('0.0.0.0');
    expect(c.adam.timeoutMs).toBe(2000);
    expect(c.sensors.pollIntervalMs).toBe(100);
  });

  it('rejects unknown keys and missing required keys', () => {
    fails((c) => (c.adam!.hots = 'x'), 'hots');
    fails((c) => delete c.adam!.host, 'adam.host');
    fails((c) => delete c.sensors!.ends, 'sensors.ends');
    fails((c) => delete c.auth, 'auth');
    fails((c) => delete c.http!.vehiclePassAllowFrom, 'vehiclePassAllowFrom');
  });

  it('sensors.faultAfterS is off by default and must be 0 or at least 60', () => {
    expect(load().sensors.faultAfterS).toBe(0);
    expect(load((c) => delete c.sensors!.faultAfterS).sensors.faultAfterS).toBe(0);
    expect(load((c) => (c.sensors!.faultAfterS = 900)).sensors.faultAfterS).toBe(900);
    fails((c) => (c.sensors!.faultAfterS = 30), 'sensors.faultAfterS');
    fails((c) => (c.sensors!.faultAfterS = -1), 'sensors.faultAfterS');
  });

  it('the queue is off by default and its keys have in-code defaults', () => {
    const c = load();
    expect(c.queue).toEqual({ enabled: false, ttlS: 10, max: 20, skipBlockS: 60, stallS: 300 });
    expect(c.cycle).toMatchObject({ handoverS: 15, handoverMaxS: 120, sideChangeGapS: 10 });
    expect(load((x) => delete x.queue).queue.enabled).toBe(false);
  });

  it('queue and handover rules', () => {
    fails((c) => (c.queue = { ttlS: 5 }), 'queue.ttlS');
    fails((c) => (c.queue = { max: 0 }), 'queue.max');
    fails((c) => (c.queue = { stallS: 30 }), 'queue.stallS');
    fails((c) => (c.cycle!.handoverS = 120), 'cycle.handoverS');
    expect(load((c) => (c.queue = { enabled: true })).queue.enabled).toBe(true);
    fails((c) => {
      c.queue = { enabled: true };
      c.sensors!.ends = [2];
    }, 'queue.enabled');
  });

  it('an explicit empty ends list is allowed', () => {
    expect(load((c) => (c.sensors!.ends = [])).sensors.ends).toEqual([]);
  });

  it('sensor and coil rules', () => {
    fails((c) => (c.sensors!.ends = [1, 2]), 'must not contain sensors.middle');
    fails((c) => (c.sensors!.ends = [2, 2]), 'duplicates');
    fails((c) => (c.barrier!.rightCoil = 16), 'must differ');
    fails((c) => (c.barrier!.leftCoil = 70000), 'barrier.leftCoil');
  });

  it('numeric ranges', () => {
    fails((c) => (c.barrier!.pulseMs = 50), 'barrier.pulseMs');
    fails((c) => (c.adam!.retryAttempts = 0), 'adam.retryAttempts');
    fails((c) => (c.kiosk!.retryAttempts = 11), 'kiosk.retryAttempts');
    fails((c) => (c.cycle!.positionTimeoutS = 0), 'cycle.positionTimeoutS');
    expect(load((c) => (c.cycle!.cooldownAfterReleaseS = 0)).cycle.cooldownAfterReleaseS).toBe(0);
  });

  it('stable windows are at least 3 polls and below their timeouts', () => {
    fails((c) => (c.cycle!.admissionClearMs = 200), 'at least 3 x sensors.pollIntervalMs');
    fails((c) => (c.cycle!.positionStableMs = 180_000), 'below cycle.positionTimeoutS');
    fails((c) => (c.cycle!.clearStableMs = 120_000), 'below cycle.clearTimeoutS');
  });

  it('IP allow-list, kiosk url', () => {
    fails((c) => (c.http!.vehiclePassAllowFrom = ['not-an-ip']), 'not an IP');
    expect(load((c) => (c.http!.vehiclePassAllowFrom = [])).http.vehiclePassAllowFrom).toEqual([]);
    fails((c) => (c.kiosk!.url = 'ftp://x'), 'kiosk.url');
    fails((c) => (c.kiosk!.url = 'kiosk'), 'kiosk.url');
  });

  it('the LED block is required only when enabled, audio takes no device', () => {
    fails((c) => delete c.led!.left, 'led.left');
    fails((c) => ((c.audio as Record<string, unknown>).left = { device: 'x' }), 'audio');
    const c = load((x) => {
      x.led = { enabled: false };
      x.audio = { enabled: false, clips: { moveForward: 'missing.wav' } };
    });
    expect(c.led.enabled).toBe(false);
  });

  it('the audio clip must exist when audio is enabled', () => {
    fails(
      (c) => ((c.audio!.clips as Record<string, string>).moveForward = 'nope.wav'),
      'file not found',
    );
  });

  it('the six ordered-waiting clips are optional, resolved, and checked when set', () => {
    expect(load().audio.clips.goLeft).toBeUndefined();
    const c = load((x) => {
      x.audio!.clips = {
        goLeft: 'assets/audio/move-forward.wav',
        operator: 'assets/audio/move-forward.wav',
      };
    });
    expect(c.audio.clips.goLeft).toBe(resolve(root, 'assets/audio/move-forward.wav'));
    expect(c.audio.clips.kiosk).toBeUndefined();
    fails(
      (x) => ((x.audio!.clips as Record<string, string>).kiosk = 'nope.wav'),
      'audio.clips.kiosk: file not found',
    );
  });

  it('placeholders are normalised', () => {
    expect(
      load((c) => (c.cycle!.placeholderNumbers = ['0000', 'unknown-1'])).cycle.placeholderNumbers,
    ).toEqual(['0', 'UNKNOWN1']);
    fails((c) => (c.cycle!.placeholderNumbers = ['--']), 'empty');
  });

  it('the watchman is on by default, quiet at night in Oman, with no phone push', () => {
    const c = load();
    expect(c.watchman.enabled).toBe(true);
    expect(c.watchman.deviceDownAfterS).toBe(60);
    expect(c.watchman.noVehicleAfterS).toBe(10_800);
    expect(c.watchman.quietHours).toEqual({ from: '00:00', to: '06:00', timeZone: 'Asia/Muscat' });
    expect(c.watchman.whatsapp).toBeNull();
  });

  it('the event file is off by default, with a path and a size limit', () => {
    expect(load().ledger).toEqual({
      enabled: false,
      path: '/app/data/ledger',
      maxBytes: 67_108_864,
      timeZone: 'Asia/Muscat',
      report: null,
      page: null,
      backendProbe: null,
    });
    expect(load((c) => (c.ledger = { enabled: true })).ledger.enabled).toBe(true);
    fails((c) => (c.ledger = { maxBytes: 100 }), 'ledger.maxBytes');
    fails((c) => (c.ledger = { timeZone: 'Mars/Base' }), 'ledger.timeZone');
    fails((c) => (c.ledger = { path: 'data/ledger' }), 'ledger.path');
    fails((c) => (c.ledger = { enabled: true, colour: 'red' }), 'colour');
  });

  it('the daily email needs the event file, an address and an SMTP account', () => {
    const report = (over: Record<string, unknown> = {}) => ({
      to: ['boss@example.test'],
      from: 'tms@example.test',
      smtp: { host: 'smtp.example.test', port: 465, secure: true, user: 'u', password: 'p' },
      ...over,
    });
    const on = (r: Record<string, unknown>) => (c: Record<string, Record<string, unknown>>) => {
      c.ledger = { enabled: true, report: r };
    };
    const ok = load(on(report())).ledger.report;
    expect(ok).toMatchObject({ at: '07:00', to: ['boss@example.test'] });
    expect(ok?.smtp.timeoutMs).toBe(20_000);
    fails(on(report({ to: [] })), 'ledger.report.to');
    fails(on(report({ to: ['not-an-address'] })), 'ledger.report.to');
    fails(on(report({ at: '7am' })), 'ledger.report.at');
    fails(on(report({ colour: 'red' })), 'colour');
    fails((c) => (c.ledger = { enabled: false, report: report() }), 'ledger.enabled');
  });

  it('the page can be open to anyone on the network: no token means no login', () => {
    expect(
      load((c) => {
        c.ledger = { enabled: true, page: {} };
      }).ledger.page,
    ).toEqual({});
  });

  it('the page needs the event file, and a token if given is at least 16 characters', () => {
    const page = (token: string) => (c: Record<string, Record<string, unknown>>) => {
      c.ledger = { enabled: true, page: { token } };
    };
    expect(load(page('0123456789abcdef')).ledger.page).toEqual({ token: '0123456789abcdef' });
    fails(page('short'), 'ledger.page.token');
    fails(
      (c) => (c.ledger = { enabled: false, page: { token: '0123456789abcdef' } }),
      'ledger.enabled',
    );
  });

  it('the backend probe needs the event file, an http url and sane times', () => {
    const probe =
      (over: Record<string, unknown> = {}) =>
      (c: Record<string, Record<string, unknown>>) => {
        c.ledger = {
          enabled: true,
          backendProbe: { url: 'https://backend.example.test', ...over },
        };
      };
    expect(load(probe()).ledger.backendProbe).toEqual({
      url: 'https://backend.example.test',
      intervalS: 60,
      timeoutMs: 5000,
    });
    fails(probe({ url: 'ftp://backend.example.test' }), 'ledger.backendProbe.url');
    fails(probe({ intervalS: 5 }), 'ledger.backendProbe.intervalS');
    fails(probe({ timeoutMs: 0 }), 'ledger.backendProbe.timeoutMs');
    fails(probe({ colour: 'red' }), 'colour');
    fails(
      (c) => (c.ledger = { enabled: false, backendProbe: { url: 'https://backend.example.test' } }),
      'ledger.enabled',
    );
  });

  it('checks the watchman ranges', () => {
    fails((c) => (c.watchman = { intervalS: 1 }), 'watchman.intervalS');
    fails((c) => (c.watchman = { noVehicleAfterS: 100 }), 'watchman.noVehicleAfterS');
    expect(load((c) => (c.watchman = { noVehicleAfterS: 0 })).watchman.noVehicleAfterS).toBe(0);
    fails(
      (c) => (c.watchman = { quietHours: { from: '25:00', to: '06:00', timeZone: 'UTC' } }),
      'HH:MM',
    );
    fails(
      (c) => (c.watchman = { quietHours: { from: '01:00', to: '06:00', timeZone: 'Mars/Base' } }),
      'time zone',
    );
    fails(
      (c) => (c.watchman = { quietHours: { from: '06:00', to: '06:00', timeZone: 'UTC' } }),
      'must differ',
    );
    expect(load((c) => (c.watchman = { quietHours: null })).watchman.quietHours).toBeNull();
  });

  it('accepts a WhatsApp gateway and hides it from the boot log', () => {
    const whatsapp = {
      gatewayUrl: 'https://gateway.example.com/send',
      contentSid: 'HX123',
      phoneNumbers: ['+919800000000'],
    };
    const c = load((x) => (x.watchman = { whatsapp }));
    expect(c.watchman.whatsapp?.timeoutMs).toBe(10_000);
    const masked = JSON.stringify(maskSecrets(c));
    expect(masked).not.toContain('gateway.example.com');
    expect(masked).not.toContain('+919800000000');
    expect(masked).not.toContain('HX123');
    fails(
      (x) => (x.watchman = { whatsapp: { ...whatsapp, phoneNumbers: ['0098'] } }),
      'must look like',
    );
    fails((x) => (x.watchman = { whatsapp: { ...whatsapp, phoneNumbers: [] } }), 'phoneNumbers');
  });

  it('hides the page password and the mail password from the boot log', () => {
    const c = load((x) => {
      x.ledger = {
        enabled: true,
        page: { token: 'page-password-0123' },
        report: {
          to: ['boss@example.test'],
          from: 'tms@example.test',
          smtp: {
            host: 'smtp.example.test',
            port: 465,
            secure: true,
            user: 'u',
            password: 'mail-pw-xyz',
          },
        },
      };
    });
    const masked = JSON.stringify(maskSecrets(c));
    expect(masked).not.toContain('page-password-0123');
    expect(masked).not.toContain('mail-pw-xyz');
  });

  it('reports bad JSON as a ConfigError', () => {
    expect(() => parseConfig('{', root)).toThrow(ConfigError);
  });

  it('masks secrets for the boot log', () => {
    const masked = JSON.stringify(maskSecrets(load()));
    expect(masked).not.toContain('change-me');
    expect(masked).toContain('***');
  });
});

describe('cameras key', () => {
  it('is accepted whatever it holds, so the camera service owns its shape', () => {
    expect(() => load((c) => (c.cameras = { enabled: true, anything: [1, 2] }))).not.toThrow();
    expect(() => load((c) => (c.cameras = { enabled: 'not even a boolean' }))).not.toThrow();
    expect(() => load()).not.toThrow();
  });

  it('is masked in full in the boot log', () => {
    const c = load((x) => (x.cameras = { cameras: { a: { url: 'rtsp://u:secret@1.2.3.4/x' } } }));
    expect(JSON.stringify(maskSecrets(c))).not.toContain('secret');
  });
});
