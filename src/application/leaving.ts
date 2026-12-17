import { entryEndIndex, type Side } from '../domain/side.js';
import type { CycleTrace } from './cycle-phase.js';
import type { SensorSnapshot } from './ports/platform-sensors.js';

export interface LeavingConfig {
  readonly pollIntervalMs: number;
  readonly clearStableMs: number;
  readonly handoverS: number;
  readonly sideChangeGapS: number;
}

/** Whose cycle ended, for the signs. `problem`: a print, weight or kiosk fault the operator must see. */
export interface LeavingSubject {
  readonly plate: string;
  readonly problem: boolean;
  /** Which cycle it was, for the `exited` phase line. */
  readonly trace?: CycleTrace;
}

export type LeavingBlock = 'bridge_busy' | 'handover' | 'side_change';

/**
 * What the bridge is doing after a cycle ended (14 §3.4, §3.7): a `passed` truck is still driving
 * off, an `aborted` one may still be standing on the platform. The coordinator's poller feeds it
 * one sensor read at a time. Pure: it never reads a sensor or a clock itself.
 */
export class Leaving {
  private lowSince: number | null = null;
  private lastMs: number | null = null;
  private stableAtMs: number | null = null;
  private readonly endSeenLow = [false, false];

  constructor(
    readonly kind: 'passed' | 'aborted',
    /** The side the cycle came from. */
    readonly side: Side,
    readonly atMs: number,
    private readonly cfg: LeavingConfig,
    readonly subject: LeavingSubject = { plate: '', problem: false },
  ) {}

  observe(snapshot: SensorSnapshot, nowMs: number): void {
    snapshot.ends.forEach((value, i) => {
      if (value === 'low' && i < this.endSeenLow.length) this.endSeenLow[i] = true;
    });
    if (snapshot.middle !== 'low') {
      this.lowSince = null;
      this.lastMs = null;
      return;
    }
    const gap = this.lastMs === null ? 0 : nowMs - this.lastMs;
    if (this.lowSince === null || gap > 3 * this.cfg.pollIntervalMs) this.lowSince = nowMs;
    this.lastMs = nowMs;
    if (this.stableAtMs === null && nowMs - this.lowSince >= this.cfg.clearStableMs) {
      this.stableAtMs = nowMs;
    }
  }

  /** The middle sensor has been low long enough: the truck has left the platform. */
  middleStable(): boolean {
    return this.lowSince !== null && this.lastMs !== null
      ? this.lastMs - this.lowSince >= this.cfg.clearStableMs
      : false;
  }

  /** Pass to a stable low middle, or null while it has not happened. */
  handoverMs(): number | null {
    return this.stableAtMs === null ? null : this.stableAtMs - this.atMs;
  }

  /** Why a head on `head` may not go yet, or null. The live sensor check (`bridgeFree`) is separate. */
  blocks(head: Side, nowMs: number): LeavingBlock | null {
    if (!this.middleStable()) return 'bridge_busy';
    if (this.kind === 'aborted') return null;
    if (nowMs - this.atMs < this.cfg.handoverS * 1000) return 'handover';
    if (head !== this.side) {
      const lowFor = this.lowSince === null ? 0 : nowMs - this.lowSince;
      if (!this.endSeenLow[entryEndIndex(head)] || lowFor < this.cfg.sideChangeGapS * 1000) {
        return 'side_change';
      }
    }
    return null;
  }

  /** Nothing is left to wait for, for a head on either side. */
  finished(nowMs: number): boolean {
    return this.blocks('LEFT', nowMs) === null && this.blocks('RIGHT', nowMs) === null;
  }
}
