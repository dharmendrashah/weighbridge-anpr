import type { Side } from '../../domain/side.js';

/**
 * `MOVE_FORWARD` is the legacy single clip (the operator's test and the flag-off cycle). The rest
 * are the ordered-waiting clips (15 R3): each one starts with the side it is about.
 */
export type AudioClip =
  'MOVE_FORWARD' | 'GO_LEFT' | 'GO_RIGHT' | 'KIOSK' | 'EXIT_LEFT' | 'EXIT_RIGHT' | 'OPERATOR';

export interface AudioPlayer {
  /**
   * Best effort, never throws. A clip with no file is silent. One speaker, so a clip arriving
   * while a higher-priority one plays is dropped, and a higher one stops what plays.
   */
  play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'>;
  /** Stops what is playing and forgets what waits. */
  stop(): void;
}
