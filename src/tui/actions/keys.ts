import type { AdminStatus } from '../../admin-contract/index.js';

export interface KeyDef {
  readonly key: string;
  readonly label: string;
  /** Changes something on the controller; disabled in `--readonly`. */
  readonly mutating: boolean;
  /** The server is still the authority; this only greys the key. */
  readonly allowed: (status: AdminStatus) => boolean;
}

const FORCE_STATES = ['AWAITING_POSITION', 'SENDING_TO_KIOSK', 'AWAITING_WEIGHMENT'];

const always = (): boolean => true;

/** The plate Skip acts on: the one being served, else the first in line. */
export function skipTarget(s: AdminStatus): { plate: string; side: 'LEFT' | 'RIGHT' } | null {
  if (s.queue === null) return null;
  if (s.cycle !== null) {
    return s.cycle.state === 'ADMITTING' ? null : { plate: s.cycle.number, side: s.cycle.side };
  }
  const head = s.queue.waiting[0];
  return head === undefined ? null : { plate: head.plate, side: head.side };
}

export const ACTION_KEYS: readonly KeyDef[] = [
  { key: 'l', label: 'open L', mutating: true, allowed: always },
  { key: 'r', label: 'open R', mutating: true, allowed: always },
  { key: 'b', label: 'both', mutating: true, allowed: always },
  {
    key: 'x',
    label: 'reset',
    mutating: true,
    allowed: (s) => s.cycle !== null && s.cycle.state !== 'ADMITTING',
  },
  {
    key: 'f',
    label: 'force finish',
    mutating: true,
    allowed: (s) => s.cycle !== null && FORCE_STATES.includes(s.cycle.state),
  },
  { key: 'o', label: 'skip', mutating: true, allowed: (s) => skipTarget(s) !== null },
  {
    key: 'n',
    label: 'call next',
    mutating: true,
    allowed: (s) => s.cycle === null && (s.queue?.waiting.length ?? 0) > 0,
  },
  { key: 'e', label: 'EMERGENCY', mutating: true, allowed: always },
  { key: 'h', label: 'hold', mutating: true, allowed: always },
  { key: 'k', label: 'relays OFF', mutating: true, allowed: always },
  { key: 'g', label: 'guards', mutating: true, allowed: always },
  { key: 't', label: 'LED', mutating: true, allowed: always },
  { key: 's', label: 'speaker', mutating: true, allowed: always },
];

export const READ_KEYS: readonly { key: string; label: string }[] = [
  { key: '/', label: 'filter' },
  { key: 'p', label: 'pause' },
  { key: 'Enter', label: 'cycles' },
  { key: '?', label: 'help' },
  { key: 'q', label: 'quit' },
];

export const HELP: readonly string[] = [
  'L / R   open the left / right barrier (one pulse, any time)',
  'B       open both barriers',
  'X       reset the active cycle (never moves a barrier)',
  'F       force finish: truck leaves unweighed (type FORCE)',
  'O       skip the truck being served, or the first in line (refused for a minute)',
  'N       call the first in line now, past the waits (type FORCE if S2 is high)',
  'E       EMERGENCY: hold admissions, reset the cycle, open both barriers',
  'H       hold / resume admissions',
  'K       force both relays OFF',
  'G       reset cooldown and recent list (and the late-pass memory)',
  'T       write text on an LED sign (empty clears it)',
  'S       play the speaker prompt',
  '/       filter events by level (info, warn…) or text, empty clears',
  'P       pause the event list',
  'Enter   last cycles with their phase times',
  'Q       quit (the controller keeps running)',
];
