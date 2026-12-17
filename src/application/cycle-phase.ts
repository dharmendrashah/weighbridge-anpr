import type { Cycle } from '../domain/cycle.js';
import type { Side } from '../domain/side.js';
import type { Logger } from './ports/logger.js';

/** The moments a camera service may photograph (19). `weighed` is a kiosk pass only. */
export type CyclePhase = 'detected' | 'entering' | 'positioned' | 'weighed' | 'exiting' | 'exited';

/** Who a `cycle_phase` line is about. `lateOf` is the cycle a late pass belongs to. */
export interface CycleTrace {
  readonly cycleId: string;
  readonly side: Side;
  readonly backendId: string | null;
  readonly lateOf: string | null;
}

export function traceOf(cycle: Cycle): CycleTrace {
  return {
    cycleId: cycle.cycleId,
    side: cycle.side,
    backendId: cycle.expected.backendId,
    lateOf: cycle.lateOf,
  };
}

/** Written to the ledger and read by nothing in the controller: a lost line costs pictures only. */
export function logPhase(log: Logger, trace: CycleTrace, phase: CyclePhase): void {
  log.info('cycle_phase', {
    phase,
    cycleId: trace.cycleId,
    side: trace.side,
    backendId: trace.backendId,
    ...(trace.lateOf !== null && { lateOf: trace.lateOf }),
  });
}
