import { Cycle, type CycleOutcome, type RejectReason } from '../domain/cycle.js';
import type { Side } from '../domain/side.js';
import { StableCondition } from '../domain/stable-condition.js';
import type { VehicleNumber } from '../domain/vehicle-number.js';
import { AdmissionPolicy } from './admission-policy.js';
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
  anyHigh,
  type PlatformSensors,
  type SensorSnapshot,
} from './ports/platform-sensors.js';

export type SubmitResult =
  | { readonly status: 'accepted'; readonly cycleId: string }
  | { readonly status: 'rejected'; readonly reason: RejectReason }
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
  'no_active_cycle' | 'stale_cycle' | 'not_allowed_in_state' | 'admitting';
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

  constructor(private readonly d: CoordinatorDeps) {
    this.policy = d.policy ?? new AdmissionPolicy();
    this.observer = d.observer ?? noopObserver;
  }

  // ---- admission ------------------------------------------------------

  async submitVehicle(number: VehicleNumber, side: Side): Promise<SubmitResult> {
    const result = await this.decideVehicle(number, side);
    if (result.status !== 'shutting_down') {
      this.d.arrivals?.seen(
        number.key,
        side,
        result.status === 'accepted' ? 'accepted' : result.reason,
      );
    }
    return result;
  }

  private async decideVehicle(number: VehicleNumber, side: Side): Promise<SubmitResult> {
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
        this.observer.admission('idempotent');
        return { status: 'accepted', cycleId: this.mustActive().cycleId };
      }
      case 'reject':
        this.noteRejection(number, side, decision.reason);
        return { status: 'rejected', reason: decision.reason };
      case 'accept':
        break;
    }

    const cycle = new Cycle(number, side, 'full', now);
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
    this.observer.admission('accepted');
    this.d.logger.info('cycle_started', {
      cycleId: cycle.cycleId,
      vehicleNumber: number.display,
      side,
    });
    this.start(cycle);
    return { status: 'accepted', cycleId: cycle.cycleId };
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
    this.observer.admission(reason);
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

    if (reason !== 'shutdown') {
      this.d.led.clear(cycle.side).catch(() => undefined);
    }
  }

  // ---- kiosk callback ---------------------------------------------------

  async reportWeighment(report: WeighmentReport): Promise<CallbackResult> {
    if (this.shuttingDown) return 'shutting_down';
    const cycle = this.active;
    if (cycle !== null) {
      if (cycle.kind !== 'full' || !cycle.pushStarted) return 'unmatched';
      const matches =
        report.cycleId != null
          ? report.cycleId === cycle.cycleId
          : report.key === null
            ? report.kind === 'failed'
            : report.key === cycle.number.key;
      if (!matches || !cycle.weighment.resolve({ kind: report.kind })) return 'unmatched';
      this.d.logger.info('weighment_reported', {
        cycleId: cycle.cycleId,
        outcome: report.kind,
        ...report.details,
      });
      return 'matched';
    }
    return this.tryLatePass(report);
  }

  private async tryLatePass(report: WeighmentReport): Promise<CallbackResult> {
    const { clock } = this.d;
    const memory = this.lastAbort;
    if (report.kind !== 'pass' || report.key === null || memory === null) return 'unmatched';
    const same =
      report.cycleId != null ? report.cycleId === memory.cycleId : report.key === memory.number.key;
    if (!same || this.lateRemainingMs(memory) <= 0) return 'unmatched';

    const cycle = new Cycle(memory.number, memory.side, 'exit_only', clock.monotonicMs());
    this.active = cycle;
    const snapshot = await this.d.sensors.read();
    if (!anyHigh(snapshot) || this.shuttingDown) {
      this.active = null;
      this.d.logger.warn('late_pass_refused', {
        vehicleNumber: memory.number.display,
        sensors: snapshot,
      });
      return 'unmatched';
    }
    this.lastAbort = null;
    this.d.logger.warn('late_pass_accepted', {
      cycleId: cycle.cycleId,
      vehicleNumber: memory.number.display,
      side: memory.side,
      ...report.details,
    });
    this.start(cycle);
    return 'late_pass';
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
    return this.active !== null;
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
