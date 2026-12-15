import { describe, expect, it } from 'vitest';
import { bridgeFree } from '../../src/application/bridge-gate.js';
import { Leaving } from '../../src/application/leaving.js';
import { WaitingList } from '../../src/application/waiting-list.js';
import type { SensorSnapshot, SensorValue } from '../../src/application/ports/platform-sensors.js';
import { entryEndIndex, exitEndIndex } from '../../src/domain/side.js';
import { createVehicleNumber } from '../../src/domain/vehicle-number.js';

const snap = (middle: SensorValue, left: SensorValue, right: SensorValue): SensorSnapshot => ({
  middle,
  ends: [left, right],
});

describe('end mapping', () => {
  it('ends[0] is the LEFT entry, ends[1] the RIGHT entry; the exit is the other', () => {
    expect([entryEndIndex('LEFT'), exitEndIndex('LEFT')]).toEqual([0, 1]);
    expect([entryEndIndex('RIGHT'), exitEndIndex('RIGHT')]).toEqual([1, 0]);
  });
});

describe('bridgeFree', () => {
  it.each([
    ['all low', snap('low', 'low', 'low'), 'LEFT', { free: true }],
    ['own entry high is ignored', snap('low', 'high', 'low'), 'LEFT', { free: true }],
    ['own entry high is ignored (right)', snap('low', 'low', 'high'), 'RIGHT', { free: true }],
    ['exit end high', snap('low', 'low', 'high'), 'LEFT', { free: false, reason: 'exit_end_high' }],
    ['middle high', snap('high', 'low', 'low'), 'LEFT', { free: false, reason: 'middle_high' }],
    [
      'own entry unknown blocks',
      snap('low', 'unknown', 'low'),
      'LEFT',
      { free: false, reason: 'sensors_unknown' },
    ],
    [
      'exit unknown blocks',
      snap('low', 'low', 'unknown'),
      'LEFT',
      { free: false, reason: 'sensors_unknown' },
    ],
    [
      'middle unknown blocks',
      snap('unknown', 'low', 'low'),
      'LEFT',
      { free: false, reason: 'sensors_unknown' },
    ],
    [
      'unknown beats middle high',
      snap('high', 'low', 'unknown'),
      'LEFT',
      { free: false, reason: 'sensors_unknown' },
    ],
  ] as const)('%s', (_name, snapshot, side, expected) => {
    expect(bridgeFree(snapshot, side)).toEqual(expected);
  });

  it('a missing end entry counts as unknown', () => {
    expect(bridgeFree({ middle: 'low', ends: ['low'] }, 'LEFT')).toEqual({
      free: false,
      reason: 'sensors_unknown',
    });
  });
});

describe('WaitingList', () => {
  const n = (text: string) => {
    const v = createVehicleNumber(text);
    if (v === null) throw new Error('bad plate');
    return v;
  };
  const list = () => new WaitingList({ ttlS: 10, max: 2, skipBlockS: 60 });

  it('numbers in first-seen order and keeps the place on a repeat', () => {
    const l = list();
    expect(l.touch('A', n('A1'), 'LEFT', 0)).toMatchObject({ position: 1 });
    expect(l.touch('B', n('B2'), 'LEFT', 100)).toMatchObject({ position: 2 });
    expect(l.touch('A', n('A1'), 'LEFT', 200)).toMatchObject({ position: 1 });
  });

  it('expires an entry ttlS after its last post', () => {
    const l = list();
    l.touch('A', n('A1'), 'LEFT', 0);
    l.touch('B', n('B2'), 'LEFT', 5000);
    expect(l.head(10_001)?.key).toBe('B');
    l.touch('A', n('A1'), 'LEFT', 12_000);
    expect(l.touch('A', n('A1'), 'LEFT', 12_000)).toMatchObject({ position: 2 });
  });

  it('is full at max, but a plate already in it is never refused', () => {
    const l = list();
    l.touch('A', n('A1'), 'LEFT', 0);
    l.touch('B', n('B2'), 'LEFT', 0);
    expect(l.touch('C', n('C3'), 'LEFT', 0)).toEqual({ kind: 'full' });
    expect(l.touch('B', n('B2'), 'LEFT', 1)).toMatchObject({ kind: 'entry' });
  });

  it('blocks a skipped plate until skipBlockS has passed', () => {
    const l = list();
    l.touch('A', n('A1'), 'LEFT', 0);
    l.skip('A', 1000);
    expect(l.touch('A', n('A1'), 'LEFT', 2000)).toEqual({ kind: 'blocked' });
    expect(l.touch('A', n('A1'), 'LEFT', 61_001)).toMatchObject({ kind: 'entry' });
  });

  it('reports a side conflict once', () => {
    const l = list();
    l.touch('A', n('A1'), 'LEFT', 0);
    expect(l.touch('A', n('A1'), 'RIGHT', 1)).toMatchObject({ sideConflict: true });
    expect(l.touch('A', n('A1'), 'RIGHT', 2)).toMatchObject({ sideConflict: false });
  });
});

describe('Leaving', () => {
  const cfg = { pollIntervalMs: 100, clearStableMs: 3000, handoverS: 15, sideChangeGapS: 10 };
  const feed = (l: Leaving, s: SensorSnapshot, fromMs: number, toMs: number) => {
    for (let t = fromMs; t <= toMs; t += 100) l.observe(s, t);
  };

  it('blocks until the middle has been low long enough', () => {
    const l = new Leaving('passed', 'LEFT', 0, cfg);
    feed(l, snap('high', 'low', 'high'), 0, 5000);
    expect(l.blocks('LEFT', 5000)).toBe('bridge_busy');
    feed(l, snap('low', 'low', 'low'), 5100, 8200);
    expect(l.blocks('LEFT', 8200)).toBe('handover');
    feed(l, snap('low', 'low', 'low'), 8300, 15_000);
    expect(l.blocks('LEFT', 15_000)).toBeNull();
  });

  it('a dip of the middle resets the stable time', () => {
    const l = new Leaving('passed', 'LEFT', 0, cfg);
    feed(l, snap('low', 'low', 'low'), 0, 2900);
    l.observe(snap('high', 'low', 'low'), 3000);
    feed(l, snap('low', 'low', 'low'), 3100, 5000);
    expect(l.middleStable()).toBe(false);
  });

  it('the other side also needs its entry end seen low and the gap', () => {
    const l = new Leaving('passed', 'LEFT', 0, cfg);
    feed(l, snap('low', 'low', 'high'), 0, 16_000);
    expect(l.blocks('RIGHT', 16_000)).toBe('side_change');
    feed(l, snap('low', 'low', 'low'), 16_100, 16_200);
    expect(l.blocks('RIGHT', 16_200)).toBeNull();
  });

  it('an aborted leaving needs only the middle', () => {
    const l = new Leaving('aborted', 'LEFT', 0, cfg);
    feed(l, snap('low', 'high', 'high'), 0, 3000);
    expect(l.blocks('RIGHT', 3000)).toBeNull();
  });

  it('measures the handover from the pass to a stable low middle', () => {
    const l = new Leaving('passed', 'LEFT', 1000, cfg);
    feed(l, snap('high', 'low', 'high'), 1000, 4000);
    feed(l, snap('low', 'low', 'low'), 4100, 8000);
    expect(l.handoverMs()).toBeGreaterThanOrEqual(6000);
  });
});
