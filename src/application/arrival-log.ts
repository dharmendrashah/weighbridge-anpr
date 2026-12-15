import type { Side } from '../domain/side.js';
import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';

/** What the coordinator tells it, nothing more. */
export interface ArrivalObserver {
  /** Every ANPR request, with how it was answered (`accepted` or a reject reason). */
  seen(key: string, side: Side, result: string): void;
  /** A weighment finished with a vehicle pass. */
  passed(key: string): void;
}

interface Entry {
  readonly side: Side;
  readonly firstMs: number;
  lastMs: number;
  posts: number;
  readonly gaps: number[];
  result: string;
}

/**
 * Log-only. Watches the camera's requests the way a waiting line would (first-seen order, gap
 * between retries, how long a truck waited) so the numbers behind the waiting design are real.
 * It never answers a request and never changes an outcome.
 */
export class ArrivalLog implements ArrivalObserver {
  private readonly live = new Map<string, Entry>();
  private readonly passes = new Map<string, number>();

  constructor(
    private readonly d: {
      clock: Clock;
      logger: Logger;
      /** A plate not seen for this long has left. */
      goneAfterS: number;
      /** A plate seen again this soon after its own pass is logged. */
      repeatWithinS: number;
    },
  ) {}

  seen(key: string, side: Side, result: string): void {
    const now = this.d.clock.monotonicMs();
    this.sweep(now);
    const existing = this.live.get(key);
    if (existing !== undefined) {
      existing.gaps.push(now - existing.lastMs);
      existing.lastMs = now;
      existing.posts += 1;
      existing.result = result;
      return;
    }
    const passedAt = this.passes.get(key);
    if (passedAt !== undefined && now - passedAt <= this.d.repeatWithinS * 1000) {
      this.d.logger.info('arrival_repeat_after_pass', {
        plate: key,
        sincePassS: Math.round((now - passedAt) / 1000),
      });
    }
    this.d.logger.info('arrival_first', { plate: key, side, ahead: this.live.size, result });
    this.live.set(key, { side, firstMs: now, lastMs: now, posts: 1, gaps: [], result });
  }

  passed(key: string): void {
    this.passes.set(key, this.d.clock.monotonicMs());
  }

  private sweep(now: number): void {
    for (const [key, e] of this.live) {
      if (now - e.lastMs <= this.d.goneAfterS * 1000) continue;
      this.live.delete(key);
      const gaps = e.gaps;
      this.d.logger.info('arrival_ended', {
        plate: key,
        side: e.side,
        posts: e.posts,
        lastResult: e.result,
        waitedS: Math.round((e.lastMs - e.firstMs) / 1000),
        ...(gaps.length > 0 && {
          gapMinMs: Math.min(...gaps),
          gapMaxMs: Math.max(...gaps),
          gapAvgMs: Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length),
        }),
      });
    }
    for (const [key, at] of this.passes) {
      if (now - at > this.d.repeatWithinS * 1000) this.passes.delete(key);
    }
  }
}
