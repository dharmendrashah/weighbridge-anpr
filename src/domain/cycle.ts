import { randomUUID } from 'node:crypto';
import { NO_RECORD, type AnprRecord } from './anpr-record.js';
import type { Side } from './side.js';
import type { VehicleNumber } from './vehicle-number.js';

export const CYCLE_STATES = [
  'ADMITTING',
  'OPENING_ENTRY',
  'AWAITING_POSITION',
  'SENDING_TO_KIOSK',
  'AWAITING_WEIGHMENT',
  'OPENING_EXIT',
  'AWAITING_CLEAR',
  'COMPLETED',
  'ABORTED',
] as const;
export type CycleState = (typeof CYCLE_STATES)[number];

export const ABORT_REASONS = [
  'entry_barrier_fault',
  'position_timeout',
  'vehicle_left',
  'kiosk_unreachable',
  'weighment_failed',
  'weighment_timeout',
  'exit_barrier_fault',
  'internal_error',
  'shutdown',
  'operator_reset',
] as const;
export type AbortReason = (typeof ABORT_REASONS)[number];

export const REJECT_REASONS = [
  'admitting',
  'busy',
  'side_mismatch',
  'relay_unsafe',
  'cooldown',
  'recent',
  'pad_occupied',
  'sensors_unknown',
  'held',
  // Ordered waiting (queue.enabled): why the plate is not given a 202 yet.
  'waiting_turn',
  'bridge_busy',
  'handover',
  'side_change',
  'middle_high',
  'exit_end_high',
  'skipped',
  'queue_full',
  'sensors_unreadable',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export const PHASES = [
  'admission',
  'openEntry',
  'position',
  'kioskPush',
  'weighment',
  'openExit',
  'clear',
] as const;
export type Phase = (typeof PHASES)[number];

export type CycleKind = 'full' | 'exit_only';
export type OperatorRequest = 'reset' | 'force';
export type DeadlineKind = 'position' | 'weighment' | 'clear';

export interface WeighmentOutcome {
  readonly kind: 'pass' | 'failed';
}

/** One-shot slot the kiosk callback resolves. The first outcome wins. */
export class WeighmentSlot {
  private current: WeighmentOutcome | null = null;

  get outcome(): WeighmentOutcome | null {
    return this.current;
  }

  resolve(outcome: WeighmentOutcome): boolean {
    if (this.current !== null) return false;
    this.current = outcome;
    return true;
  }
}

export type CycleOutcome =
  { readonly kind: 'completed' } | { readonly kind: 'aborted'; readonly reason: AbortReason };

/** Mutable record of one cycle. Owned by the coordinator, driven by the workflow. */
export class Cycle {
  readonly cycleId = randomUUID();
  readonly abort = new AbortController();
  readonly weighment = new WeighmentSlot();
  readonly phases: Partial<Record<Phase, number>> = {};
  state: CycleState = 'ADMITTING';
  pushStarted = false;
  pushStartedAtMs: number | null = null;
  kioskAttempt = 0;
  forced = false;
  /** Called while the middle sensor was high: positioned counts only after it has read not-high once. */
  awaitingFreshRise = false;
  /** The exit end read high while the truck was being weighed. */
  exitEndRose = false;
  faulted = false;
  operatorRequest: OperatorRequest | null = null;
  deadline: { kind: DeadlineKind; atMs: number } | null = null;
  done: Promise<void> = Promise.resolve();

  constructor(
    readonly number: VehicleNumber,
    readonly side: Side,
    readonly kind: CycleKind,
    readonly startedAtMs: number,
    /** The backend record ANPR matched for this plate. The kiosk's id is checked against it. */
    public expected: AnprRecord = NO_RECORD,
    /** For an exit-only cycle: the aborted cycle it finishes. */
    readonly lateOf: string | null = null,
  ) {}
}
