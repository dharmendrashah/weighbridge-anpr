import { describe, expect, it } from 'vitest';
import { StableCondition } from '../../src/domain/stable-condition.js';
import { opposite } from '../../src/domain/side.js';
import { createVehicleNumber, normaliseVehicleKey } from '../../src/domain/vehicle-number.js';

describe('opposite', () => {
  it('swaps the sides', () => {
    expect(opposite('LEFT')).toBe('RIGHT');
    expect(opposite('RIGHT')).toBe('LEFT');
  });
});

describe('normaliseVehicleKey', () => {
  it.each([
    ['mh12-ab 1234', 'MH12AB1234'],
    ['0000', '0'],
    ['007', '7'],
    [7, '7'],
    ['00A1', '00A1'],
    ['  ', null],
    ['--', null],
  ])('%j -> %j', (input, expected) => {
    expect(normaliseVehicleKey(input)).toBe(expected);
  });
});

describe('createVehicleNumber', () => {
  it('trims and keeps the display value', () => {
    expect(createVehicleNumber('  MH12 AB 1234 ')).toEqual({
      display: 'MH12 AB 1234',
      key: 'MH12AB1234',
    });
  });
  it('refuses empty, symbol-only and over-long values', () => {
    expect(createVehicleNumber('   ')).toBeNull();
    expect(createVehicleNumber('---')).toBeNull();
    expect(createVehicleNumber('A'.repeat(31))).toBeNull();
    expect(createVehicleNumber('A'.repeat(30))).not.toBeNull();
  });
});

describe('StableCondition', () => {
  it('is stable after N ms of matching samples', () => {
    const s = new StableCondition(1000, 300);
    for (let t = 0; t <= 900; t += 100) s.feed(true, t);
    expect(s.isStable()).toBe(false);
    s.feed(true, 1000);
    expect(s.isStable()).toBe(true);
  });

  it('a non-matching sample resets it', () => {
    const s = new StableCondition(1000, 300);
    for (let t = 0; t <= 1000; t += 100) s.feed(true, t);
    s.feed(false, 1100);
    expect(s.isStable()).toBe(false);
    s.feed(true, 1200);
    expect(s.isStable()).toBe(false);
  });

  it('a gap larger than maxGap restarts the timer', () => {
    const s = new StableCondition(1000, 300);
    s.feed(true, 0);
    s.feed(true, 100);
    s.feed(true, 1500);
    expect(s.isStable()).toBe(false);
    s.feed(true, 1600);
    for (let t = 1700; t <= 2500; t += 100) s.feed(true, t);
    expect(s.isStable()).toBe(true);
  });
});
