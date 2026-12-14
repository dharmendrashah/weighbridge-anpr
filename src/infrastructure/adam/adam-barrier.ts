import type {
  BarrierController,
  BarrierResult,
  BarrierStatus,
} from '../../application/ports/barrier-controller.js';
import type { Clock } from '../../application/ports/clock.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';
import type { AdamLink } from './adam-link.js';

export interface AdamBarrierOptions {
  readonly leftCoil: number;
  readonly rightCoil: number;
  readonly pulseMs: number;
  readonly retryAttempts: number;
  readonly retryBackoffMs: number;
  readonly timeoutMs: number;
}

/**
 * Open pulses with the relay guard: a coil that may still be ON is in
 * `pendingOff` until an OFF write is acknowledged. ADAM cannot fall back to OFF
 * on its own, so both coils start pending and `boot()` clears them.
 */
export class AdamBarrier implements BarrierController {
  private readonly pendingOff = new Set<number>();
  private readonly pulses = new Map<number, AbortController>();
  private readonly chains = new Map<number, Promise<unknown>>();
  private readonly coils: Record<Side, number>;
  private guardRunning = false;
  private stopped = false;

  constructor(
    private readonly link: AdamLink,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly o: AdamBarrierOptions,
  ) {
    this.coils = { LEFT: o.leftCoil, RIGHT: o.rightCoil };
    this.pendingOff.add(o.leftCoil);
    this.pendingOff.add(o.rightCoil);
  }

  /** Boot reset: both coils OFF. Never throws. With ADAM offline the guard keeps trying. */
  async boot(): Promise<void> {
    await Promise.all([...this.pendingOff].map((coil) => this.writeOff(coil)));
    this.logger.info('relays_reset', { pendingOff: [...this.pendingOff] });
    this.startGuard();
  }

  isSafe(): boolean {
    return this.pendingOff.size === 0;
  }

  status(): BarrierStatus {
    return {
      pendingOff: [...this.pendingOff],
      pulsing: {
        LEFT: this.pulses.has(this.coils.LEFT),
        RIGHT: this.pulses.has(this.coils.RIGHT),
      },
    };
  }

  forceOff(): void {
    for (const coil of Object.values(this.coils)) this.pendingOff.add(coil);
    for (const pulse of this.pulses.values()) pulse.abort();
    this.startGuard();
  }

  async shutdown(budgetMs: number): Promise<void> {
    this.stopped = true;
    for (const pulse of this.pulses.values()) pulse.abort();
    this.link.destroy();
    const perRequest = Math.max(200, Math.floor(budgetMs / 3));
    const work = Promise.all(
      Object.values(this.coils).map(async (coil) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await this.link.writeCoil(coil, false, perRequest);
            this.pendingOff.delete(coil);
            return;
          } catch (error) {
            this.logger.warn('relay_off_failed', { coil, shutdown: true, error: String(error) });
          }
        }
      }),
    );
    await Promise.race([work, this.clock.sleep(budgetMs)]);
  }

  open(side: Side, signal: AbortSignal): Promise<BarrierResult> {
    const coil = this.coils[side];
    const previous = this.chains.get(coil) ?? Promise.resolve();
    const result = previous.then(() => this.pulse(side, coil, signal));
    this.chains.set(
      coil,
      result.catch(() => undefined),
    );
    return result.catch((error: unknown) => {
      this.logger.error('barrier_error', { side, error: String(error) });
      return 'fault';
    });
  }

  private async pulse(side: Side, coil: number, signal: AbortSignal): Promise<BarrierResult> {
    if (this.stopped || signal.aborted) return 'fault';
    const own = new AbortController();
    const cut = AbortSignal.any([signal, own.signal]);
    this.pulses.set(coil, own);
    this.pendingOff.add(coil);
    try {
      if (!(await this.write(coil, true, cut))) {
        this.logger.error('barrier_fault', { side, coil, stage: 'on' });
        return 'fault';
      }
      const slept = await this.clock.sleep(this.o.pulseMs, cut);
      const off = await this.writeOff(coil);
      this.logger.info('barrier_pulse', {
        side,
        coil,
        pulseMs: this.o.pulseMs,
        interrupted: slept === 'aborted',
        offAcked: off,
      });
      return slept === 'aborted' ? 'fault' : 'ok';
    } finally {
      this.pulses.delete(coil);
      if (this.pendingOff.has(coil)) this.startGuard();
    }
  }

  /** The OFF write is never cut short: that is the whole point of the guard. */
  private async writeOff(coil: number): Promise<boolean> {
    const ok = await this.write(coil, false);
    if (ok) this.pendingOff.delete(coil);
    return ok;
  }

  private async write(coil: number, on: boolean, signal?: AbortSignal): Promise<boolean> {
    for (let attempt = 1; attempt <= this.o.retryAttempts; attempt++) {
      if (signal?.aborted) return false;
      try {
        await this.link.writeCoil(coil, on);
        return true;
      } catch (error) {
        this.logger.warn('relay_write_failed', { coil, on, attempt, error: String(error) });
      }
      if (attempt < this.o.retryAttempts) {
        await this.clock.sleep(attempt * this.o.retryBackoffMs, signal);
      }
    }
    return false;
  }

  private startGuard(): void {
    if (this.guardRunning || this.stopped || this.pendingOff.size === 0) return;
    this.guardRunning = true;
    void this.guard().finally(() => {
      this.guardRunning = false;
    });
  }

  /** A method, so the flag is re-read after every await. */
  private isStopped(): boolean {
    return this.stopped;
  }

  /** Keeps trying OFF on every pending coil that is not mid-pulse, until all are acknowledged. */
  private async guard(): Promise<void> {
    this.logger.warn('relay_guard_started', { pendingOff: [...this.pendingOff] });
    while (!this.stopped && this.pendingOff.size > 0) {
      await this.clock.sleep(this.o.retryBackoffMs);
      for (const coil of [...this.pendingOff]) {
        if (this.isStopped() || this.pulses.has(coil)) continue;
        try {
          await this.link.writeCoil(coil, false);
          this.pendingOff.delete(coil);
        } catch {
          // keep trying; the failure was already logged when the guard started
        }
      }
    }
    if (this.pendingOff.size === 0) this.logger.info('relay_guard_cleared');
  }
}
