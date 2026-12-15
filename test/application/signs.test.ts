import { describe, expect, it } from 'vitest';
import { desiredSigns, type SignView } from '../../src/application/driver-signs.js';
import { createHarness, testQueueConfig, type Harness } from '../fakes/harness.js';

type Side = 'LEFT' | 'RIGHT';

const view = (over: Partial<SignView> = {}): SignView => ({
  nowMs: 0,
  mode: 'RUNNING',
  cycle: null,
  leaving: null,
  waiting: [],
  ...over,
});

const leaving = (over: Partial<NonNullable<SignView['leaving']>> = {}) => ({
  kind: 'passed' as const,
  side: 'LEFT' as Side,
  plate: 'A1',
  problem: false,
  atMs: 0,
  onBridge: true,
  ...over,
});

const text = (row1: string, row2 = '') => ({ row1, row2 });

describe('desiredSigns (14 §5, 15 R3)', () => {
  it('is blank when nothing is happening', () => {
    expect(desiredSigns(view())).toEqual({ LEFT: null, RIGHT: null });
  });

  it('says STOP on both signs while admissions are held or the service is stopping', () => {
    for (const mode of ['HELD', 'SHUTTING_DOWN'] as const) {
      expect(desiredSigns(view({ mode }))).toEqual({ LEFT: text('STOP'), RIGHT: text('STOP') });
    }
  });

  it('shows the plate and GO to the called truck, STOP to the other side', () => {
    for (const state of ['ADMITTING', 'OPENING_ENTRY', 'AWAITING_POSITION'] as const) {
      expect(desiredSigns(view({ cycle: { plate: 'A1', side: 'RIGHT', state } }))).toEqual({
        LEFT: text('STOP'),
        RIGHT: text('A1', 'GO'),
      });
    }
  });

  it('shows KIOSK once the truck is on the bridge', () => {
    for (const state of ['SENDING_TO_KIOSK', 'AWAITING_WEIGHMENT'] as const) {
      expect(desiredSigns(view({ cycle: { plate: 'A1', side: 'LEFT', state } }))).toEqual({
        LEFT: text('A1', 'KIOSK'),
        RIGHT: text('STOP'),
      });
    }
  });

  it('shows EXIT only on the exit sign, and STOP to the entry side behind', () => {
    const cycle = { plate: 'A1', side: 'LEFT' as Side, state: 'OPENING_EXIT' as const };
    expect(desiredSigns(view({ cycle }))).toEqual({ LEFT: text('STOP'), RIGHT: text('EXIT') });
    expect(desiredSigns(view({ leaving: leaving() }))).toEqual({
      LEFT: text('STOP'),
      RIGHT: text('EXIT'),
    });
    expect(desiredSigns(view({ leaving: leaving({ side: 'RIGHT' }) }))).toEqual({
      LEFT: text('EXIT'),
      RIGHT: text('STOP'),
    });
  });

  it('goes to STOP on both once the truck has left the platform, until the handover is over', () => {
    expect(desiredSigns(view({ leaving: leaving({ onBridge: false }) }))).toEqual({
      LEFT: text('STOP'),
      RIGHT: text('STOP'),
    });
  });

  it('shows <plate> WAIT on the entry side after a print, weight or kiosk problem', () => {
    const l = leaving({ kind: 'aborted', problem: true, plate: 'A1' });
    expect(desiredSigns(view({ leaving: l }))).toEqual({
      LEFT: text('A1', 'WAIT'),
      RIGHT: text('STOP'),
    });
  });

  it('shows <plate> WAIT to the first waiting plate of each side, never to the second', () => {
    const waiting = [
      { plate: 'B2', side: 'RIGHT' as Side },
      { plate: 'C3', side: 'RIGHT' as Side },
      { plate: 'D4', side: 'LEFT' as Side },
    ];
    expect(desiredSigns(view({ waiting, leaving: leaving({ onBridge: false }) }))).toEqual({
      LEFT: text('D4', 'WAIT'),
      RIGHT: text('B2', 'WAIT'),
    });
    expect(desiredSigns(view({ waiting }))).toEqual({
      LEFT: text('D4', 'WAIT'),
      RIGHT: text('B2', 'WAIT'),
    });
  });

  it('GO and EXIT outrank WAIT, and WAIT outranks STOP', () => {
    const waiting = [
      { plate: 'B2', side: 'LEFT' as Side },
      { plate: 'C3', side: 'RIGHT' as Side },
    ];
    expect(
      desiredSigns(
        view({ waiting, cycle: { plate: 'A1', side: 'LEFT', state: 'AWAITING_POSITION' } }),
      ),
    ).toEqual({ LEFT: text('A1', 'GO'), RIGHT: text('C3', 'WAIT') });
    expect(desiredSigns(view({ waiting, leaving: leaving() }))).toEqual({
      LEFT: text('B2', 'WAIT'),
      RIGHT: text('EXIT'),
    });
  });
});

const queued = (): Harness => createHarness({ queue: testQueueConfig });

const shownOn = (h: Harness, side: Side): string[] =>
  h.led.shown.filter((s) => s.side === side).map((s) => `${s.text}${s.row2 ? ` ${s.row2}` : ''}`);

function startSigns(h: Harness): () => void {
  const stop = new AbortController();
  if (h.signs === null) throw new Error('not a queue harness');
  void h.signs.run(stop.signal);
  return () => stop.abort();
}

describe('DriverSigns', () => {
  it('writes the exact sequence of one cycle on both signs, once per change', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.clock.advance(1000);
    expect(h.led.cleared).toEqual(['LEFT', 'RIGHT']);

    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.clock.advance(1000);
    await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle('A1').key });
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    await h.clock.advance(1000);
    h.sensors.empty();
    await h.clock.advance(60_000);
    stop();

    expect(shownOn(h, 'LEFT')).toEqual(['A1 GO', 'A1 KIOSK', 'STOP']);
    expect(shownOn(h, 'RIGHT')).toEqual(['STOP', 'EXIT', 'STOP']);
    expect(h.led.cleared).toEqual(['LEFT', 'RIGHT', 'LEFT', 'RIGHT']);
    expect(h.audio.played).toEqual([
      { side: 'LEFT', clip: 'GO_LEFT' },
      { side: 'LEFT', clip: 'KIOSK' },
      { side: 'LEFT', clip: 'EXIT_RIGHT' },
    ]);
  });

  it('a RIGHT truck is spoken to as the right side and exits left', async () => {
    const h = queued();
    expect((await h.submit('A1', 'RIGHT')).status).toBe('accepted');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle('A1').key });
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    expect(h.audio.played.map((p) => p.clip)).toEqual(['GO_RIGHT', 'KIOSK', 'EXIT_LEFT']);
  });

  it('a truck waiting for its turn sees its own plate and WAIT, then GO', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.submit('A1', 'LEFT');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.submit('B2', 'RIGHT');
    await h.clock.advance(1000);
    expect(shownOn(h, 'RIGHT').at(-1)).toBe('B2 WAIT');
    stop();
  });

  it('does not write again while nothing changes, and retries a failed write later', async () => {
    const h = queued();
    h.led.result = 'failed';
    const stop = startSigns(h);
    await h.clock.advance(1000);
    expect(h.led.cleared).toEqual(['LEFT', 'RIGHT']);
    await h.clock.advance(3000);
    expect(h.led.cleared).toEqual(['LEFT', 'RIGHT']);
    h.led.result = 'ok';
    await h.clock.advance(3000);
    expect(h.led.cleared).toEqual(['LEFT', 'RIGHT', 'LEFT', 'RIGHT']);
    await h.clock.advance(20_000);
    expect(h.led.cleared).toHaveLength(4);
    stop();
  });

  it('a dead sign on one side never delays the other', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.clock.advance(1000);
    h.led.shown.length = 0;
    const slow = h.led.show.bind(h.led);
    h.led.show = async (side, a, b) => {
      if (side === 'RIGHT') await h.clock.sleep(3000);
      return slow(side, a, b);
    };
    await h.submit('A1', 'LEFT');
    await h.clock.advance(700);
    expect(shownOn(h, 'LEFT')).toEqual(['A1 GO']);
    stop();
  });

  it('says OPERATOR once for a print problem and again after attentionS', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.submit('A1', 'LEFT');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.coordinator.reportWeighment({ kind: 'failed', key: null });
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    await h.clock.advance(1000);
    expect(shownOn(h, 'LEFT').at(-1)).toBe('A1 WAIT');
    expect(h.audio.played.filter((p) => p.clip === 'OPERATOR')).toHaveLength(1);
    await h.clock.advance(30_000);
    expect(h.audio.played.filter((p) => p.clip === 'OPERATOR')).toHaveLength(1);
    await h.clock.advance(31_000);
    expect(h.audio.played.filter((p) => p.clip === 'OPERATOR')).toHaveLength(2);
    expect(h.logger.events()).toContain('operator_attention');
    stop();
  });

  it('an operator reset says nothing and shows no WAIT', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.submit('A1', 'LEFT');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    const id = h.coordinator.activeInfo()?.cycleId ?? '';
    await h.clock.settle(h.operator.resetCycle('op', id));
    await h.clock.advance(1000);
    expect(shownOn(h, 'LEFT')).not.toContain('A1 WAIT');
    expect(h.audio.played.some((p) => p.clip === 'OPERATOR')).toBe(false);
    stop();
  });

  it('the operator can write a text; it holds for 30 s and the signs then take over', async () => {
    const h = queued();
    const stop = startSigns(h);
    await h.clock.advance(1000);
    await h.clock.settle(h.operator.writeLed('op', 'LEFT', 'TEST'));
    expect(shownOn(h, 'LEFT')).toEqual(['TEST']);
    await h.clock.advance(20_000);
    expect(shownOn(h, 'LEFT')).toEqual(['TEST']);
    await h.clock.advance(11_000);
    expect(h.led.cleared.filter((s) => s === 'LEFT')).toHaveLength(2);
    stop();
  });

  it('the start-up and shutdown message is STOP on both signs', async () => {
    const h = queued();
    await h.signs?.stopMessage();
    expect(shownOn(h, 'LEFT')).toEqual(['STOP']);
    expect(shownOn(h, 'RIGHT')).toEqual(['STOP']);
  });

  it('with the flag off there are no signs and the cycle writes the plate itself', () => {
    const h = createHarness();
    expect(h.signs).toBeNull();
    expect(h.coordinator.signView()).toBeNull();
  });
});
