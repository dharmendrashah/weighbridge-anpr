import type { CycleState, RejectReason } from '../domain/cycle.js';
import type { Side } from '../domain/side.js';

export interface AdmissionRequest {
  readonly key: string;
  readonly side: Side;
  readonly isPlaceholder: boolean;
}

export interface AdmissionSnapshot {
  readonly shuttingDown: boolean;
  readonly active: { readonly state: CycleState; readonly key: string; readonly side: Side } | null;
  readonly held: boolean;
  readonly relaySafe: boolean;
  readonly nowMs: number;
  readonly lastReleaseAtMs: number | null;
  readonly cooldownMs: number;
  readonly inRecentWindow: boolean;
}

export type AdmissionDecision =
  | { readonly kind: 'shutting_down' }
  | { readonly kind: 'idempotent' }
  | { readonly kind: 'accept' }
  | { readonly kind: 'reject'; readonly reason: RejectReason };

const reject = (reason: RejectReason): AdmissionDecision => ({ kind: 'reject', reason });

/** Checks 0 and 3 to 6 of 03-cycle-flow §2, in order. The sensor check (7) runs afterwards. */
export class AdmissionPolicy {
  decide(s: AdmissionSnapshot, req: AdmissionRequest): AdmissionDecision {
    if (s.shuttingDown) return { kind: 'shutting_down' };

    if (s.active !== null) {
      if (s.active.state === 'ADMITTING') return reject('admitting');
      if (req.isPlaceholder) return reject('busy');
      if (s.active.key !== req.key) return reject('busy');
      return s.active.side === req.side ? { kind: 'idempotent' } : reject('side_mismatch');
    }

    if (s.held) return reject('held');
    if (!s.relaySafe) return reject('relay_unsafe');
    if (
      s.lastReleaseAtMs !== null &&
      s.cooldownMs > 0 &&
      s.nowMs - s.lastReleaseAtMs < s.cooldownMs
    ) {
      return reject('cooldown');
    }
    if (!req.isPlaceholder && s.inRecentWindow) return reject('recent');
    return { kind: 'accept' };
  }
}
