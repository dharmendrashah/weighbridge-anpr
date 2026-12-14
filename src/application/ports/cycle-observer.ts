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

export type AdmissionResult = 'accepted' | 'idempotent' | RejectReason;

/** Narrow view of Metrics, so the coordinator never depends on it. */
export interface CycleObserver {
  cycleFinished(record: CycleRecord): void;
  admission(result: AdmissionResult): void;
}

export const noopObserver: CycleObserver = {
  cycleFinished: () => undefined,
  admission: () => undefined,
};
