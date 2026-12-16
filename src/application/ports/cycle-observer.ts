import type { AbortReason, Phase, RejectReason } from '../../domain/cycle.js';
import type { Side } from '../../domain/side.js';

export interface CycleRecord {
  readonly cycleId: string;
  readonly number: string;
  readonly side: Side;
  readonly outcome: 'completed' | 'aborted';
  readonly reason: AbortReason | null;
  readonly forced: boolean;
  readonly kind: 'full' | 'exit_only';
  readonly totalMs: number;
  readonly phases: Readonly<Partial<Record<Phase, number>>>;
  readonly endedAtMs: number;
}

/** What the controller counts about the kiosk's result: `callback`, `scan` and `plate`. */
export type CheckKind = 'callback' | 'scan' | 'plate';

export type AdmissionResult = 'accepted' | 'idempotent' | RejectReason;

/** Narrow view of Metrics, so the coordinator never depends on it. */
export interface CycleObserver {
  cycleFinished(record: CycleRecord): void;
  /** `vehicle` is the truck the result is about, so the watchman can name who was affected. */
  admission(
    result: AdmissionResult,
    vehicle?: { readonly plate: string; readonly side: Side },
  ): void;
  checked(kind: CheckKind, result: string): void;
}

export const noopObserver: CycleObserver = {
  cycleFinished: () => undefined,
  admission: () => undefined,
  checked: () => undefined,
};
