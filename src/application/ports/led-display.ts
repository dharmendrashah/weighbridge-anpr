import type { Side } from '../../domain/side.js';

export interface LedDisplay {
  /** Best effort, never throws. */
  show(side: Side, text: string): Promise<'ok' | 'failed'>;
  clear(side: Side): Promise<'ok' | 'failed'>;
}
