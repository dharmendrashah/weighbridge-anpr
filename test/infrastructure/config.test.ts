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

  it('placeholders are normalised', () => {
    expect(
      load((c) => (c.cycle!.placeholderNumbers = ['0000', 'unknown-1'])).cycle.placeholderNumbers,
    ).toEqual(['0', 'UNKNOWN1']);
    fails((c) => (c.cycle!.placeholderNumbers = ['--']), 'empty');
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
