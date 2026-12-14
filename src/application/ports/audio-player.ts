import type { Side } from '../../domain/side.js';

export type AudioClip = 'MOVE_FORWARD';

export interface AudioPlayer {
  /** Best effort, never throws. */
  play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'>;
}
