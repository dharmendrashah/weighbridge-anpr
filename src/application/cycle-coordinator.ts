import { firstWins, NO_RECORD, type AnprRecord } from '../domain/anpr-record.js';
import { Cycle, type CycleOutcome, type RejectReason } from '../domain/cycle.js';
import { plateAgreement, samePlate, scanCheck } from '../domain/scan-check.js';
import type { Side } from '../domain/side.js';
import { StableCondition } from '../domain/stable-condition.js';
import { normaliseVehicleKey, type VehicleNumber } from '../domain/vehicle-number.js';
import type { WaitingEntry } from './waiting-list.js';
import { AdmissionPolicy } from './admission-policy.js';
import { bridgeFree } from './bridge-gate.js';
import type { SignView } from './driver-signs.js';
import { logPhase, traceOf } from './cycle-phase.js';
import { QueueState, type QueueInfo } from './queue-state.js';
import type { CycleConfig } from './cycle-config.js';
import type { CycleWorkflow } from './cycle-workflow.js';
import type { BarrierController } from './ports/barrier-controller.js';
import type { Clock } from './ports/clock.js';
import type { ArrivalObserver } from './arrival-log.js';
import { noopObserver, type CycleObserver } from './ports/cycle-observer.js';
import type { LedDisplay } from './ports/led-display.js';
import type { LogFields, Logger } from './ports/logger.js';
import {
  allLow,
  allUnknown,
  anyHigh,
  type PlatformSensors,
  type SensorSnapshot,
} from './ports/platform-sensors.js';

export type SubmitResult =
  | { readonly status: 'accepted'; readonly cycleId: string }
  | {
      readonly status: 'rejected';
      readonly reason: RejectReason;
      /** Ordered waiting only: where the plate stands (1 is first in line). */
      readonly position?: number;
    }
  | { readonly status: 'shutting_down' };

export interface WeighmentReport {
  readonly kind: 'pass' | 'failed';
  /** Normalised key, or null for a failure that carries no number. */
  readonly key: string | null;
  /** The cycle id we pushed to the kiosk, when the kiosk sends it back. It outranks the number. */
  readonly cycleId?: string | null;
  readonly details?: LogFields;
}
export type CallbackResult = 'matched' | 'late_pass' | 'unmatched' | 'shutting_down';

export type OperatorError =
  | 'no_active_cycle'
  | 'stale_cycle'
  | 'not_allowed_in_state'
  | 'admitting'
  | 'stale_entry'
  | 'no_waiting'
  | 'middle_high';
export type OperatorResult =
  { readonly ok: true } | { readonly ok: false; readonly error: OperatorError };

export type RunMode = 'RUNNING' | 'HELD' | 'SHUTTING_DOWN';

export interface ActiveCycleInfo {
  readonly cycleId: string;
  readonly state: Cycle['state'];
  readonly kind: Cycle['kind'];
  readonly side: Side;
  readonly number: string;
  readonly elapsedMs: number;
  readonly deadline: { readonly kind: string; readonly remainingMs: number } | null;
  readonly kioskAttempt: number;
  readonly operatorRequest: Cycle['operatorRequest'];
}

export interface GuardsInfo {
  readonly cooldownRemainingMs: number;
  readonly recent: readonly { readonly number: string; readonly remainingMs: number }[];
  readonly lateWindow: { readonly number: string; readonly remainingMs: number } | null;
}

export interface CoordinatorDeps {
  readonly sensors: PlatformSensors;
  readonly barrier: Pick<BarrierController, 'isSafe'>;
  readonly led: LedDisplay;
  readonly workflow: Pick<CycleWorkflow, 'execute'>;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly config: CycleConfig;
  readonly observer?: CycleObserver;
  readonly arrivals?: ArrivalObserver;
  readonly policy?: AdmissionPolicy;
}

interface LateAbort {
  readonly cycleId: string;
  readonly number: VehicleNumber;
  readonly side: Side;
  readonly atMs: number;
  readonly expected: AnprRecord;
}

const LATE_PASS_REASONS = new Set(['kiosk_unreachable', 'weighment_failed', 'weighment_timeout']);
const REJECT_LOG_WINDOW_MS = 60_000;
const ADMISSION_SAFETY_MARGIN_MS = 5_000;
const OPERATOR_WAIT_MS = 15_000;

/** Owns the lock (`active`), the recent list, the cooldown and the late-pass memory. */
export class CycleCoordinator {
  private active: Cycle | null = null;
  private held = false;
  private shuttingDown = false;
  private lastReleaseAtMs: number | null = null;
  private lastAbort: LateAbort | null = null;
  private readonly recent = new Map<string, { display: string; expiresAtMs: number }>();
  private readonly rejectLog = new Map<string, number>();
  private readonly policy: AdmissionPolicy;
  private readonly observer: CycleObserver;
  private readonly queue: QueueState | null;

  constructor(private readonly d: CoordinatorDeps) {
    this.policy = d.policy ?? new AdmissionPolicy();
    this.observer = d.observer ?? noopObserver;
    this.queue =
      d.config.queue === null
        ? null
        : new QueueState({
            sensors: d.sensors,
            clock: d.clock,
            logger: d.logger,
            pollIntervalMs: d.config.pollIntervalMs,
            clearStableMs: d.config.clearStableMs,
            queue: d.config.queue,
            cycleRunning: () => this.hasRunningCycle(),
          });
  }

  // ---- admission ------------------------------------------------------

  async submitVehicle(
    number: VehicleNumber,
    side: Side,
    record: AnprRecord = NO_RECORD,
  ): Promise<SubmitResult> {
    const result = await this.decideVehicle(number, side, record);
    if (result.status !== 'shutting_down') {
      this.d.arrivals?.seen(
        number.key,
        side,
        result.status === 'accepted' ? 'accepted' : result.reason,
      );
    }
    return result;
  }

  private decideVehicle(
    number: VehicleNumber,
    side: Side,
    record: AnprRecord,
  ): Promise<SubmitResult> {
    return this.queue === null
      ? this.decideClassic(number, side, record)
      : this.decideQueued(this.queue, number, side, record);
  }

  private async decideClassic(
    number: VehicleNumber,
    side: Side,
    record: AnprRecord,
  ): Promise<SubmitResult> {
    const { clock, config } = this.d;
    const now = clock.monotonicMs();
    const isPlaceholder = config.placeholderKeys.includes(number.key);
    const decision = this.policy.decide(
      {
        shuttingDown: this.shuttingDown,
        active: this.active && {
          state: this.active.state,
          key: this.active.number.key,
          side: this.active.side,
        },
        held: this.held,
        relaySafe: this.d.barrier.isSafe(),
        nowMs: now,
        lastReleaseAtMs: this.lastReleaseAtMs,
        cooldownMs: config.cooldownAfterReleaseS * 1000,
        inRecentWindow: this.recentEntry(number.key) !== undefined,
      },
      { key: number.key, side, isPlaceholder },
    );

    switch (decision.kind) {
      case 'shutting_down':
        return { status: 'shutting_down' };
      case 'idempotent': {
        this.observer.admission('idempotent', { plate: number.display, side });
        const active = this.mustActive();
        this.keepRecord(active, record);
        return { status: 'accepted', cycleId: active.cycleId };
      }
      case 'reject':
        this.noteRejection(number, side, decision.reason);
        return { status: 'rejected', reason: decision.reason };
      case 'accept':
        break;
    }

    const cycle = new Cycle(number, side, 'full', now, record);
    this.active = cycle;
    const padReason = await this.checkPad();
    if (padReason !== null) {
      this.active = null;
      this.noteRejection(number, side, padReason.reason, padReason.snapshot);
      return { status: 'rejected', reason: padReason.reason };
    }
    if (this.shuttingDown) {
      this.active = null;
      return { status: 'shutting_down' };
    }
    cycle.phases.admission = clock.monotonicMs() - now;
    this.lastAbort = null;
    this.observer.admission('accepted', { plate: number.display, side });
    this.d.logger.info('cycle_started', {
      cycleId: cycle.cycleId,
      vehicleNumber: number.display,
      side,
      ...this.recordFields(cycle),
    });
    logPhase(this.d.logger, traceOf(cycle), 'detected');
    this.start(cycle);
    return { status: 'accepted', cycleId: cycle.cycleId };
  }

  // ---- ordered waiting (queue.enabled) ---------------------------------

  /**
   * 15 R2. The plate is entered in the waiting list first. Only the first live plate can get a
   * `202`, and only when the bridge is free for it; everyone else gets a 409 with the reason.
   * The slot is taken before the first `await`, so two eligible posts cannot both win.
   */
  private async decideQueued(
    q: QueueState,
    number: VehicleNumber,
    side: Side,
    record: AnprRecord,
  ): Promise<SubmitResult> {
    if (this.shuttingDown) return { status: 'shutting_down' };
    const now = this.d.clock.monotonicMs();
    const isPlaceholder = this.d.config.placeholderKeys.includes(number.key);

    const active = this.active;
    if (active !== null && !isPlaceholder && active.number.key === number.key) {
      if (active.state === 'ADMITTING') return this.refuse(number, side, 'admitting');
      if (active.side !== side) {
        this.d.logger.info('side_conflict', { vehicleNumber: number.display, side });
        return this.refuse(number, side, 'side_mismatch');
      }
      this.observer.admission('idempotent', { plate: number.display, side });
      this.keepRecord(active, record);
      return { status: 'accepted', cycleId: active.cycleId };
    }

    const listKey = isPlaceholder ? `${number.key}|${side}` : number.key;
    const touched = q.waiting.touch(listKey, number, side, now, record);
    if (touched.kind === 'full') return this.refuse(number, side, 'queue_full');
    if (touched.kind === 'blocked') return this.refuse(number, side, 'skipped');
    if (touched.sideConflict) {
      this.d.logger.info('side_conflict', { vehicleNumber: number.display, side });
    }
    if (touched.position > 1) return this.refuse(number, side, 'waiting_turn', touched.position);

    const hold = this.holdReason(q, side, now);
    if (hold !== null) {
      q.noteBlock(hold);
      return this.refuse(number, side, hold, 1);
    }
    return this.admitHead(q, touched.entry, { call: false, force: false });
  }

  /** Why the first in line cannot start right now, from state alone (no sensor read). */
  private holdReason(q: QueueState, side: Side, now: number): RejectReason | null {
    if (this.held) return 'held';
    if (!this.d.barrier.isSafe()) return 'relay_unsafe';
    if (this.active !== null)
      return this.active.state === 'ADMITTING' ? 'admitting' : 'bridge_busy';
    return q.gate()?.blocks(side, now) ?? null;
  }

  private refuse(
    number: VehicleNumber,
    side: Side,
    reason: RejectReason,
    position?: number,
  ): SubmitResult {
    this.noteRejection(number, side, reason);
    return position === undefined
      ? { status: 'rejected', reason }
      : { status: 'rejected', reason, position };
  }

  private async admitHead(
    q: QueueState,
    entry: WaitingEntry,
    how: { call: boolean; force: boolean },
  ): Promise<SubmitResult> {
    const { clock } = this.d;
    const { number, side } = entry;
    const now = clock.monotonicMs();
    const cycle = new Cycle(number, side, 'full', now, entry.record);
    this.active = cycle;
    const check = await this.checkGate(side, how);
    const stop = this.shuttingDown ? 'shutting_down' : this.held && !how.call ? 'held' : null;
    if (!check.ok || stop !== null) {
      this.active = null;
      if (stop === 'shutting_down') return { status: 'shutting_down' };
      const reason = stop ?? (check.ok ? 'held' : check.reason);
      q.noteBlock(reason);
      return this.refuse(number, side, reason, 1);
    }
    q.waiting.remove(entry.key);
    q.admitted();
    cycle.awaitingFreshRise = check.middleHigh;
    cycle.phases.admission = clock.monotonicMs() - now;
    this.lastAbort = null;
    this.observer.admission('accepted', { plate: number.display, side });
    this.d.logger.info('cycle_started', {
      cycleId: cycle.cycleId,
      vehicleNumber: number.display,
      side,
      ...this.recordFields(cycle),
      ...(how.call && { calledByOperator: true }),
      ...(check.middleHigh && { middleWasHigh: true }),
    });
    logPhase(this.d.logger, traceOf(cycle), 'detected');
    this.start(cycle);
    return { status: 'accepted', cycleId: cycle.cycleId };
  }

  /** `bridgeFree` held for `admissionClearMs` on live reads. An operator call needs one read only. */
  private async checkGate(
    side: Side,
    how: { call: boolean; force: boolean },
  ): Promise<{ ok: true; middleHigh: boolean } | { ok: false; reason: RejectReason }> {
    const { clock, sensors, config } = this.d;
    const stable = new StableCondition(config.admissionClearMs, 3 * config.pollIntervalMs);
    const giveUpAt = clock.monotonicMs() + config.admissionClearMs + ADMISSION_SAFETY_MARGIN_MS;
    for (;;) {
      const snapshot = await sensors.read();
      const t = clock.monotonicMs();
      if (allUnknown(snapshot)) return { ok: false, reason: 'sensors_unreadable' };
      if (how.call) {
        const middleHigh = snapshot.middle === 'high';
        return middleHigh && !how.force
          ? { ok: false, reason: 'middle_high' }
          : { ok: true, middleHigh };
      }
      const gate = bridgeFree(snapshot, side);
      if (!gate.free) return { ok: false, reason: gate.reason };
      stable.feed(true, t);
      if (stable.isStable()) return { ok: true, middleHigh: false };
      if (t >= giveUpAt) return { ok: false, reason: 'sensors_unknown' };
      await clock.sleep(config.pollIntervalMs);
    }
  }

  /** Operator "Call next": start the first live plate now, whatever the gate says (13 §3). */
  async callNext(force: boolean): Promise<OperatorResult> {
    const q = this.queue;
    if (q === null) return { ok: false, error: 'no_waiting' };
    if (this.active !== null) {
      return {
        ok: false,
        error: this.active.state === 'ADMITTING' ? 'admitting' : 'not_allowed_in_state',
      };
    }
    if (this.shuttingDown || this.held || !this.d.barrier.isSafe()) {
      return { ok: false, error: 'not_allowed_in_state' };
    }
    const head = q.waiting.head(this.d.clock.monotonicMs());
    if (head === null) return { ok: false, error: 'no_waiting' };
    const result = await this.admitHead(q, head, { call: true, force });
    if (result.status === 'accepted') return { ok: true };
    if (result.status === 'rejected' && result.reason === 'middle_high') {
      return { ok: false, error: 'middle_high' };
    }
    return { ok: false, error: 'not_allowed_in_state' };
  }

  /** Operator "Skip": reset the plate's cycle if it has one, drop it, and refuse it for `skipBlockS`. */
  async skipPlate(plate: string, side: Side): Promise<OperatorResult> {
    const q = this.queue;
    const key = normaliseVehicleKey(plate);
    if (q === null || key === null) return { ok: false, error: 'stale_entry' };
    const listKey = this.d.config.placeholderKeys.includes(key) ? `${key}|${side}` : key;
    const now = this.d.clock.monotonicMs();
    const cycle = this.active;
    if (cycle !== null && cycle.number.key === key && cycle.side === side) {
      if (cycle.state === 'ADMITTING') return { ok: false, error: 'admitting' };
      q.waiting.skip(listKey, now);
      cycle.operatorRequest = 'reset';
      await Promise.race([cycle.done, this.d.clock.sleep(OPERATOR_WAIT_MS)]);
      return { ok: true };
    }
    if (!q.waiting.has(listKey)) return { ok: false, error: 'stale_entry' };
    q.waiting.skip(listKey, now);
    return { ok: true };
  }

  /** What the signs need, or null with the flag off (the old direct writes stay). */
  signView(): SignView | null {
    const q = this.queue;
    if (q === null) return null;
    const now = this.d.clock.monotonicMs();
    const gate = q.gate();
    const cycle = this.active;
    return {
      nowMs: now,
      mode: this.mode(),
      cycle:
        cycle === null
          ? null
          : { plate: cycle.number.display, side: cycle.side, state: cycle.state },
      leaving:
        gate === null
          ? null
          : {
              kind: gate.kind,
              side: gate.side,
              plate: gate.subject.plate,
              problem: gate.subject.problem,
              atMs: gate.atMs,
              onBridge: !gate.middleStable(),
            },
      waiting: q.waiting.list(now).map((e) => ({ plate: e.number.display, side: e.side })),
    };
  }

  queueInfo(): QueueInfo | null {
    return this.queue?.info(this.active?.exitEndRose ?? false) ?? null;
  }

  private async checkPad(): Promise<{
    reason: RejectReason;
    snapshot: SensorSnapshot | null;
  } | null> {
    const { clock, sensors, config } = this.d;
    const stable = new StableCondition(config.admissionClearMs, 3 * config.pollIntervalMs);
    const giveUpAt = clock.monotonicMs() + config.admissionClearMs + ADMISSION_SAFETY_MARGIN_MS;
    for (;;) {
      const snapshot = await sensors.read();
      const t = clock.monotonicMs();
      if (!allLow(snapshot)) {
        return { reason: anyHigh(snapshot) ? 'pad_occupied' : 'sensors_unknown', snapshot };
      }
      stable.feed(true, t);
      if (stable.isStable()) return null;
      if (t >= giveUpAt) return { reason: 'sensors_unknown', snapshot: null };
      await clock.sleep(config.pollIntervalMs);
    }
  }

  private noteRejection(
    number: VehicleNumber,
    side: Side,
    reason: RejectReason,
    snapshot: SensorSnapshot | null = null,
  ): void {
    this.observer.admission(reason, { plate: number.display, side });
    const now = this.d.clock.monotonicMs();
    const key = `${number.key}|${reason}`;
    const last = this.rejectLog.get(key);
    const first = last === undefined || now - last >= REJECT_LOG_WINDOW_MS;
    if (first) {
      if (this.rejectLog.size > 100) this.rejectLog.clear();
      this.rejectLog.set(key, now);
    }
    const fields = {
      vehicleNumber: number.display,
      side,
      reason,
      ...(snapshot && { sensors: snapshot }),
    };
    if (first) this.d.logger.info('admission_rejected', fields);
    else this.d.logger.debug('admission_rejected', fields);
  }

  // ---- running a cycle ------------------------------------------------

  private start(cycle: Cycle): void {
    cycle.done = this.run(cycle);
  }

  private async run(cycle: Cycle): Promise<void> {
    let outcome: CycleOutcome;
    try {
      outcome = await this.d.workflow.execute(cycle);
    } catch (error) {
      this.d.logger.error('workflow_error', { cycleId: cycle.cycleId, error: String(error) });
      outcome = { kind: 'aborted', reason: 'internal_error' };
    }
    try {
      this.release(cycle, outcome);
    } catch (error) {
      this.d.logger.error('release_error', { cycleId: cycle.cycleId, error: String(error) });
      if (this.active === cycle) this.active = null;
    }
  }

  private release(cycle: Cycle, outcome: CycleOutcome): void {
    const { clock, config, logger } = this.d;
    const now = clock.monotonicMs();
    const reason = outcome.kind === 'aborted' ? outcome.reason : null;
    cycle.state = outcome.kind === 'completed' ? 'COMPLETED' : 'ABORTED';
    cycle.deadline = null;
    const totalMs = now - cycle.startedAtMs;

    const event = outcome.kind === 'completed' ? 'cycle_completed' : 'cycle_aborted';
    const fields = {
      cycleId: cycle.cycleId,
      vehicleNumber: cycle.number.display,
      side: cycle.side,
      kind: cycle.kind,
      reason,
      totalMs,
      forced: cycle.forced,
      phases: cycle.phases,
    };
    if (outcome.kind === 'completed') logger.info(event, fields);
    else logger.error(event, fields);

    if (this.active === cycle) this.active = null;
    if (reason !== 'operator_reset') this.lastReleaseAtMs = now;
    if (this.queue !== null && reason !== 'shutdown' && reason !== 'vehicle_left') {
      this.queue.beginLeaving(outcome.kind === 'completed' ? 'passed' : 'aborted', cycle.side, {
        plate: cycle.number.display,
        problem: reason !== null && LATE_PASS_REASONS.has(reason),
        trace: traceOf(cycle),
      });
    }

    if (outcome.kind === 'completed') {
      this.d.arrivals?.passed(cycle.number.key);
      const windowMs = config.recentVehicleWindowS * 1000;
      if (windowMs > 0 && !config.placeholderKeys.includes(cycle.number.key)) {
        this.recent.set(cycle.number.key, {
          display: cycle.number.display,
          expiresAtMs: now + windowMs,
        });
      }
    } else if (reason !== null && LATE_PASS_REASONS.has(reason)) {
      this.lastAbort = {
        cycleId: cycle.cycleId,
        number: cycle.number,
        side: cycle.side,
        atMs: now,
        expected: cycle.expected,
      };
    }

    this.observer.cycleFinished({
      cycleId: cycle.cycleId,
      number: cycle.number.display,
      side: cycle.side,
      outcome: outcome.kind,
      reason,
      forced: cycle.forced,
      kind: cycle.kind,
      totalMs,
      phases: { ...cycle.phases },
      endedAtMs: now,
    });

    if (reason !== 'shutdown' && this.queue === null) {
      this.d.led.clear(cycle.side).catch(() => undefined);
    }
  }

  // ---- kiosk callback ---------------------------------------------------

  async reportWeighment(report: WeighmentReport): Promise<CallbackResult> {
    if (this.shuttingDown) return 'shutting_down';
    const cycle = this.active;
    if (cycle === null) return this.tryLatePass(report);
    if (cycle.kind !== 'full') return this.refused('exit_only_cycle', report);
    if (!cycle.pushStarted) return this.refused('push_not_started', report);
    if (report.cycleId != null) {
      if (report.cycleId !== cycle.cycleId) return this.refused('cycle_id_differs', report);
    } else if (
      report.key === null ? report.kind !== 'failed' : !samePlate(cycle.number.key, report.key)
    ) {
      return this.refused('plate_differs', report);
    }
    if (!cycle.weighment.resolve({ kind: report.kind })) {
      return this.refused('already_resolved', report);
    }
    this.d.logger.info('weighment_reported', {
      cycleId: cycle.cycleId,
      outcome: report.kind,
      ...this.scanFields(report, cycle.expected),
      ...report.details,
    });
    this.observer.checked('callback', 'accepted');
    return 'matched';
  }

  private async tryLatePass(report: WeighmentReport): Promise<CallbackResult> {
    const { clock } = this.d;
    const memory = this.lastAbort;
    if (report.kind !== 'pass' || report.key === null || memory === null) {
      return this.refused('no_active_cycle', report);
    }
    if (report.cycleId != null) {
      if (report.cycleId !== memory.cycleId) return this.refused('cycle_id_differs', report);
    } else if (!samePlate(memory.number.key, report.key)) {
      return this.refused('plate_differs', report);
    }
    if (this.lateRemainingMs(memory) <= 0) return this.refused('late_window_expired', report);

    const cycle = new Cycle(
      memory.number,
      memory.side,
      'exit_only',
      clock.monotonicMs(),
      memory.expected,
      memory.cycleId,
    );
    this.active = cycle;
    const snapshot = await this.d.sensors.read();
    if (!anyHigh(snapshot) || this.shuttingDown) {
      this.active = null;
      this.d.logger.warn('late_pass_refused', {
        vehicleNumber: memory.number.display,
        sensors: snapshot,
      });
      return this.refused('late_sensors_refused', report);
    }
    this.lastAbort = null;
    this.d.logger.warn('late_pass_accepted', {
      cycleId: cycle.cycleId,
      lateOf: memory.cycleId,
      vehicleNumber: memory.number.display,
      side: memory.side,
      ...this.scanFields(report, memory.expected),
      ...report.details,
    });
    this.observer.checked('callback', 'late_pass');
    logPhase(this.d.logger, traceOf(cycle), 'weighed');
    this.start(cycle);
    return 'late_pass';
  }

  /** A callback we did not act on. The kiosk will not retry, so the cause is worth a log line. */
  private refused(why: string, report: WeighmentReport): CallbackResult {
    this.d.logger.warn('weighment_refused', {
      why,
      outcome: report.kind,
      cycleId: report.cycleId ?? null,
      activeCycleId: this.active?.cycleId ?? null,
      state: this.active?.state ?? null,
      ...report.details,
    });
    this.observer.checked('callback', `refused.${why}`);
    return 'unmatched';
  }

  /** Compares the id the kiosk weighed with the one ANPR expected. Reports only; nothing is held. */
  private scanFields(report: WeighmentReport, expected: AnprRecord): LogFields {
    if (report.kind !== 'pass') return {};
    const scan = scanCheck(expected.backendId, report.details?.backendId);
    this.observer.checked('scan', scan);
    return {
      scan,
      expectedBackendId: expected.backendId,
      expectedVehicleNumber: expected.vehicleNumber,
    };
  }

  // ---- ANPR record ------------------------------------------------------

  /** Logs and counts how the camera plate agrees with the backend's full number. */
  private recordFields(cycle: Cycle): LogFields {
    const { backendId, vehicleNumber } = cycle.expected;
    const plateCheck =
      vehicleNumber === null ? 'none' : (plateAgreement(cycle.number.key, vehicleNumber) ?? 'none');
    this.observer.checked('plate', plateCheck);
    return { expectedBackendId: backendId, expectedVehicleNumber: vehicleNumber, plateCheck };
  }

  /** A repeat for the active plate. The first id and number stay; a different one is logged. */
  private keepRecord(cycle: Cycle, later: AnprRecord): void {
    const kept = cycle.expected;
    const differs = (a: string | null, b: string | null): boolean =>
      a !== null && b !== null && a !== b;
    if (
      differs(kept.backendId, later.backendId) ||
      differs(kept.vehicleNumber, later.vehicleNumber)
    ) {
      this.d.logger.warn('anpr_record_changed', {
        cycleId: cycle.cycleId,
        kept: kept.backendId,
        ignored: later.backendId,
        keptVehicleNumber: kept.vehicleNumber,
        ignoredVehicleNumber: later.vehicleNumber,
      });
    }
    cycle.expected = firstWins(kept, later);
  }

  private lateRemainingMs(memory: LateAbort): number {
    const windowMs = this.d.config.lateCallbackWindowS * 1000;
    return windowMs - (this.d.clock.monotonicMs() - memory.atMs);
  }

  // ---- operator actions -------------------------------------------------

  async resetCycle(cycleId: string): Promise<OperatorResult> {
    const check = this.checkTarget(cycleId, null);
    if (check !== null) return check;
    const cycle = this.mustActive();
    cycle.operatorRequest = 'reset';
    await Promise.race([cycle.done, this.d.clock.sleep(OPERATOR_WAIT_MS)]);
    return { ok: true };
  }

  forceFinish(cycleId: string): OperatorResult {
    const check = this.checkTarget(cycleId, [
      'AWAITING_POSITION',
      'SENDING_TO_KIOSK',
      'AWAITING_WEIGHMENT',
    ]);
    if (check !== null) return check;
    const cycle = this.mustActive();
    if (cycle.operatorRequest !== null) return { ok: false, error: 'not_allowed_in_state' };
    cycle.operatorRequest = 'force';
    return { ok: true };
  }

  private checkTarget(
    cycleId: string,
    allowed: readonly Cycle['state'][] | null,
  ): OperatorResult | null {
    const cycle = this.active;
    if (cycle === null) return { ok: false, error: 'no_active_cycle' };
    if (cycle.cycleId !== cycleId) return { ok: false, error: 'stale_cycle' };
    if (cycle.state === 'ADMITTING') return { ok: false, error: 'admitting' };
    if (allowed !== null && !allowed.includes(cycle.state))
      return { ok: false, error: 'not_allowed_in_state' };
    return null;
  }

  /** Waits for a cycle that is still admitting (about 3 s at most), then returns the active cycle id. */
  async settleAdmission(): Promise<string | null> {
    for (let i = 0; i < 200 && this.active?.state === 'ADMITTING'; i++) {
      await this.d.clock.sleep(50);
    }
    return this.active?.state === 'ADMITTING' ? null : (this.active?.cycleId ?? null);
  }

  setHeld(held: boolean): void {
    this.held = held;
  }

  clearGuards(what: { cooldown: boolean; recent: boolean; lateWindow: boolean }): void {
    if (what.cooldown) this.lastReleaseAtMs = null;
    if (what.recent) this.recent.clear();
    if (what.lateWindow) this.lastAbort = null;
  }

  /** `unhandledRejection` with a cycle running: end it instead of leaving the lock held. */
  failActiveCycle(): void {
    if (this.active !== null) this.active.faulted = true;
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.queue?.stop();
    await this.settleAdmission();
    const cycle = this.active;
    if (cycle !== null) {
      cycle.abort.abort();
      await cycle.done;
    }
  }

  // ---- read side ---------------------------------------------------------

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  mode(): RunMode {
    return this.shuttingDown ? 'SHUTTING_DOWN' : this.held ? 'HELD' : 'RUNNING';
  }

  hasActiveCycle(): boolean {
    return this.active !== null || this.queue?.gate() != null;
  }

  /** A truck is (or may be) on the weighbridge under a cycle: admission is over. */
  hasRunningCycle(): boolean {
    return this.active !== null && this.active.state !== 'ADMITTING';
  }

  activeInfo(): ActiveCycleInfo | null {
    const c = this.active;
    if (c === null) return null;
    const now = this.d.clock.monotonicMs();
    return {
      cycleId: c.cycleId,
      state: c.state,
      kind: c.kind,
      side: c.side,
      number: c.number.display,
      elapsedMs: now - c.startedAtMs,
      deadline: c.deadline && {
        kind: c.deadline.kind,
        remainingMs: Math.max(0, c.deadline.atMs - now),
      },
      kioskAttempt: c.kioskAttempt,
      operatorRequest: c.operatorRequest,
    };
  }

  guardsInfo(): GuardsInfo {
    const now = this.d.clock.monotonicMs();
    const cooldownMs = this.d.config.cooldownAfterReleaseS * 1000;
    const cooldownRemainingMs =
      this.lastReleaseAtMs === null ? 0 : Math.max(0, cooldownMs - (now - this.lastReleaseAtMs));
    this.pruneRecent();
    const memory = this.lastAbort;
    const late = memory === null ? 0 : this.lateRemainingMs(memory);
    return {
      cooldownRemainingMs,
      recent: [...this.recent.values()].map((r) => ({
        number: r.display,
        remainingMs: r.expiresAtMs - now,
      })),
      lateWindow:
        memory !== null && late > 0 ? { number: memory.number.display, remainingMs: late } : null,
    };
  }

  private recentEntry(key: string): { display: string; expiresAtMs: number } | undefined {
    this.pruneRecent();
    return this.recent.get(key);
  }

  private pruneRecent(): void {
    const now = this.d.clock.monotonicMs();
    for (const [key, entry] of this.recent) if (entry.expiresAtMs <= now) this.recent.delete(key);
  }

  private mustActive(): Cycle {
    if (this.active === null) throw new Error('no active cycle');
    return this.active;
  }
}
