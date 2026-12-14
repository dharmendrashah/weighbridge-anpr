import type { Side } from '../../domain/side.js';

export type BarrierResult = 'ok' | 'fault';

export interface BarrierStatus {
  readonly pendingOff: readonly number[];
  readonly pulsing: Readonly<Record<Side, boolean>>;
}

export interface BarrierController {
  /** One open pulse. Never throws. An aborted pulse writes OFF at once and resolves `fault`. */
  open(side: Side, signal: AbortSignal): Promise<BarrierResult>;
  /** False while any coil may still be energised (always false until the boot reset worked). */
  isSafe(): boolean;
  /** Puts both coils into the relay guard and cuts any pulse short. */
  forceOff(): void;
  /** Forces every coil OFF within the budget. */
  shutdown(budgetMs: number): Promise<void>;
  status(): BarrierStatus;
}
