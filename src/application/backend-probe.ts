import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';
import type { Reachable } from './ports/reachability.js';

/** Failed checks in a row before it counts as an outage. */
const DOWN_AFTER = 2;

/**
 * Checks every `intervalMs` that the backend answers, and writes `backend_unreachable` (with the
 * time of the first failed check) and `backend_reachable` to the event file. The report uses them
 * to tell a network outage apart from trucks the camera missed. It only asks, it never sends data.
 */
export class BackendProbe {
  private failures = 0;
  private since: string | null = null;
  private down = false;

  constructor(
    private readonly d: {
      reachable: Reachable;
      clock: Clock;
      logger: Logger;
      intervalMs: number;
      firstDelayMs: number;
    },
  ) {}

  async tick(): Promise<void> {
    const at = this.d.clock.wallIso();
    if (await this.d.reachable()) {
      if (this.down) this.d.logger.info('backend_reachable', { since: this.since });
      this.failures = 0;
      this.since = null;
      this.down = false;
      return;
    }
    this.failures += 1;
    this.since ??= at;
    if (!this.down && this.failures >= DOWN_AFTER) {
      this.down = true;
      this.d.logger.warn('backend_unreachable', { since: this.since });
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    await this.d.clock.sleep(this.d.firstDelayMs, signal);
    while (!signal.aborted) {
      await this.tick();
      await this.d.clock.sleep(this.d.intervalMs, signal);
    }
  }
}
