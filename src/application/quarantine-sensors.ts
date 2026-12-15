import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';
import type { PlatformSensors, SensorSnapshot, SensorValue } from './ports/platform-sensors.js';

/** An end sensor that has to read low this many idle reads in a row before it is trusted again. */
const RESTORE_READS = 3;

/** The label operators see: `ends[0]` is S1, `ends[1]` is S3 (the middle sensor is S2). */
export const END_LABELS = ['S1', 'S3'] as const;
export const endLabel = (index: number): string => END_LABELS[index] ?? `E${index + 1}`;

/** The sensors reading high, as operator labels (S1, S2, S3). */
export const highLabels = (snapshot: SensorSnapshot): string[] => [
  ...snapshot.ends.flatMap((value, i) => (value === 'high' && i === 0 ? [endLabel(i)] : [])),
  ...(snapshot.middle === 'high' ? ['S2'] : []),
  ...snapshot.ends.flatMap((value, i) => (value === 'high' && i > 0 ? [endLabel(i)] : [])),
];

/**
 * Ignores an end sensor that has been high for `faultAfterS` with no truck on the weighbridge
 * (no running cycle). A truck cannot stand on an end sensor for that long: the sensor is stuck.
 * It only ever turns `high` into `low` for an end sensor. The middle sensor is never touched,
 * `unknown` is never turned into `low`, and a reading taken while a cycle runs never counts.
 */
export class QuarantineSensors implements PlatformSensors {
  private readonly highSince: (number | null)[];
  private readonly lowReads: number[];
  private readonly faulty = new Set<number>();
  private middleHighSince: number | null = null;

  constructor(
    private readonly inner: PlatformSensors,
    private readonly d: {
      clock: Clock;
      logger: Logger;
      faultAfterS: number;
      hasRunningCycle: () => boolean;
      endCount: number;
    },
  ) {
    this.highSince = Array.from({ length: d.endCount }, () => null);
    this.lowReads = Array.from({ length: d.endCount }, () => 0);
  }

  async read(): Promise<SensorSnapshot> {
    const raw = await this.inner.read();
    const now = this.d.clock.monotonicMs();
    const running = this.d.hasRunningCycle();
    if (running || raw.middle !== 'high') this.middleHighSince = null;
    else this.middleHighSince ??= now;
    const ends = raw.ends.map((value, i): SensorValue => {
      if (running) {
        this.highSince[i] = null;
        this.lowReads[i] = 0;
      } else {
        this.track(i, value, now);
      }
      return value === 'high' && this.faulty.has(i) ? 'low' : value;
    });
    return { middle: raw.middle, ends };
  }

  private track(i: number, value: SensorValue, now: number): void {
    if (value !== 'high') {
      this.highSince[i] = null;
      if (value === 'low' && this.faulty.has(i)) {
        this.lowReads[i] = (this.lowReads[i] ?? 0) + 1;
        if ((this.lowReads[i] ?? 0) >= RESTORE_READS) {
          this.faulty.delete(i);
          this.lowReads[i] = 0;
          this.d.logger.info('sensor_restored', { sensor: endLabel(i) });
        }
      } else {
        this.lowReads[i] = 0;
      }
      return;
    }
    this.lowReads[i] = 0;
    const since = this.highSince[i] ?? now;
    this.highSince[i] = since;
    if (this.d.faultAfterS > 0 && !this.faulty.has(i) && now - since >= this.d.faultAfterS * 1000) {
      this.faulty.add(i);
      this.d.logger.error('sensor_quarantined', {
        sensor: endLabel(i),
        highForS: Math.round((now - since) / 1000),
        note: 'ignored until it reads low; booms must stay off',
      });
    }
  }

  /** End sensors being ignored right now, as labels (S1, S3). */
  faultyLabels(): string[] {
    return [...this.faulty].sort().map(endLabel);
  }

  /** How long the middle sensor has read high with no running cycle, or null. */
  middleHighForS(): number | null {
    return this.middleHighSince === null
      ? null
      : Math.round((this.d.clock.monotonicMs() - this.middleHighSince) / 1000);
  }

  /** End sensors that are high with no truck but not yet quarantined, with how long. */
  suspectLabels(): { sensor: string; highForS: number }[] {
    const now = this.d.clock.monotonicMs();
    const out: { sensor: string; highForS: number }[] = [];
    this.highSince.forEach((since, i) => {
      if (since !== null && !this.faulty.has(i)) {
        out.push({ sensor: endLabel(i), highForS: Math.round((now - since) / 1000) });
      }
    });
    return out;
  }
}
