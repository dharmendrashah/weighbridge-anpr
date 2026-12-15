import type { AudioClip } from '../../application/ports/audio-player.js';
import type { AppConfig } from '../config/schema.js';

/** The configured clip files by clip. A key that is not set is left out: that clip is silent. */
export function clipFiles(c: AppConfig['audio']['clips']): Partial<Record<AudioClip, string>> {
  const files: Partial<Record<AudioClip, string | undefined>> = {
    MOVE_FORWARD: c.moveForward,
    GO_LEFT: c.goLeft,
    GO_RIGHT: c.goRight,
    KIOSK: c.kiosk,
    EXIT_LEFT: c.exitLeft,
    EXIT_RIGHT: c.exitRight,
    OPERATOR: c.operator,
  };
  return Object.fromEntries(Object.entries(files).filter(([, file]) => file !== undefined));
}

/** The config names of the clips, for `bench audio <side> <name>`. */
export const CLIP_BY_NAME: Readonly<Record<string, AudioClip>> = {
  moveForward: 'MOVE_FORWARD',
  goLeft: 'GO_LEFT',
  goRight: 'GO_RIGHT',
  kiosk: 'KIOSK',
  exitLeft: 'EXIT_LEFT',
  exitRight: 'EXIT_RIGHT',
  operator: 'OPERATOR',
};
