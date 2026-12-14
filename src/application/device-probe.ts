import type { DeviceKey, Metrics } from './metrics.js';
import type { Clock } from './ports/clock.js';
import type { Reachable } from './ports/reachability.js';

export interface ProbeTarget {
  readonly key: DeviceKey;
  readonly reachable: Reachable;
}

/**
 * While no cycle runs, checks every `intervalMs` that each device accepts a connection and records
 * it, so the operator screen shows ✓ or ✗ before the first vehicle. It only connects, it never
 * writes, and it stays quiet during a cycle so it cannot get in the way of a real write.
 */
export class DeviceProbe {
  constructor(
    private readonly d: {
      targets: readonly ProbeTarget[];
      isCycleActive: () => boolean;
      metrics: Metrics;
      clock: Clock;
      intervalMs: number;
      /** Lets the boot-time LED clear finish before the first check. */
      firstDelayMs: number;
    },
  ) {}

  async tick(): Promise<void> {
    if (this.d.isCycleActive()) return;
    await Promise.all(
      this.d.targets.map(async ({ key, reachable }) => {
        const started = this.d.clock.monotonicMs();
        const ok = await reachable();
        this.d.metrics.device(
          key,
          ok,
          this.d.clock.monotonicMs() - started,
          ok ? undefined : 'unreachable',
        );
      }),
    );
  }

  async run(signal: AbortSignal): Promise<void> {
    await this.d.clock.sleep(this.d.firstDelayMs, signal);
    while (!signal.aborted) {
      await this.tick();
      await this.d.clock.sleep(this.d.intervalMs, signal);
    }
  }
}
