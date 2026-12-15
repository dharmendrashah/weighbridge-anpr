import type { Side } from '../domain/side.js';
import type { Metrics } from './metrics.js';
import type { AudioClip, AudioPlayer } from './ports/audio-player.js';
import type {
  BarrierController,
  BarrierResult,
  BarrierStatus,
} from './ports/barrier-controller.js';
import type { Clock } from './ports/clock.js';
import type { KioskClient } from './ports/kiosk-client.js';
import type { LedDisplay } from './ports/led-display.js';
import {
  allUnknown,
  sensorValues,
  type PlatformSensors,
  type SensorSnapshot,
  type SensorValue,
} from './ports/platform-sensors.js';

/** Thin decorators: same contract as the port they wrap, plus counters in Metrics. */

export class MeteredSensors implements PlatformSensors {
  private lastSnapshot: SensorSnapshot | null = null;
  private lastAtMs = 0;
  private values: SensorValue[] = [];
  private changedAtMs: number[] = [];

  constructor(
    private readonly inner: PlatformSensors,
    private readonly metrics: Metrics,
    private readonly clock: Clock,
  ) {}

  async read(): Promise<SensorSnapshot> {
    const started = this.clock.monotonicMs();
    const snapshot = await this.inner.read();
    const now = this.clock.monotonicMs();
    const ok = !allUnknown(snapshot);
    this.metrics.device('adam.read', ok, now - started, ok ? undefined : 'sensors unreadable');
    if (snapshot.middle === 'high') this.metrics.vehicleSeen();
    sensorValues(snapshot).forEach((value, i) => {
      if (this.values[i] !== value) this.changedAtMs[i] = now;
      this.values[i] = value;
    });
    this.lastSnapshot = snapshot;
    this.lastAtMs = now;
    return snapshot;
  }

  /** The last sample, with its age and the time each sensor last changed. */
  latest(): { snapshot: SensorSnapshot; ageMs: number; sinceChangeMs: number[] } | null {
    if (this.lastSnapshot === null) return null;
    const now = this.clock.monotonicMs();
    return {
      snapshot: this.lastSnapshot,
      ageMs: now - this.lastAtMs,
      sinceChangeMs: this.changedAtMs.map((t) => now - t),
    };
  }
}

export class MeteredBarrier implements BarrierController {
  constructor(
    private readonly inner: BarrierController,
    private readonly metrics: Metrics,
    private readonly clock: Clock,
  ) {}

  async open(side: Side, signal: AbortSignal): Promise<BarrierResult> {
    const started = this.clock.monotonicMs();
    const result = await this.inner.open(side, signal);
    const took = this.clock.monotonicMs() - started;
    const error = result === 'ok' ? undefined : 'pulse fault';
    this.metrics.device('adam.write', result === 'ok', took, error);
    this.metrics.device(`boom.${side}`, result === 'ok', took, error);
    return result;
  }
  isSafe(): boolean {
    return this.inner.isSafe();
  }
  forceOff(): void {
    this.inner.forceOff();
  }
  shutdown(budgetMs: number): Promise<void> {
    return this.inner.shutdown(budgetMs);
  }
  status(): BarrierStatus {
    return this.inner.status();
  }
}

export class MeteredLed implements LedDisplay {
  constructor(
    private readonly inner: LedDisplay,
    private readonly metrics: Metrics,
    private readonly clock: Clock,
  ) {}

  private async timed(side: Side, call: () => Promise<'ok' | 'failed'>): Promise<'ok' | 'failed'> {
    const started = this.clock.monotonicMs();
    const result = await call();
    this.metrics.device(`led.${side}`, result === 'ok', this.clock.monotonicMs() - started);
    return result;
  }
  show(side: Side, row1: string, row2?: string): Promise<'ok' | 'failed'> {
    return this.timed(side, () => this.inner.show(side, row1, row2));
  }
  clear(side: Side): Promise<'ok' | 'failed'> {
    return this.timed(side, () => this.inner.clear(side));
  }
}

export class MeteredAudio implements AudioPlayer {
  constructor(
    private readonly inner: AudioPlayer,
    private readonly metrics: Metrics,
    private readonly clock: Clock,
  ) {}

  async play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const started = this.clock.monotonicMs();
    const result = await this.inner.play(side, clip);
    this.metrics.device(`audio.${side}`, result === 'ok', this.clock.monotonicMs() - started);
    return result;
  }

  stop(): void {
    this.inner.stop();
  }
}

export class MeteredKiosk implements KioskClient {
  constructor(
    private readonly inner: KioskClient,
    private readonly metrics: Metrics,
    private readonly clock: Clock,
  ) {}

  async sendVehicleNumber(display: string, cycleId: string): Promise<'acked' | 'failed'> {
    const started = this.clock.monotonicMs();
    const result = await this.inner.sendVehicleNumber(display, cycleId);
    this.metrics.device('kiosk', result === 'acked', this.clock.monotonicMs() - started);
    return result;
  }
}
