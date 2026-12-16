import { PHASES, type Phase } from '../domain/cycle.js';
import type { Side } from '../domain/side.js';
import type { Clock } from './ports/clock.js';
import type {
  AdmissionResult,
  CheckKind,
  CycleObserver,
  CycleRecord,
} from './ports/cycle-observer.js';

export type DeviceKey =
  | 'adam.read'
  | 'adam.write'
  | 'boom.LEFT'
  | 'boom.RIGHT'
  | 'led.LEFT'
  | 'led.RIGHT'
  | 'audio.LEFT'
  | 'audio.RIGHT'
  | 'kiosk';

export interface DeviceStats {
  readonly successes: number;
  readonly failures: number;
  readonly lastOk: boolean | null;
  readonly lastAtMs: number | null;
  readonly lastOkAtMs: number | null;
  /** When the current run of failures began, or null while the last answer was good. */
  readonly failingSinceMs: number | null;
  readonly lastLatencyMs: number | null;
  readonly lastError: string | null;
}

export interface Timing {
  readonly count: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
}

export interface StatsSnapshot {
  readonly cycles: {
    readonly total: number;
    readonly completed: number;
    readonly aborted: number;
    readonly forced: number;
    readonly byReason: Readonly<Record<string, number>>;
  };
  readonly admission: Readonly<Record<string, number>>;
  readonly http: Readonly<Record<string, number>>;
  readonly timings: Readonly<Record<'total' | Phase, Timing | null>>;
  readonly last: readonly CycleRecord[];
  readonly devices: Readonly<Partial<Record<DeviceKey, DeviceStats>>>;
}

const KEEP_CYCLES = 200;
/** Pad refusals further apart than this belong to two different streaks. */
const PAD_REFUSAL_GAP_MS = 300_000;

interface MutableDevice {
  successes: number;
  failures: number;
  lastOk: boolean | null;
  lastAtMs: number | null;
  lastOkAtMs: number | null;
  failingSinceMs: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
}

function timing(values: number[]): Timing | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const p50 = sorted[Math.max(0, Math.ceil(sorted.length * 0.5) - 1)] ?? 0;
  const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  return { count: sorted.length, avgMs: Math.round(sum / sorted.length), p50Ms: p50, p95Ms: p95 };
}

/** In-memory counters and the last 200 cycles. A restart resets them. */
export class Metrics implements CycleObserver {
  private readonly records: CycleRecord[] = [];
  private readonly admissionCounts: Record<string, number> = {};
  private readonly httpCounts: Record<string, number> = {};
  private readonly checkCounts: Record<string, number> = {};
  private readonly devices = new Map<DeviceKey, MutableDevice>();
  private lastAbortRecord: CycleRecord | null = null;
  private lastVehicleMs: number | null = null;
  private lastArrivalRecord: { plate: string; side: Side; atMs: number } | null = null;
  private padRefusals: { sinceMs: number; lastMs: number } | null = null;

  constructor(private readonly clock: Clock) {}

  cycleFinished(record: CycleRecord): void {
    this.records.push(record);
    if (this.records.length > KEEP_CYCLES) this.records.shift();
    if (record.outcome === 'aborted') this.lastAbortRecord = record;
  }

  admission(result: AdmissionResult, vehicle?: { plate: string; side: Side }): void {
    this.admissionCounts[result] = (this.admissionCounts[result] ?? 0) + 1;
    const now = this.clock.monotonicMs();
    this.lastVehicleMs = now;
    if (vehicle !== undefined) this.lastArrivalRecord = { ...vehicle, atMs: now };
    if (result === 'pad_occupied') {
      const p = this.padRefusals;
      this.padRefusals =
        p === null || now - p.lastMs > PAD_REFUSAL_GAP_MS
          ? { sinceMs: now, lastMs: now }
          : { sinceMs: p.sinceMs, lastMs: now };
    } else if (result === 'accepted') {
      this.padRefusals = null;
    }
  }

  checked(kind: CheckKind, result: string): void {
    const key = `${kind}.${result}`;
    this.checkCounts[key] = (this.checkCounts[key] ?? 0) + 1;
  }

  /** Kiosk callbacks, scan checks and plate checks since start, as `kind.result` counts. */
  checks(): Readonly<Record<string, number>> {
    return { ...this.checkCounts };
  }

  /** The middle sensor read high: a truck is on the bridge. */
  vehicleSeen(): void {
    this.lastVehicleMs = this.clock.monotonicMs();
  }

  /** The last ANPR request or truck on the middle sensor, or null since the controller started. */
  lastVehicleAtMs(): number | null {
    return this.lastVehicleMs;
  }

  /** The last truck the ANPR sent, with when it came. */
  lastArrival(): { plate: string; side: Side; atMs: number } | null {
    return this.lastArrivalRecord;
  }

  /** How long trucks have been refused because a sensor reads occupied, while it still goes on. */
  padRefusalStreak(): { forMs: number; lastAgeMs: number } | null {
    const p = this.padRefusals;
    if (p === null) return null;
    const now = this.clock.monotonicMs();
    return { forMs: now - p.sinceMs, lastAgeMs: now - p.lastMs };
  }

  http(route: string, status: number): void {
    const key = `${route} ${status}`;
    this.httpCounts[key] = (this.httpCounts[key] ?? 0) + 1;
  }

  device(key: DeviceKey, ok: boolean, latencyMs: number, error?: string): void {
    const now = this.clock.monotonicMs();
    const d: MutableDevice = this.devices.get(key) ?? {
      successes: 0,
      failures: 0,
      lastOk: null,
      lastAtMs: null,
      lastOkAtMs: null,
      failingSinceMs: null,
      lastLatencyMs: null,
      lastError: null,
    };
    if (ok) {
      d.successes += 1;
      d.lastOkAtMs = now;
      d.failingSinceMs = null;
    } else {
      d.failures += 1;
      d.lastError = error ?? 'failed';
      d.failingSinceMs ??= now;
    }
    d.lastOk = ok;
    d.lastAtMs = now;
    d.lastLatencyMs = latencyMs;
    this.devices.set(key, d);
  }

  deviceStats(key: DeviceKey): DeviceStats | null {
    const d = this.devices.get(key);
    return d ? { ...d } : null;
  }

  /** `online` follows the last ADAM request of either kind. */
  adam(): { online: boolean; lastOkAgeMs: number | null } {
    const now = this.clock.monotonicMs();
    const read = this.devices.get('adam.read');
    const write = this.devices.get('adam.write');
    const latest = [read, write]
      .filter((d): d is MutableDevice => d !== undefined && d.lastAtMs !== null)
      .sort((a, b) => (b.lastAtMs ?? 0) - (a.lastAtMs ?? 0))[0];
    const lastOk = Math.max(read?.lastOkAtMs ?? -Infinity, write?.lastOkAtMs ?? -Infinity);
    return {
      online: latest?.lastOk === true,
      lastOkAgeMs: Number.isFinite(lastOk) ? now - lastOk : null,
    };
  }

  lastAbort(): { reason: string; ageMs: number } | null {
    const r = this.lastAbortRecord;
    if (r === null) return null;
    return { reason: r.reason ?? 'unknown', ageMs: this.clock.monotonicMs() - r.endedAtMs };
  }

  record(cycleId: string): CycleRecord | undefined {
    return this.records.find((r) => r.cycleId === cycleId);
  }

  stats(): StatsSnapshot {
    const byReason: Record<string, number> = {};
    for (const r of this.records) {
      if (r.reason !== null) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
    }
    const completed = this.records.filter((r) => r.outcome === 'completed');
    const phaseTimings = Object.fromEntries(
      PHASES.map((p) => [
        p,
        timing(this.records.flatMap((r) => (r.phases[p] === undefined ? [] : [r.phases[p]]))),
      ]),
    ) as Record<Phase, Timing | null>;
    const devices: Partial<Record<DeviceKey, DeviceStats>> = {};
    for (const [key, d] of this.devices) devices[key] = { ...d };
    return {
      cycles: {
        total: this.records.length,
        completed: completed.length,
        aborted: this.records.length - completed.length,
        forced: this.records.filter((r) => r.forced).length,
        byReason,
      },
      admission: { ...this.admissionCounts },
      http: { ...this.httpCounts },
      timings: { total: timing(completed.map((r) => r.totalMs)), ...phaseTimings },
      last: [...this.records],
      devices,
    };
  }
}
