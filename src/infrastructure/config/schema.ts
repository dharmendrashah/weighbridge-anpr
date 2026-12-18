import { isIP } from 'node:net';
import { z } from 'zod';
import { normaliseVehicleKey } from '../../domain/vehicle-number.js';
import { isTimeZone } from '../local-time.js';

const posInt = z.number().int().positive();
const nonNegInt = z.number().int().nonnegative();
const address = z.number().int().min(0).max(65535);
const attempts = z.number().int().min(1).max(10);

const ledUnit = z.strictObject({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(80),
});

const httpSchema = z.strictObject({
  host: z.string().min(1).default('0.0.0.0'),
  port: z.number().int().min(1).max(65535).default(8000),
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
  faultAfterS: nonNegInt.default(0),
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
  /** An ALSA device for `aplay -D`, such as `plughw:CARD=Audio,DEV=0`. Unset means ALSA's default. */
  device: z.string().min(1).optional(),
  clips: z
    .strictObject({
      /** The test clip, and the GO clip while `queue.enabled` is false. */
      moveForward: z.string().min(1).default('assets/audio/move-forward.wav'),
      // Ordered waiting (15 R3). A missing key means that clip is silent.
      goLeft: z.string().min(1).optional(),
      goRight: z.string().min(1).optional(),
      kiosk: z.string().min(1).optional(),
      exitLeft: z.string().min(1).optional(),
      exitRight: z.string().min(1).optional(),
      operator: z.string().min(1).optional(),
    })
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
  /** Used only when `queue.enabled` is true; `handoverS` then replaces `cooldownAfterReleaseS`. */
  handoverS: nonNegInt.default(15),
  handoverMaxS: posInt.default(120),
  sideChangeGapS: nonNegInt.default(10),
  attentionS: nonNegInt.default(60),
  weightCheckS: nonNegInt.default(30),
});

/** Ordered waiting (15 R2). Off by default: the old one-truck-at-a-time answers stay. */
const queueSchema = z.strictObject({
  enabled: z.boolean().default(false),
  ttlS: z.number().int().min(6).default(10),
  max: posInt.default(20),
  skipBlockS: nonNegInt.default(60),
  stallS: z.number().int().min(60).default(300),
});

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

const watchmanSchema = z.strictObject({
  enabled: z.boolean().default(true),
  intervalS: z.number().int().min(5).default(30),
  deviceDownAfterS: z.number().int().min(10).default(60),
  clearAfterS: nonNegInt.default(30),
  sensorStuckS: z.number().int().min(60).default(900),
  refusedAfterS: z.number().int().min(60).default(600),
  noVehicleAfterS: nonNegInt.default(10_800),
  reminderEveryS: z.number().int().min(60).default(1800),
  /** The no-vehicle message stays quiet in these hours. The default is the night in Oman. */
  quietHours: z
    .strictObject({
      from: clockTime,
      to: clockTime,
      timeZone: z.string().refine(isTimeZone, 'not a time zone name such as Asia/Muscat'),
    })
    .nullable()
    .default({ from: '00:00', to: '06:00', timeZone: 'Asia/Muscat' }),
  /** Off unless set. The gateway address and the numbers are site secrets, so they live only here. */
  whatsapp: z
    .strictObject({
      gatewayUrl: z.url({ protocol: /^https?$/ }),
      contentSid: z.string().min(1),
      phoneNumbers: z
        .array(z.string().regex(/^\+\d{8,15}$/, 'must look like +919800000000'))
        .min(1),
      timeoutMs: posInt.default(10_000),
    })
    .nullable()
    .default(null),
});

/** The event file for the checker ([18](../../../.docs/18-weighment-reconciliation.md)). Off unless enabled. */
const ledgerSchema = z.strictObject({
  enabled: z.boolean().default(false),
  path: z
    .string()
    .refine((p) => p.startsWith('/'), 'must be an absolute path')
    .default('/app/data/ledger'),
  maxBytes: z.number().int().min(1024).default(67_108_864),
  /** The site's day for the report. The site day runs from 06:00 to 06:00 the next morning. */
  timeZone: z
    .string()
    .refine(isTimeZone, 'not a time zone name such as Asia/Muscat')
    .default('Asia/Muscat'),
  /** Off unless set. Each morning, after `at`, the day that just ended is emailed with a CSV. */
  report: z
    .strictObject({
      at: clockTime.default('07:00'),
      to: z.array(z.email()).min(1),
      from: z.email(),
      smtp: z.strictObject({
        host: z.string().min(1),
        port: z.number().int().min(1).max(65_535),
        secure: z.boolean(),
        user: z.string().min(1),
        password: z.string().min(1),
        timeoutMs: posInt.default(20_000),
      }),
    })
    .nullable()
    .default(null),
  /** Off unless set. A read-only page on port 8090. With `token` it asks for that password; without, anyone who can reach the port sees it. See `createPageServer`. */
  page: z
    .strictObject({ token: z.string().min(16).optional() })
    .nullable()
    .default(null),
  /**
   * Off unless set. Every `intervalS` the controller asks the backend for `url` and writes
   * `backend_unreachable` / `backend_reachable`, so the report can name the outage hours.
   */
  backendProbe: z
    .strictObject({
      url: z.url({ protocol: /^https?$/ }),
      intervalS: z.number().int().min(10).default(60),
      timeoutMs: posInt.default(5000),
    })
    .nullable()
    .default(null),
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
    queue: queueSchema.prefault({}),
    watchman: watchmanSchema.prefault({}),
    ledger: ledgerSchema.prefault({}),
    /** Read and checked by the camera service (19), not here: a bad block must not stop the controller. */
    cameras: z.unknown().optional(),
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
    if (c.sensors.faultAfterS !== 0) {
      if (c.sensors.faultAfterS < 60) {
        issue(['sensors', 'faultAfterS'], 'must be 0 (off) or at least 60');
      } else if (c.sensors.faultAfterS * 1000 < 3 * c.sensors.idlePollIntervalMs) {
        issue(['sensors', 'faultAfterS'], 'must cover at least 3 x sensors.idlePollIntervalMs');
      }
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

    if (c.cycle.handoverS >= c.cycle.handoverMaxS) {
      issue(['cycle', 'handoverS'], 'must be below cycle.handoverMaxS');
    }
    if (c.queue.enabled && c.sensors.ends.length !== 2) {
      issue(['queue', 'enabled'], 'needs sensors.ends of exactly two entries (LEFT, RIGHT)');
    }

    if (c.led.enabled) {
      for (const side of ['left', 'right'] as const) {
        if (c.led[side] === undefined) issue(['led', side], 'required when led.enabled is true');
      }
    }
    if (
      (c.ledger.report !== null || c.ledger.page !== null || c.ledger.backendProbe !== null) &&
      !c.ledger.enabled
    ) {
      issue(
        ['ledger', 'enabled'],
        'must be true when ledger.report, ledger.page or ledger.backendProbe is set',
      );
    }
    const w = c.watchman;
    if (w.noVehicleAfterS !== 0 && w.noVehicleAfterS < 600) {
      issue(['watchman', 'noVehicleAfterS'], 'must be 0 (off) or at least 600');
    }
    if (w.quietHours !== null && w.quietHours.from === w.quietHours.to) {
      issue(['watchman', 'quietHours', 'to'], 'must differ from watchman.quietHours.from');
    }
    c.cycle.placeholderNumbers.forEach((value, i) => {
      if (normaliseVehicleKey(value) === null) {
        issue(['cycle', 'placeholderNumbers', i], 'normalises to an empty value');
      }
    });
  });

export type AppConfig = z.infer<typeof configSchema>;
