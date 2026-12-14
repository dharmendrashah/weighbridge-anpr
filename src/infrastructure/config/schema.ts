import { isIP } from 'node:net';
import { z } from 'zod';
import { normaliseVehicleKey } from '../../domain/vehicle-number.js';

const posInt = z.number().int().positive();
const nonNegInt = z.number().int().nonnegative();
const address = z.number().int().min(0).max(65535);
const attempts = z.number().int().min(1).max(10);

const ledUnit = z.strictObject({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(80),
  username: z.string().min(1).default('admin'),
  password: z.string().min(1),
});
const audioUnit = z.strictObject({ device: z.string().min(1) });

const httpSchema = z.strictObject({
  host: z.string().min(1).default('0.0.0.0'),
  port: z.number().int().min(1).max(65535).default(8080),
  vehiclePassAllowFrom: z.array(z.string().refine((v) => isIP(v) !== 0, 'not an IP address')),
});

const adamSchema = z.strictObject({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(502),
  unitId: z.number().int().min(0).max(255).default(1),
  timeoutMs: posInt.default(2000),
  retryAttempts: attempts.default(3),
  retryBackoffMs: posInt.default(200),
});

const barrierSchema = z.strictObject({
  leftCoil: address,
  rightCoil: address,
  pulseMs: z.number().int().min(100).max(10_000).default(2000),
});

const sensorsSchema = z.strictObject({
  middle: address,
  ends: z.array(address),
  pollIntervalMs: posInt.default(100),
  idlePollIntervalMs: posInt.default(5000),
});

const ledSchema = z.strictObject({
  enabled: z.boolean().default(true),
  timeoutMs: posInt.default(3000),
  left: ledUnit.optional(),
  right: ledUnit.optional(),
});

const audioSchema = z.strictObject({
  enabled: z.boolean().default(true),
  playTimeoutMs: posInt.default(10_000),
  left: audioUnit.optional(),
  right: audioUnit.optional(),
  clips: z
    .strictObject({ moveForward: z.string().min(1).default('assets/audio/move-forward.wav') })
    .prefault({}),
});

const kioskSchema = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  timeoutMs: posInt.default(5000),
  retryAttempts: attempts.default(3),
  retryBackoffMs: posInt.default(1000),
});

const cycleSchema = z.strictObject({
  positionStableMs: posInt.default(5000),
  positionTimeoutS: posInt.default(180),
  weighmentTimeoutS: posInt.default(300),
  clearStableMs: posInt.default(3000),
  clearTimeoutS: posInt.default(120),
  admissionClearMs: posInt.default(1000),
  cooldownAfterReleaseS: nonNegInt.default(10),
  recentVehicleWindowS: nonNegInt.default(300),
  lateCallbackWindowS: nonNegInt.default(900),
  placeholderNumbers: z.array(z.string()).default(['0']),
});

export const configSchema = z
  .strictObject({
    weighbridgeId: z.string().min(1),
    logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    http: httpSchema,
    auth: z.strictObject({ anprToken: z.string().min(1) }),
    adam: adamSchema,
    barrier: barrierSchema,
    sensors: sensorsSchema,
    led: ledSchema.prefault({}),
    audio: audioSchema.prefault({}),
    kiosk: kioskSchema,
    cycle: cycleSchema.prefault({}),
  })
  .superRefine((c, ctx) => {
    const issue = (path: (string | number)[], message: string): void => {
      ctx.addIssue({ code: 'custom', path, message });
    };

    if (c.sensors.ends.includes(c.sensors.middle)) {
      issue(['sensors', 'ends'], 'must not contain sensors.middle');
    }
    if (new Set(c.sensors.ends).size !== c.sensors.ends.length) {
      issue(['sensors', 'ends'], 'must not contain duplicates');
    }
    if (c.barrier.leftCoil === c.barrier.rightCoil) {
      issue(['barrier', 'rightCoil'], 'must differ from barrier.leftCoil');
    }

    const minStable = 3 * c.sensors.pollIntervalMs;
    for (const key of ['positionStableMs', 'clearStableMs', 'admissionClearMs'] as const) {
      if (c.cycle[key] < minStable) {
        issue(['cycle', key], `must be at least 3 x sensors.pollIntervalMs (${minStable})`);
      }
    }
    if (c.cycle.positionStableMs >= c.cycle.positionTimeoutS * 1000) {
      issue(['cycle', 'positionStableMs'], 'must be below cycle.positionTimeoutS');
    }
    if (c.cycle.clearStableMs >= c.cycle.clearTimeoutS * 1000) {
      issue(['cycle', 'clearStableMs'], 'must be below cycle.clearTimeoutS');
    }

    if (c.led.enabled) {
      for (const side of ['left', 'right'] as const) {
        if (c.led[side] === undefined) issue(['led', side], 'required when led.enabled is true');
      }
    }
    if (c.audio.enabled) {
      for (const side of ['left', 'right'] as const) {
        if (c.audio[side] === undefined)
          issue(['audio', side], 'required when audio.enabled is true');
      }
    }

    c.cycle.placeholderNumbers.forEach((value, i) => {
      if (normaliseVehicleKey(value) === null) {
        issue(['cycle', 'placeholderNumbers', i], 'normalises to an empty value');
      }
    });
  });

export type AppConfig = z.infer<typeof configSchema>;
