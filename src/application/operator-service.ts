import type { Side } from '../domain/side.js';
import type { CycleCoordinator, OperatorResult, RunMode } from './cycle-coordinator.js';
import type { DriverSigns } from './driver-signs.js';
import type { AudioPlayer } from './ports/audio-player.js';
import type { BarrierController, BarrierResult } from './ports/barrier-controller.js';
import type { LedDisplay } from './ports/led-display.js';
import type { Logger } from './ports/logger.js';

export const MAX_LED_TEXT = 20;

export interface GuardSelection {
  readonly cooldown: boolean;
  readonly recent: boolean;
  readonly lateWindow: boolean;
}

/** Manual actions of 13-operator-tui §3. No I/O of its own: it drives the coordinator and the ports. */
export class OperatorService {
  constructor(
    private readonly d: {
      coordinator: CycleCoordinator;
      barrier: BarrierController;
      led: LedDisplay;
      audio: AudioPlayer;
      logger: Logger;
      /** With ordered waiting the signs have one writer; a manual text goes through it. */
      signs?: DriverSigns | null;
    },
  ) {}

  private log(
    action: string,
    operator: string,
    args: unknown,
    result: unknown,
    cycleId?: string,
  ): void {
    this.d.logger.warn('operator_action', {
      action,
      operator,
      args,
      result,
      ...(cycleId && { cycleId }),
    });
  }

  /** A manual pulse takes no cycle lock. The barrier serialises pulses per coil. */
  private pulse(side: Side): Promise<BarrierResult> {
    return this.d.barrier.open(side, new AbortController().signal);
  }

  async openBarrier(operator: string, side: Side): Promise<{ result: BarrierResult }> {
    const result = await this.pulse(side);
    this.log('open_barrier', operator, { side }, result);
    return { result };
  }

  async openBoth(operator: string): Promise<{ left: BarrierResult; right: BarrierResult }> {
    const left = await this.pulse('LEFT');
    const right = await this.pulse('RIGHT');
    this.log('open_both', operator, {}, { left, right });
    return { left, right };
  }

  async resetCycle(operator: string, cycleId: string): Promise<OperatorResult> {
    const result = await this.d.coordinator.resetCycle(cycleId);
    this.log('reset_cycle', operator, {}, result, cycleId);
    return result;
  }

  async skip(operator: string, plate: string, side: Side): Promise<OperatorResult> {
    const result = await this.d.coordinator.skipPlate(plate, side);
    this.log('skip', operator, { plate, side }, result);
    return result;
  }

  async callNext(operator: string, force: boolean): Promise<OperatorResult> {
    const result = await this.d.coordinator.callNext(force);
    this.log('call_next', operator, { force }, result);
    return result;
  }

  forceFinish(operator: string, cycleId: string): OperatorResult {
    const result = this.d.coordinator.forceFinish(cycleId);
    this.log('force_finish', operator, {}, result, cycleId);
    if (result.ok) this.d.logger.warn('operator_forced', { cycleId, operator });
    return result;
  }

  setHeld(operator: string, held: boolean): { mode: RunMode } {
    this.d.coordinator.setHeld(held);
    this.log('hold', operator, { held }, 'ok');
    return { mode: this.d.coordinator.mode() };
  }

  forceRelaysOff(operator: string): { pending: string[] } {
    this.d.barrier.forceOff();
    const pending = this.d.barrier.status().pendingOff.map(String);
    this.log('relays_off', operator, {}, { pending });
    return { pending };
  }

  clearGuards(operator: string, what: GuardSelection): { ok: true } {
    this.d.coordinator.clearGuards(what);
    this.log('reset_guards', operator, what, 'ok');
    return { ok: true };
  }

  async writeLed(operator: string, side: Side, text: string): Promise<{ ok: boolean }> {
    const trimmed = text.trim().slice(0, MAX_LED_TEXT);
    const result =
      this.d.signs != null
        ? await this.d.signs.hold(side, trimmed)
        : trimmed === ''
          ? await this.d.led.clear(side)
          : await this.d.led.show(side, trimmed);
    this.log('led', operator, { side, text: trimmed }, result);
    return { ok: result === 'ok' };
  }

  async playAudio(operator: string, side: Side): Promise<{ ok: boolean }> {
    const result = await this.d.audio.play(side, 'MOVE_FORWARD');
    this.log('audio', operator, { side }, result);
    return { ok: result === 'ok' };
  }

  /**
   * One server-side macro, so it finishes even if the TUI dies: hold admissions,
   * reset the active cycle and open both barriers. The openings start at once;
   * they do not wait for the reset.
   */
  async emergency(operator: string): Promise<{
    held: boolean;
    cycleReset: boolean;
    left: BarrierResult;
    right: BarrierResult;
  }> {
    this.d.coordinator.setHeld(true);
    const opening = Promise.all([this.pulse('LEFT'), this.pulse('RIGHT')]);
    const cycleId = await this.d.coordinator.settleAdmission();
    const reset = cycleId === null ? null : await this.d.coordinator.resetCycle(cycleId);
    const [left, right] = await opening;
    const result = { held: true, cycleReset: reset?.ok === true, left, right };
    this.log('emergency', operator, {}, result, cycleId ?? undefined);
    return result;
  }
}
