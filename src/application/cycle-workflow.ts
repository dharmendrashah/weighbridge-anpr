import { type AbortReason, type Cycle, type CycleOutcome, type Phase } from '../domain/cycle.js';
import { exitEndIndex, opposite, type Side } from '../domain/side.js';
import { StableCondition } from '../domain/stable-condition.js';
import type { AudioClip, AudioPlayer } from './ports/audio-player.js';
import type { BarrierController } from './ports/barrier-controller.js';
import type { Clock } from './ports/clock.js';
import type { KioskClient } from './ports/kiosk-client.js';
import type { LedDisplay } from './ports/led-display.js';
import type { LogFields, Logger } from './ports/logger.js';
import { allLow, anyHigh, type PlatformSensors } from './ports/platform-sensors.js';
import { highLabels } from './quarantine-sensors.js';
import type { CycleConfig } from './cycle-config.js';
import { logPhase, traceOf } from './cycle-phase.js';

export interface WorkflowDeps {
  readonly barrier: BarrierController;
  readonly sensors: PlatformSensors;
  readonly led: LedDisplay;
  readonly audio: AudioPlayer;
  readonly kiosk: KioskClient;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly config: CycleConfig;
}

type Step = (cycle: Cycle, log: Logger) => Promise<AbortReason | null>;

/**
 * The linear steps of 03-cycle-flow §4. A step returns an abort reason, or
 * null to carry on. `execute` never throws and never frees the lock: the
 * coordinator releases.
 */
export class CycleWorkflow {
  constructor(private readonly d: WorkflowDeps) {}

  async execute(cycle: Cycle): Promise<CycleOutcome> {
    const log = this.d.logger.child({
      cycleId: cycle.cycleId,
      vehicleNumber: cycle.number.display,
      side: cycle.side,
    });
    // With ordered waiting the cycle ends at the pass and the coordinator watches the handover.
    const tail: Step[] = this.d.config.queue === null ? [(c, l) => this.awaitClear(c, l)] : [];
    const steps: Step[] =
      cycle.kind === 'full'
        ? [
            (c, l) => this.openEntry(c, l),
            (c, l) => this.awaitPosition(c, l),
            (c, l) => this.sendToKiosk(c, l),
            (c, l) => this.awaitWeighment(c, l),
            (c, l) => this.openExit(c, l),
            ...tail,
          ]
        : [(c, l) => this.openExit(c, l), ...tail];
    try {
      for (const step of steps) {
        const reason = await step(cycle, log);
        if (reason !== null) return { kind: 'aborted', reason };
      }
      return { kind: 'completed' };
    } catch (error) {
      log.error('workflow_error', { error: String(error) });
      return { kind: 'aborted', reason: 'internal_error' };
    }
  }

  private now(): number {
    return this.d.clock.monotonicMs();
  }

  private poll(cycle: Cycle): Promise<unknown> {
    return this.d.clock.sleep(this.d.config.pollIntervalMs, cycle.abort.signal);
  }

  private stableFor(ms: number): StableCondition {
    return new StableCondition(ms, 3 * this.d.config.pollIntervalMs);
  }

  private mark(cycle: Cycle, phase: Phase, startedAtMs: number): void {
    cycle.phases[phase] = this.now() - startedAtMs;
  }

  /** Shutdown and operator reset end a cycle wherever it is. */
  private stopReason(cycle: Cycle): AbortReason | null {
    if (cycle.abort.signal.aborted) return 'shutdown';
    if (cycle.faulted) return 'internal_error';
    if (cycle.operatorRequest === 'reset') return 'operator_reset';
    return null;
  }

  /** A separate method so the check is re-read after every await. */
  private weighmentReported(cycle: Cycle): boolean {
    return cycle.weighment.outcome !== null;
  }

  private forceRequested(cycle: Cycle, log: Logger): boolean {
    if (cycle.operatorRequest === 'force' && !cycle.forced) {
      cycle.forced = true;
      log.warn('cycle_forced');
    }
    return cycle.forced;
  }

  private detached(
    log: Logger,
    event: string,
    fields: LogFields,
    work: Promise<'ok' | 'failed'>,
  ): void {
    work
      .then((result) => {
        if (result === 'ok') log.info(`${event}_ok`, fields);
        else log.warn(`${event}_failed`, fields);
      })
      .catch((error: unknown) => {
        log.warn(`${event}_failed`, { ...fields, error: String(error) });
      });
  }

  /** The ordered-waiting clips. The signs are the arbiter's, not the workflow's. */
  private speak(log: Logger, side: Side, clip: AudioClip): void {
    this.detached(log, 'audio_play', { clip }, this.d.audio.play(side, clip));
  }

  // 1
  private async openEntry(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    cycle.state = 'OPENING_ENTRY';
    const startedAt = this.now();
    const result = await this.d.barrier.open(cycle.side, cycle.abort.signal);
    this.mark(cycle, 'openEntry', startedAt);
    if (result !== 'ok') return cycle.abort.signal.aborted ? 'shutdown' : 'entry_barrier_fault';
    log.info('barrier_opened', { which: 'entry' });
    logPhase(log, traceOf(cycle), 'entering');
    if (this.d.config.queue === null) {
      this.detached(log, 'led_show', {}, this.d.led.show(cycle.side, cycle.number.display));
      this.detached(log, 'audio_play', {}, this.d.audio.play(cycle.side, 'MOVE_FORWARD'));
    } else {
      this.speak(log, cycle.side, cycle.side === 'LEFT' ? 'GO_LEFT' : 'GO_RIGHT');
    }
    return this.stopReason(cycle);
  }

  // 2
  private async awaitPosition(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    const cfg = this.d.config;
    cycle.state = 'AWAITING_POSITION';
    const startedAt = this.now();
    cycle.deadline = { kind: 'position', atMs: startedAt + cfg.positionTimeoutS * 1000 };
    const positioned = this.stableFor(cfg.positionStableMs);
    const gone = this.stableFor(cfg.clearStableMs);
    let risen = false;
    let armed = false;
    for (;;) {
      const stop = this.stopReason(cycle);
      if (stop !== null) return stop;
      if (this.forceRequested(cycle, log)) return null;
      if (this.now() >= cycle.deadline.atMs) return 'position_timeout';
      const snap = await this.d.sensors.read();
      const t = this.now();
      if (cycle.awaitingFreshRise && snap.middle !== 'high') cycle.awaitingFreshRise = false;
      positioned.feed(snap.middle === 'high' && !cycle.awaitingFreshRise, t);
      if (positioned.isStable()) {
        this.mark(cycle, 'position', startedAt);
        log.info('positioned', { waitedMs: t - startedAt });
        logPhase(log, traceOf(cycle), 'positioned');
        return null;
      }
      if (!risen && anyHigh(snap)) {
        risen = true;
        log.info('first_sensor_high', { sensors: highLabels(snap), afterMs: t - startedAt });
      }
      // The entry end goes dark while a long truck is still driving on: not a sign it left.
      if (!armed && (snap.middle === 'high' || snap.ends[exitEndIndex(cycle.side)] === 'high')) {
        armed = true;
      }
      gone.feed(armed && allLow(snap), t);
      if (gone.isStable()) return 'vehicle_left';
      await this.poll(cycle);
    }
  }

  // 3
  private async sendToKiosk(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    const cfg = this.d.config;
    if (this.forceRequested(cycle, log)) return null;
    cycle.state = 'SENDING_TO_KIOSK';
    if (this.d.config.queue !== null) this.speak(log, cycle.side, 'KIOSK');
    const startedAt = this.now();
    cycle.pushStarted = true;
    cycle.pushStartedAtMs = startedAt;
    cycle.deadline = { kind: 'weighment', atMs: startedAt + cfg.weighmentTimeoutS * 1000 };
    let acked = false;
    for (let attempt = 1; attempt <= cfg.kioskRetryAttempts; attempt++) {
      const stop = this.stopReason(cycle);
      if (stop !== null) return stop;
      if (this.forceRequested(cycle, log)) return null;
      if (this.weighmentReported(cycle)) break;
      cycle.kioskAttempt = attempt;
      const result = await this.d.kiosk.sendVehicleNumber(cycle.number.display, cycle.cycleId);
      log.info('kiosk_sent', { attempt, result });
      if (result === 'acked') acked = true;
      if (acked || this.weighmentReported(cycle)) break;
      if (attempt < cfg.kioskRetryAttempts) {
        await this.d.clock.sleep(attempt * cfg.kioskRetryBackoffMs, cycle.abort.signal);
      }
    }
    this.mark(cycle, 'kioskPush', startedAt);
    const stop = this.stopReason(cycle);
    if (stop !== null) return stop;
    return acked || cycle.weighment.outcome !== null ? null : 'kiosk_unreachable';
  }

  // 4
  private async awaitWeighment(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    const cfg = this.d.config;
    if (this.forceRequested(cycle, log)) return null;
    cycle.state = 'AWAITING_WEIGHMENT';
    const gone = this.stableFor(cfg.clearStableMs);
    for (;;) {
      const stop = this.stopReason(cycle);
      if (stop !== null) return stop;
      if (this.forceRequested(cycle, log)) return null;
      const outcome = cycle.weighment.outcome;
      if (outcome !== null) {
        if (cycle.pushStartedAtMs !== null) this.mark(cycle, 'weighment', cycle.pushStartedAtMs);
        log.info('vehicle_pass', { outcome: outcome.kind });
        if (outcome.kind === 'pass') logPhase(log, traceOf(cycle), 'weighed');
        return outcome.kind === 'failed' ? 'weighment_failed' : null;
      }
      if (cycle.deadline !== null && this.now() >= cycle.deadline.atMs) return 'weighment_timeout';
      const snap = await this.d.sensors.read();
      if (
        this.d.config.queue !== null &&
        !cycle.exitEndRose &&
        snap.ends[exitEndIndex(cycle.side)] === 'high'
      ) {
        cycle.exitEndRose = true;
        log.warn('check_weight', { why: 'the exit end rose while the truck was being weighed' });
      }
      gone.feed(allLow(snap), this.now());
      if (cycle.weighment.outcome === null && gone.isStable()) return 'vehicle_left';
      await this.poll(cycle);
    }
  }

  // 5
  private async openExit(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    cycle.state = 'OPENING_EXIT';
    cycle.deadline = null;
    const stop = this.stopReason(cycle);
    if (stop !== null) return stop;
    if (cycle.kind === 'full' && !cycle.forced) {
      const snap = await this.d.sensors.read();
      if (allLow(snap)) return 'vehicle_left';
    }
    const startedAt = this.now();
    const result = await this.d.barrier.open(opposite(cycle.side), cycle.abort.signal);
    this.mark(cycle, 'openExit', startedAt);
    if (result !== 'ok') return cycle.abort.signal.aborted ? 'shutdown' : 'exit_barrier_fault';
    log.info('barrier_opened', { which: 'exit' });
    logPhase(log, traceOf(cycle), 'exiting');
    if (this.d.config.queue !== null) {
      this.speak(log, cycle.side, cycle.side === 'LEFT' ? 'EXIT_RIGHT' : 'EXIT_LEFT');
    }
    return null;
  }

  // 6
  private async awaitClear(cycle: Cycle, log: Logger): Promise<AbortReason | null> {
    const cfg = this.d.config;
    cycle.state = 'AWAITING_CLEAR';
    const startedAt = this.now();
    cycle.deadline = { kind: 'clear', atMs: startedAt + cfg.clearTimeoutS * 1000 };
    const clear = this.stableFor(cfg.clearStableMs);
    for (;;) {
      const stop = this.stopReason(cycle);
      if (stop !== null) return stop;
      if (this.now() >= cycle.deadline.atMs) {
        this.mark(cycle, 'clear', startedAt);
        log.error('clear_timeout', { waitedMs: this.now() - startedAt });
        return null;
      }
      const snap = await this.d.sensors.read();
      clear.feed(allLow(snap), this.now());
      if (clear.isStable()) {
        this.mark(cycle, 'clear', startedAt);
        log.info('platform_clear', { waitedMs: this.now() - startedAt });
        logPhase(log, traceOf(cycle), 'exited');
        return null;
      }
      await this.poll(cycle);
    }
  }
}
