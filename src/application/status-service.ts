import type { Side } from '../domain/side.js';
import type {
  ActiveCycleInfo,
  CycleCoordinator,
  GuardsInfo,
  RunMode,
} from './cycle-coordinator.js';
import type { QueueInfo } from './queue-state.js';
import type { MeteredSensors } from './metered.js';
import type { QuarantineSensors } from './quarantine-sensors.js';
import type { WatchedProblem, Watchman } from './watchman.js';
import type { DeviceKey, Metrics } from './metrics.js';
import type { BarrierController } from './ports/barrier-controller.js';
import type { Clock } from './ports/clock.js';
import type { LedgerStatus } from './ports/ledger-status.js';
import type { SensorValue } from './ports/platform-sensors.js';

export const SENSOR_STALE_MS = 400;

export interface DeviceSummary {
  readonly ok: boolean;
  readonly ageMs: number;
}

export interface StatusSnapshot {
  readonly checks: Readonly<Record<string, number>>;
  readonly ledger: LedgerStatus | null;
  readonly weighbridgeId: string;
  readonly version: string;
  readonly uptimeS: number;
  readonly mode: RunMode;
  readonly adam: {
    readonly online: boolean;
    readonly lastOkAgeMs: number | null;
    readonly relaySafe: boolean;
    readonly pendingOff: readonly number[];
  };
  readonly sensors: {
    readonly readAgeMs: number | null;
    readonly values: Readonly<Record<string, SensorValue>>;
    readonly sinceChangeMs: Readonly<Record<string, number>>;
    /** End sensors being ignored because they stayed high with no truck. */
    readonly faulty: readonly string[];
    /** End sensors high with no truck, not yet ignored. */
    readonly suspect: readonly { readonly sensor: string; readonly highForS: number }[];
  };
  readonly cycle: ActiveCycleInfo | null;
  readonly guards: GuardsInfo & {
    readonly lastAbort: { readonly reason: string; readonly ageMs: number } | null;
  };
  readonly watchman: readonly WatchedProblem[];
  readonly queue: QueueInfo | null;
  readonly devices: {
    readonly barrier: Readonly<Record<Side, 'idle' | 'pulsing'>>;
    readonly led: Readonly<Record<Side, DeviceSummary | null>>;
    readonly audio: Readonly<Record<Side, DeviceSummary | null>>;
    readonly kiosk: DeviceSummary | null;
  };
}

/** Sensor labels: the middle sensor is S2, the configured end sensors are S1 and S3. */
const END_LABELS = ['S1', 'S3'] as const;

export class StatusService {
  private readonly startedAtMs: number;

  constructor(
    private readonly d: {
      coordinator: CycleCoordinator;
      barrier: BarrierController;
      metrics: Metrics;
      sensors: MeteredSensors;
      quarantine: QuarantineSensors;
      watchman: Watchman | null;
      clock: Clock;
      weighbridgeId: string;
      version: string;
      ledger?: () => LedgerStatus;
    },
  ) {
    this.startedAtMs = d.clock.monotonicMs();
  }

  private summary(key: DeviceKey): DeviceSummary | null {
    const s = this.d.metrics.deviceStats(key);
    if (s === null || s.lastAtMs === null || s.lastOk === null) return null;
    return { ok: s.lastOk, ageMs: this.d.clock.monotonicMs() - s.lastAtMs };
  }

  async snapshot(): Promise<StatusSnapshot> {
    const { coordinator, barrier, metrics, sensors, clock } = this.d;
    let latest = sensors.latest();
    if (latest === null || latest.ageMs > SENSOR_STALE_MS) {
      await sensors.read();
      latest = sensors.latest();
    }

    const values: Record<string, SensorValue> = {};
    const sinceChangeMs: Record<string, number> = {};
    if (latest !== null) {
      const labelled: [string, SensorValue][] = [
        ['S2', latest.snapshot.middle],
        ...latest.snapshot.ends.map((v, i): [string, SensorValue] => [
          END_LABELS[i] ?? `E${i + 1}`,
          v,
        ]),
      ];
      labelled.forEach(([label, value], i) => {
        values[label] = value;
        sinceChangeMs[label] = latest.sinceChangeMs[i] ?? 0;
      });
    }

    const barrierStatus = barrier.status();
    const adam = metrics.adam();
    return {
      weighbridgeId: this.d.weighbridgeId,
      version: this.d.version,
      uptimeS: Math.floor((clock.monotonicMs() - this.startedAtMs) / 1000),
      mode: coordinator.mode(),
      adam: {
        online: adam.online,
        lastOkAgeMs: adam.lastOkAgeMs,
        relaySafe: barrier.isSafe(),
        pendingOff: barrierStatus.pendingOff,
      },
      sensors: {
        readAgeMs: latest?.ageMs ?? null,
        values,
        sinceChangeMs,
        faulty: this.d.quarantine.faultyLabels(),
        suspect: this.d.quarantine.suspectLabels(),
      },
      cycle: coordinator.activeInfo(),
      watchman: this.d.watchman?.problems() ?? [],
      queue: coordinator.queueInfo(),
      checks: metrics.checks(),
      ledger: this.d.ledger?.() ?? null,
      guards: { ...coordinator.guardsInfo(), lastAbort: metrics.lastAbort() },
      devices: {
        barrier: {
          LEFT: barrierStatus.pulsing.LEFT ? 'pulsing' : 'idle',
          RIGHT: barrierStatus.pulsing.RIGHT ? 'pulsing' : 'idle',
        },
        led: { LEFT: this.summary('led.LEFT'), RIGHT: this.summary('led.RIGHT') },
        audio: { LEFT: this.summary('audio.LEFT'), RIGHT: this.summary('audio.RIGHT') },
        kiosk: this.summary('kiosk'),
      },
    };
  }
}
