import type { Side } from '../domain/side.js';

/**
 * The words the operator reads. Short, plain, no jargon: what is wrong, what it means for the
 * trucks, what to do. The technical details are kept apart (a log line, `details`).
 * "Eye" is a position sensor.
 */

export const PROBLEM_KINDS = [
  'led',
  'speaker',
  'kiosk',
  'adam',
  'boom',
  'end_stuck',
  'middle_stuck',
  'middle_dead',
  'turned_away',
  'no_vehicle',
] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** `stop`: trucks cannot be served. `check`: it still works, a person should look. */
export type ProblemLevel = 'stop' | 'check';

export interface Words {
  readonly what: string;
  readonly means: string;
  readonly todo: string;
  /** One sentence for when it is fixed. */
  readonly fixed: string;
}

export interface WordsContext {
  readonly side: Side | null;
  /** The end eye is being ignored (quarantine). */
  readonly ignored?: boolean;
  readonly minutes?: number;
  readonly hours?: number;
  /** Nothing has been seen since the controller started. */
  readonly sinceStart?: boolean;
}

export const LEVEL_OF: Record<ProblemKind, ProblemLevel> = {
  led: 'check',
  speaker: 'check',
  kiosk: 'stop',
  adam: 'stop',
  boom: 'stop',
  end_stuck: 'check',
  middle_stuck: 'stop',
  middle_dead: 'check',
  turned_away: 'check',
  no_vehicle: 'check',
};

const lower = (side: Side | null): string => (side === null ? '' : side.toLowerCase());

export function wordsFor(kind: ProblemKind, c: WordsContext): Words {
  const s = lower(c.side);
  switch (kind) {
    case 'led':
      return {
        what: `The ${s} sign cannot be reached.`,
        means: 'Drivers cannot read the words.',
        todo: 'Please check the sign is switched on and its cable is plugged in.',
        fixed: `The ${s} sign works again.`,
      };
    case 'speaker':
      return {
        what: `The ${s} speaker is not working.`,
        means: 'Drivers cannot hear the voice.',
        todo: 'Please check the speaker is on and its cable is plugged in.',
        fixed: `The ${s} speaker works again.`,
      };
    case 'kiosk':
      return {
        what: 'The kiosk computer is not answering.',
        means: 'We cannot tell it which truck is here. Nobody can be weighed.',
        todo: 'Please check the kiosk computer is on and its program is open.',
        fixed: 'The kiosk computer answers again.',
      };
    case 'adam':
      return {
        what: 'The gate box is not answering.',
        means: 'We cannot lift the booms or see trucks on the bridge.',
        todo: 'Please check the box has power and its network cable is plugged in.',
        fixed: 'The gate box answers again.',
      };
    case 'boom':
      return {
        what: `The ${s} boom did not move when we asked.`,
        means: 'A truck may be stuck behind the bar.',
        todo: `Please go to the ${s} boom and lift it by hand. Then call the engineer.`,
        fixed: `The ${s} boom moves again.`,
      };
    case 'end_stuck':
      return c.ignored === true
        ? {
            what: `We are ignoring the ${s} end eye. It said "someone is here" for ${String(c.minutes ?? 15)} minutes.`,
            means: 'If a truck really stands there, we cannot see it.',
            todo: 'Keep the booms down. Please look at the bridge and ask the engineer to fix the eye.',
            fixed: `The ${s} end eye works again.`,
          }
        : {
            what: `The ${s} end eye keeps saying "someone is here".`,
            means: 'Nobody may be there. Trucks on that side must wait.',
            todo: 'Please look at the bridge. If it is empty, clean the eye or call the engineer.',
            fixed: `The ${s} end eye works again.`,
          };
    case 'middle_stuck':
      return {
        what: 'The middle eye keeps saying "a truck is on the bridge".',
        means: 'No new truck can come in.',
        todo: 'Please look at the bridge. If it is empty, call the engineer.',
        fixed: 'The middle eye works again.',
      };
    case 'middle_dead':
      return {
        what: 'Three trucks in a row did not stop on the middle eye.',
        means: 'The middle eye may be broken, or trucks stop in the wrong place.',
        todo: 'Please watch the next truck. Call the engineer if it happens again.',
        fixed: 'Trucks stop on the middle eye again.',
      };
    case 'turned_away':
      return {
        what: 'Trucks are told to wait, but the bridge may be empty.',
        means: 'An eye may be stuck. Trucks are being turned away.',
        todo: 'Please look at the bridge. Call the engineer if it is empty.',
        fixed: 'Trucks are let in again.',
      };
    case 'no_vehicle':
      return {
        what:
          c.sinceStart === true
            ? 'No truck has come since the controller started.'
            : `No truck has come for ${String(c.hours ?? 3)} hours.`,
        means: 'Nobody may be coming. Or the camera and the eyes are asleep.',
        todo: 'Please look at the road. Check the camera is on.',
        fixed: 'A truck has come again.',
      };
  }
}

/** `WB02 · LEFT · STOP` */
export function headerOf(weighbridgeId: string, side: Side | null, level: ProblemLevel): string {
  return [weighbridgeId, side ?? 'GATE', level === 'stop' ? 'STOP' : 'CHECK'].join(' · ');
}

/** One line for a phone message or one TUI row. */
export function oneLine(header: string, w: Words): string {
  return `${header}: ${w.what} ${w.means} ${w.todo}`;
}
