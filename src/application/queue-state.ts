import type { Side } from '../domain/side.js';
import type { QueueConfig } from './cycle-config.js';
import { logPhase } from './cycle-phase.js';
import { Leaving, type LeavingSubject } from './leaving.js';
import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';
import type { PlatformSensors } from './ports/platform-sensors.js';
import { WaitingList } from './waiting-list.js';

export type QueueAlert = 'bridge_not_clearing' | 'check_weight';

export interface QueueInfo {
  readonly waiting: readonly {
    readonly plate: string;
    readonly side: Side;
    readonly position: number;
    readonly waitingS: number;
  }[];
  /** Why the first in line has not been let in, from its last post. */
  readonly blocked: { readonly reason: string } | null;
  /** The list is not empty and nothing has moved for `queue.stallS`. */
  readonly stalled: { readonly cause: string } | null;
  readonly alerts: readonly QueueAlert[];
}

export interface QueueStateDeps {
  readonly sensors: PlatformSensors;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly pollIntervalMs: number;
  readonly clearStableMs: number;
  readonly queue: QueueConfig;
  /** A truck is on the bridge under a cycle: the handover no longer matters. */
  readonly cycleRunning: () => boolean;
}

/**
 * The state ordered waiting keeps besides the cycle: the waiting list, what the bridge is doing
 * after the last cycle (`Leaving`, with its poller) and the operator alerts (15 R2 steps 2b, 2c, 2e).
 */
export class QueueState {
  readonly waiting: WaitingList;
  private leaving: Leaving | null = null;
  private polling = false;
  private lastBlock: string | null = null;
  private lastProgressMs: number;
  private stallLogged = false;
  private notClearingLogged = false;
  private stopped = false;

  constructor(private readonly d: QueueStateDeps) {
    this.waiting = new WaitingList(d.queue);
    this.lastProgressMs = d.clock.monotonicMs();
  }

  /** The gate left by the last cycle, or null once the bridge is back to plain `bridgeFree`. */
  gate(): Leaving | null {
    return this.leaving;
  }

  noteBlock(reason: string | null): void {
    this.lastBlock = reason;
  }

  /** A `202` or a finished cycle: the line is moving. */
  noteProgress(): void {
    this.lastProgressMs = this.d.clock.monotonicMs();
    this.stallLogged = false;
  }

  stop(): void {
    this.stopped = true;
  }

  /** A new cycle took the bridge: what the last one left behind is history. */
  admitted(): void {
    this.leaving = null;
    this.lastBlock = null;
    this.noteProgress();
  }

  beginLeaving(kind: 'passed' | 'aborted', side: Side, subject?: LeavingSubject): void {
    const leaving = new Leaving(
      kind,
      side,
      this.d.clock.monotonicMs(),
      {
        pollIntervalMs: this.d.pollIntervalMs,
        clearStableMs: this.d.clearStableMs,
        handoverS: this.d.queue.handoverS,
        sideChangeGapS: this.d.queue.sideChangeGapS,
      },
      subject,
    );
    this.leaving = leaving;
    this.notClearingLogged = false;
    this.noteProgress();
    if (!this.polling) void this.poll();
  }

  /** One poller at `pollIntervalMs` for as long as there is something to learn. */
  private async poll(): Promise<void> {
    this.polling = true;
    try {
      let reported: Leaving | null = null;
      while (!this.stopped && this.leaving !== null && !this.d.cycleRunning()) {
        const leaving = this.leaving;
        const snapshot = await this.d.sensors.read();
        const now = this.d.clock.monotonicMs();
        if (this.leaving !== leaving || this.d.cycleRunning()) continue;
        leaving.observe(snapshot, now);
        const handoverMs = leaving.handoverMs();
        if (handoverMs !== null && reported !== leaving) {
          reported = leaving;
          this.d.logger.info('handover_done', {
            kind: leaving.kind,
            side: leaving.side,
            handoverMs,
            slow: handoverMs > (this.d.queue.handoverS + this.d.queue.weightCheckS) * 1000,
          });
          if (leaving.kind === 'passed' && leaving.subject.trace !== undefined) {
            logPhase(this.d.logger, leaving.subject.trace, 'exited');
          }
        }
        if (leaving.finished(now)) {
          this.leaving = null;
          break;
        }
        await this.d.clock.sleep(this.d.pollIntervalMs);
      }
    } catch (error) {
      this.d.logger.error('leaving_poll_failed', { error: String(error) });
    } finally {
      this.polling = false;
    }
  }

  info(exitEndRose: boolean): QueueInfo {
    const now = this.d.clock.monotonicMs();
    const list = this.waiting.list(now);
    const alerts: QueueAlert[] = [];
    const leaving = this.leaving;
    if (leaving !== null && !leaving.middleStable()) {
      const sinceMs = now - leaving.atMs;
      if (sinceMs > this.d.queue.handoverMaxS * 1000) {
        alerts.push('bridge_not_clearing');
        if (!this.notClearingLogged) {
          this.notClearingLogged = true;
          this.d.logger.error('bridge_not_clearing', { side: leaving.side, afterMs: sinceMs });
        }
      }
      if (
        leaving.kind === 'passed' &&
        sinceMs > (this.d.queue.handoverS + this.d.queue.weightCheckS) * 1000
      ) {
        alerts.push('check_weight');
      }
    }
    if (exitEndRose && !alerts.includes('check_weight')) alerts.push('check_weight');

    const stalled =
      list.length > 0 && now - this.lastProgressMs > this.d.queue.stallS * 1000
        ? { cause: this.lastBlock ?? 'unknown' }
        : null;
    if (stalled !== null && !this.stallLogged) {
      this.stallLogged = true;
      this.d.logger.error('queue_stalled', { cause: stalled.cause, waiting: list.length });
    }
    return {
      waiting: list.map((e, i) => ({
        plate: e.number.display,
        side: e.side,
        position: i + 1,
        waitingS: Math.round((now - e.firstSeenMs) / 1000),
      })),
      blocked: list.length > 0 && this.lastBlock !== null ? { reason: this.lastBlock } : null,
      stalled,
      alerts,
    };
  }
}
