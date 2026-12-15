import type { CycleState } from '../domain/cycle.js';
import { opposite, type Side } from '../domain/side.js';
import type { Clock } from './ports/clock.js';
import type { AudioPlayer } from './ports/audio-player.js';
import type { LedDisplay } from './ports/led-display.js';
import type { Logger } from './ports/logger.js';

const SIDES: readonly Side[] = ['LEFT', 'RIGHT'];
/** A failed write is tried again after this long, so a dead sign is not hammered. */
const RETRY_MS = 5000;

/** What the signs are decided from. Plain data, built by the coordinator. */
export interface SignView {
  readonly nowMs: number;
  readonly mode: 'RUNNING' | 'HELD' | 'SHUTTING_DOWN';
  /** The cycle holding the bridge, if any. */
  readonly cycle: {
    readonly plate: string;
    readonly side: Side;
    readonly state: CycleState;
  } | null;
  /** The last cycle's gate: the bridge is still being left. `onBridge`: the middle sensor is not yet low. */
  readonly leaving: {
    readonly kind: 'passed' | 'aborted';
    readonly side: Side;
    readonly plate: string;
    readonly problem: boolean;
    readonly atMs: number;
    readonly onBridge: boolean;
  } | null;
  /** The live waiting list, first in line first. */
  readonly waiting: readonly { readonly plate: string; readonly side: Side }[];
}

/** Row 1 is the plate or the word, row 2 the action word. */
export interface SignText {
  readonly row1: string;
  readonly row2: string;
}

const word = (row1: string): SignText => ({ row1, row2: '' });
const withPlate = (plate: string, action: string): SignText => ({ row1: plate, row2: action });

const BEFORE_POSITIONED: readonly CycleState[] = [
  'ADMITTING',
  'OPENING_ENTRY',
  'AWAITING_POSITION',
];
const ON_BRIDGE: readonly CycleState[] = ['SENDING_TO_KIOSK', 'AWAITING_WEIGHMENT'];

/**
 * What each sign shows, null for blank (15 R3, 14 §5). Priority per sign: the truck being served
 * (`GO`, `KIOSK`), `EXIT` for a truck leaving past it, `<plate> WAIT`, `STOP`, blank.
 * Pure: the same view always gives the same answer, which is why a call and a clear cannot race.
 */
export function desiredSigns(view: SignView): Record<Side, SignText | null> {
  const out: Record<Side, SignText | null> = { LEFT: null, RIGHT: null };
  const busy = view.cycle !== null || view.leaving !== null;
  const calm = view.mode !== 'RUNNING';

  const trouble = view.leaving?.problem === true ? view.leaving : null;
  for (const side of SIDES) {
    const first = view.waiting.find((w) => w.side === side);
    if (trouble !== null && trouble.side === side && view.cycle === null) {
      out[side] = withPlate(trouble.plate, 'WAIT');
    } else if (first !== undefined) {
      out[side] = withPlate(first.plate, 'WAIT');
    } else if (busy || calm) {
      out[side] = word('STOP');
    }
  }

  const cycle = view.cycle;
  if (cycle !== null) {
    if (BEFORE_POSITIONED.includes(cycle.state)) out[cycle.side] = withPlate(cycle.plate, 'GO');
    else if (ON_BRIDGE.includes(cycle.state)) out[cycle.side] = withPlate(cycle.plate, 'KIOSK');
    else if (cycle.state === 'OPENING_EXIT') out[opposite(cycle.side)] = word('EXIT');
  } else if (view.leaving?.kind === 'passed' && view.leaving.onBridge) {
    out[opposite(view.leaving.side)] = word('EXIT');
  }
  return out;
}

const key = (text: SignText | null): string => (text === null ? '' : `${text.row1}|${text.row2}`);

export interface DriverSignsDeps {
  readonly led: LedDisplay;
  readonly audio: AudioPlayer;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly view: () => SignView | null;
  readonly intervalMs: number;
  readonly attentionS: number;
  /** How long an operator's own LED text stays before the signs take over again. */
  readonly overrideMs: number;
}

/**
 * The only writer of the LED signs while `queue.enabled` (15 R3). One loop per sign compares what
 * the sign should show with what it was last told and writes only on a change, so a failed write
 * is simply retried and no text can go stale. It also plays the `OPERATOR` clip for a print,
 * weight or kiosk problem, once at once and again after `attentionS`.
 */
export class DriverSigns {
  private readonly written: Record<Side, string | null> = { LEFT: null, RIGHT: null };
  private readonly retryAtMs: Record<Side, number> = { LEFT: 0, RIGHT: 0 };
  private readonly override: Record<Side, { text: SignText | null; untilMs: number } | null> = {
    LEFT: null,
    RIGHT: null,
  };
  private announcedAtMs: number | null = null;
  private alertedAtMs: number | null = null;

  constructor(private readonly d: DriverSignsDeps) {}

  /** `STOP` on both signs: the start-up and shutdown message, which also wipes a stale text. */
  async stopMessage(): Promise<void> {
    await Promise.all(
      SIDES.map(async (side) => {
        const result = await this.d.led.show(side, 'STOP');
        this.written[side] = result === 'ok' ? key(word('STOP')) : null;
      }),
    );
  }

  /** The operator's manual text. The signs leave it for `overrideMs`, then take over again. */
  hold(side: Side, text: string): Promise<'ok' | 'failed'> {
    const shown = text === '' ? null : word(text);
    this.override[side] = { text: shown, untilMs: this.d.clock.monotonicMs() + this.d.overrideMs };
    return this.sync(side, true);
  }

  async run(signal: AbortSignal): Promise<void> {
    await Promise.all([
      ...SIDES.map((side) => this.loop(side, signal)),
      this.attentionLoop(signal),
    ]);
  }

  private async loop(side: Side, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.sync(side, false);
      } catch (error) {
        this.d.logger.error('signs_failed', { side, error: String(error) });
      }
      await this.d.clock.sleep(this.d.intervalMs, signal);
    }
  }

  private async sync(side: Side, forced: boolean): Promise<'ok' | 'failed'> {
    const now = this.d.clock.monotonicMs();
    const held = this.override[side];
    let want: SignText | null;
    if (held !== null && held.untilMs > now) {
      want = held.text;
    } else {
      this.override[side] = null;
      const view = this.d.view();
      if (view === null) return 'ok';
      want = desiredSigns(view)[side];
    }
    if (key(want) === this.written[side] && !forced) return 'ok';
    if (!forced && now < this.retryAtMs[side]) return 'ok';
    const result =
      want === null
        ? await this.d.led.clear(side)
        : await this.d.led.show(side, want.row1, want.row2);
    if (result === 'ok') {
      this.written[side] = key(want);
      this.d.logger.info('sign_written', { side, row1: want?.row1 ?? '', row2: want?.row2 ?? '' });
    } else {
      this.written[side] = null;
      this.retryAtMs[side] = now + RETRY_MS;
    }
    return result;
  }

  private async attentionLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      this.attention(this.d.view());
      await this.d.clock.sleep(this.d.intervalMs, signal);
    }
  }

  private attention(view: SignView | null): void {
    const leaving = view?.leaving;
    if (view === null || leaving == null || !leaving.problem || view.cycle !== null) return;
    if (this.announcedAtMs !== leaving.atMs) {
      this.announcedAtMs = leaving.atMs;
      void this.d.audio.play(leaving.side, 'OPERATOR');
    }
    if (
      this.alertedAtMs !== leaving.atMs &&
      view.nowMs - leaving.atMs >= this.d.attentionS * 1000
    ) {
      this.alertedAtMs = leaving.atMs;
      this.d.logger.warn('operator_attention', { plate: leaving.plate, side: leaving.side });
      void this.d.audio.play(leaving.side, 'OPERATOR');
    }
  }
}
