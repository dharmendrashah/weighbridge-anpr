import type { Side } from '../../domain/side.js';

export interface LedDisplay {
  /** Two rows: the plate (or a word) on row 1, the action word on row 2. Best effort, never throws. */
  show(side: Side, row1: string, row2?: string): Promise<'ok' | 'failed'>;
  clear(side: Side): Promise<'ok' | 'failed'>;
}
