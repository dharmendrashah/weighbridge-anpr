import { z } from 'zod';

/** Bump when a response or request shape changes. The client refuses a server with another version. */
export const API_VERSION = 1;
export const ADMIN_SOCKET_PATH = '/run/wb/admin.sock';

export const OPERATOR_PATTERN = /^[A-Za-z0-9 ._-]{1,32}$/;

export const ERROR_CODES = [
  'invalid_request',
  'stale_cycle',
  'no_active_cycle',
  'not_allowed_in_state',
  'admitting',
  'stale_entry',
  'no_waiting',
  'middle_high',
  'shutting_down',
  'internal',
] as const;
export type AdminErrorCode = (typeof ERROR_CODES)[number];
export const errorSchema = z.object({ error: z.string() });

const side = z.enum(['LEFT', 'RIGHT']);
export type AdminSide = z.infer<typeof side>;
const sensorValue = z.enum(['high', 'low', 'unknown']);
const device = z.object({ ok: z.boolean(), ageMs: z.number() }).nullable();
const remaining = z.object({ number: z.string(), remainingMs: z.number() });

const watchedProblem = z.object({
  id: z.string(),
  kind: z.string(),
  side: side.nullable(),
  level: z.enum(['stop', 'check']),
  sinceMs: z.number(),
  header: z.string(),
  where: z.string().default(''),
  what: z.string(),
  means: z.string(),
  todo: z.string(),
  message: z.string(),
  details: z.string(),
});
export type AdminProblem = z.infer<typeof watchedProblem>;

export const statusSchema = z.object({
  apiVersion: z.literal(API_VERSION),
  weighbridgeId: z.string(),
  version: z.string(),
  uptimeS: z.number(),
  mode: z.enum(['RUNNING', 'HELD', 'SHUTTING_DOWN']),
  adam: z.object({
    online: z.boolean(),
    lastOkAgeMs: z.number().nullable(),
    relaySafe: z.boolean(),
    pendingOff: z.array(z.number()),
  }),
  sensors: z.object({
    readAgeMs: z.number().nullable(),
    values: z.record(z.string(), sensorValue),
    sinceChangeMs: z.record(z.string(), z.number()),
    faulty: z.array(z.string()).default([]),
    suspect: z.array(z.object({ sensor: z.string(), highForS: z.number() })).default([]),
  }),
  cycle: z
    .object({
      cycleId: z.string(),
      state: z.string(),
      kind: z.enum(['full', 'exit_only']),
      side,
      number: z.string(),
      elapsedMs: z.number(),
      deadline: z.object({ kind: z.string(), remainingMs: z.number() }).nullable(),
      kioskAttempt: z.number(),
      operatorRequest: z.enum(['reset', 'force']).nullable(),
    })
    .nullable(),
  watchman: z.array(watchedProblem).default([]),
  queue: z
    .object({
      waiting: z.array(
        z.object({ plate: z.string(), side, position: z.number(), waitingS: z.number() }),
      ),
      blocked: z.object({ reason: z.string() }).nullable(),
      stalled: z.object({ cause: z.string() }).nullable(),
      alerts: z.array(z.string()),
    })
    .nullable()
    .default(null),
  checks: z.record(z.string(), z.number()).default({}),
  ledger: z
    .object({
      ok: z.boolean(),
      queued: z.number(),
      dropped: z.number(),
      lastErrorAt: z.string().nullable(),
    })
    .nullable()
    .default(null),
  guards: z.object({
    cooldownRemainingMs: z.number(),
    recent: z.array(remaining),
    lateWindow: remaining.nullable(),
    lastAbort: z.object({ reason: z.string(), ageMs: z.number() }).nullable(),
  }),
  devices: z.object({
    barrier: z.object({ LEFT: z.enum(['idle', 'pulsing']), RIGHT: z.enum(['idle', 'pulsing']) }),
    led: z.object({ LEFT: device, RIGHT: device }),
    audio: z.object({ LEFT: device, RIGHT: device }),
    kiosk: device,
  }),
});
export type AdminStatus = z.infer<typeof statusSchema>;

const timing = z
  .object({ count: z.number(), avgMs: z.number(), p50Ms: z.number().default(0), p95Ms: z.number() })
  .nullable();
export const cycleRecordSchema = z.object({
  cycleId: z.string(),
  number: z.string(),
  side,
  outcome: z.enum(['completed', 'aborted']),
  reason: z.string().nullable(),
  forced: z.boolean(),
  kind: z.enum(['full', 'exit_only']),
  totalMs: z.number(),
  phases: z.record(z.string(), z.number()),
  endedAtMs: z.number(),
});
export type AdminCycleRecord = z.infer<typeof cycleRecordSchema>;

export const statsSchema = z.object({
  cycles: z.object({
    total: z.number(),
    completed: z.number(),
    aborted: z.number(),
    forced: z.number(),
    byReason: z.record(z.string(), z.number()),
  }),
  admission: z.record(z.string(), z.number()),
  http: z.record(z.string(), z.number()),
  timings: z.record(z.string(), timing),
  last: z.array(cycleRecordSchema),
  devices: z.record(
    z.string(),
    z.object({
      successes: z.number(),
      failures: z.number(),
      lastOk: z.boolean().nullable(),
      lastLatencyMs: z.number().nullable(),
      lastError: z.string().nullable(),
    }),
  ),
});
export type AdminStats = z.infer<typeof statsSchema>;

export const eventsSchema = z.object({
  events: z.array(
    z.object({
      seq: z.number(),
      ts: z.string(),
      level: z.enum(['debug', 'info', 'warn', 'error']),
      event: z.string(),
      fields: z.record(z.string(), z.unknown()),
    }),
  ),
  lastSeq: z.number(),
});
export type AdminEvents = z.infer<typeof eventsSchema>;

const barrierResult = z.enum(['ok', 'fault']);
export const sideBody = z.object({ side });
export const cycleBody = z.object({ cycleId: z.string().min(1) });
export const holdBody = z.object({ held: z.boolean() });
export const guardsBody = z.object({
  cooldown: z.boolean(),
  recent: z.boolean(),
  lateWindow: z.boolean(),
});
export const skipBody = z.object({ plate: z.string().min(1), side });
export const callNextBody = z.object({ force: z.boolean().default(false) });
export const ledBody = z.object({ side, text: z.string().max(200) });

export const openResultSchema = z.object({ result: barrierResult });
export const openBothResultSchema = z.object({ left: barrierResult, right: barrierResult });
export const relaysOffResultSchema = z.object({ pending: z.array(z.string()) });
export const okSchema = z.object({ ok: z.boolean() });
export const holdResultSchema = z.object({ mode: z.enum(['RUNNING', 'HELD', 'SHUTTING_DOWN']) });
export const emergencyResultSchema = z.object({
  held: z.boolean(),
  cycleReset: z.boolean(),
  left: barrierResult,
  right: barrierResult,
});
