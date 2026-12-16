import type { Side } from '../domain/side.js';

/**
 * The words the operator reads, always in the same order: where (the part), what is wrong, why it
 * matters (who was hurt), how to check and fix it. Plain words, but exact: the part name, the
 * address or sensor input, and the command to test it. "Eye" is a position sensor.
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
  /** The part, such as `LED SIGN`. */
  readonly where: string;
  readonly what: string;
  /** Why it matters. Names the truck that was hurt when we know it. */
  readonly means: string;
  /** How to check and fix it, in numbered steps. */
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
  /** The sensor label (S1, S2, S3) and the gate-box input it is wired to. */
  readonly sensor?: string;
  readonly input?: number;
  /** The network address of the device that is failing. */
  readonly address?: string;
  /** The last truck that came while this was wrong. */
  readonly truck?: { readonly plate: string; readonly side: Side; readonly agoMs: number };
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

const ago = (ms: number): string => {
  const min = Math.round(ms / 60_000);
  return min < 1 ? 'just now' : `${String(min)} min ago`;
};

/** `Truck 4132 (RIGHT) came 3 min ago, but` or null when no truck was hurt. */
function truckCame(c: WordsContext): string | null {
  const t = c.truck;
  return t === undefined ? null : `Truck ${t.plate} (${t.side}) came ${ago(t.agoMs)}, but`;
}

const at = (address: string | undefined): string => (address === undefined ? '' : ` (${address})`);

const sensorName = (c: WordsContext): string => c.sensor ?? 'the eye';
const sensorInput = (c: WordsContext): string =>
  c.sensor === undefined || c.input === undefined
    ? sensorName(c)
    : `${c.sensor} (ADAM input ${String(c.input)})`;

export function wordsFor(kind: ProblemKind, c: WordsContext): Words {
  const s = lower(c.side);
  const came = truckCame(c);
  switch (kind) {
    case 'led':
      return {
        where: 'LED SIGN',
        what: `The ${s} sign${at(c.address)} is not answering.`,
        means:
          came === null
            ? 'Drivers cannot read the words on this sign.'
            : `${came} we could not show it on the ${s} sign.`,
        todo: `1) Check the ${s} sign has power. 2) Check its network cable. 3) Test it: wb-controller bench led ${s} TEST`,
        fixed: `The ${s} sign works again.`,
      };
    case 'speaker':
      return {
        where: 'SPEAKER',
        what: `The ${s} speaker did not play.`,
        means:
          came === null
            ? 'Drivers cannot hear the voice.'
            : `${came} we could not say it on the speaker.`,
        todo: `1) Check the speaker is on and its USB cable is in. 2) Turn the volume up. 3) Test it: wb-controller bench audio ${s} kiosk`,
        fixed: `The ${s} speaker works again.`,
      };
    case 'kiosk':
      return {
        where: 'KIOSK',
        what: `The kiosk computer${at(c.address)} is not answering.`,
        means:
          came === null
            ? 'We cannot tell it which truck is here. Nobody can be weighed.'
            : `${came} we could not send it to the kiosk. Nobody can be weighed.`,
        todo: '1) Check the kiosk computer is on. 2) Check its program is open. 3) Still down: call the engineer.',
        fixed: 'The kiosk computer answers again.',
      };
    case 'adam':
      return {
        where: 'ADAM GATE BOX',
        what: `The gate box${at(c.address)} is not answering.`,
        means:
          came === null
            ? 'We cannot read the position sensors or lift the booms. No truck can come in.'
            : `${came} we could not read the position sensors. No truck can come in.`,
        todo: '1) Check the box has power. 2) Check its network cable. 3) Still down: call the engineer.',
        fixed: 'The gate box answers again.',
      };
    case 'boom':
      return {
        where: 'BOOM',
        what: `The ${s} boom did not move when we asked.`,
        means:
          came === null
            ? 'A truck may be stuck behind the bar.'
            : `${came} the ${s} boom did not move. The truck may be stuck behind the bar.`,
        todo: `1) Go to the ${s} boom and lift it by hand. 2) Call the engineer.`,
        fixed: `The ${s} boom moves again.`,
      };
    case 'end_stuck':
      return c.ignored === true
        ? {
            where: c.sensor === undefined ? 'POSITION SENSOR' : `POSITION SENSOR ${c.sensor}`,
            what: `${sensorInput(c)} said "truck here" for ${String(c.minutes ?? 15)} minutes, so we ignore it.`,
            means: `A truck at the ${s} end would not be seen.`,
            todo: `1) Look at the ${s} end: is a truck standing there? 2) If empty, clean ${sensorName(c)} and check its wire. 3) Keep the booms down until it is fixed.`,
            fixed: `The ${s} end eye works again.`,
          }
        : {
            where: c.sensor === undefined ? 'POSITION SENSOR' : `POSITION SENSOR ${c.sensor}`,
            what: `${sensorInput(c)} has said "truck here" for ${String(c.minutes ?? 15)} minutes.`,
            means: `Nobody may be there. Trucks on the ${s} side must wait.`,
            todo: `1) Look at the ${s} end: is a truck standing there? 2) If empty, clean ${sensorName(c)} and check its wire. 3) Still stuck: call the engineer.`,
            fixed: `The ${s} end eye works again.`,
          };
    case 'middle_stuck':
      return {
        where: `POSITION SENSOR ${c.sensor ?? 'S2'} (MIDDLE)`,
        what: `${sensorInput(c)} has said "truck on the bridge" for ${String(c.minutes ?? 15)} minutes.`,
        means:
          came === null
            ? 'No new truck can come in.'
            : `${came} it could not come in. No new truck can come in.`,
        todo: '1) Look at the bridge: is a truck on it? 2) If empty, clean the middle eye and check its wire. 3) Still stuck: call the engineer.',
        fixed: 'The middle eye works again.',
      };
    case 'middle_dead':
      return {
        where: `POSITION SENSOR ${c.sensor ?? 'S2'} (MIDDLE)`,
        what: 'Three trucks in a row did not stop on the middle eye.',
        means: 'The middle eye may be broken, or trucks stop in the wrong place.',
        todo: '1) Watch where the next truck stops. 2) Check the middle eye is clean and its wire is fixed. 3) It happens again: call the engineer.',
        fixed: 'Trucks stop on the middle eye again.',
      };
    case 'turned_away':
      return {
        where: 'POSITION SENSORS',
        what: 'Trucks are told "bridge busy", but the bridge may be empty.',
        means:
          came === null
            ? 'An eye may be stuck. Trucks are being turned away.'
            : `${came} it was turned away. An eye may be stuck.`,
        todo: '1) Look at the bridge: is it empty? 2) If empty, open wb-controller tui and see which of S1, S2, S3 stays HIGH. 3) Clean that eye or call the engineer.',
        fixed: 'Trucks are let in again.',
      };
    case 'no_vehicle':
      return {
        where: 'ANPR CAMERA',
        what:
          c.sinceStart === true
            ? 'No truck has come since the controller started.'
            : `No truck has come for ${String(c.hours ?? 3)} hours.`,
        means: 'Nobody may be coming. Or the camera and the eyes are asleep.',
        todo: '1) Look at the road. 2) Check the camera is on and sending plates. 3) Still nothing: call the engineer.',
        fixed: 'A truck has come again.',
      };
  }
}

/** `WB02 · LEFT · LED SIGN`. A problem that is not on one side says BOTH. */
export function headerOf(weighbridgeId: string, side: Side | null, where: string): string {
  return [weighbridgeId, side ?? 'BOTH', where].join(' · ');
}

/** One line for a phone message: `STOP: WB02 · LEFT · LED SIGN | WHAT: … | WHY: … | HOW: …` */
export function oneLine(level: ProblemLevel, header: string, w: Words): string {
  const tag = level === 'stop' ? 'STOP' : 'CHECK';
  return `${tag}: ${header} | WHAT: ${w.what} | WHY: ${w.means} | HOW: ${w.todo}`;
}
