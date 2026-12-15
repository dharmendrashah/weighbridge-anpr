import { describe, expect, it } from 'vitest';
import { QuarantineSensors } from '../../src/application/quarantine-sensors.js';
import { createHarness } from '../fakes/harness.js';
import { FakeClock } from '../fakes/fake-clock.js';
import { FakeSensors, RecordingLogger } from '../fakes/fakes.js';

function setup(faultAfterS = 900, running = () => false) {
  const clock = new FakeClock();
  const raw = new FakeSensors();
  const logger = new RecordingLogger();
  const q = new QuarantineSensors(raw, {
    clock,
    logger,
    faultAfterS,
    hasRunningCycle: running,
    endCount: 2,
  });
  /** Reads every 5 s for `seconds`. */
  const idleFor = async (seconds: number): Promise<void> => {
    for (let t = 0; t < seconds; t += 5) {
      await q.read();
      clock.now += 5000;
    }
    await q.read();
  };
  return { clock, raw, logger, q, idleFor };
}

describe('QuarantineSensors', () => {
  it('does nothing when faultAfterS is 0', async () => {
    const t = setup(0);
    t.raw.set('low', 'high', 'low');
    await t.idleFor(3600);
    expect((await t.q.read()).ends).toEqual(['high', 'low']);
    expect(t.q.faultyLabels()).toEqual([]);
  });

  it('keeps reporting high until faultAfterS has passed', async () => {
    const t = setup();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(600);
    expect((await t.q.read()).ends).toEqual(['high', 'low']);
    expect(t.q.suspectLabels()[0]?.sensor).toBe('S1');
  });

  it('ignores an end sensor stuck high with no truck, and says so', async () => {
    const t = setup();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(901);
    expect((await t.q.read()).ends).toEqual(['low', 'low']);
    expect(t.q.faultyLabels()).toEqual(['S1']);
    expect(t.logger.find('sensor_quarantined')?.fields).toMatchObject({ sensor: 'S1' });
    expect(t.logger.entries.filter((e) => e.event === 'sensor_quarantined')).toHaveLength(1);
  });

  it('names the second end sensor S3', async () => {
    const t = setup();
    t.raw.set('low', 'low', 'high');
    await t.idleFor(901);
    expect(t.q.faultyLabels()).toEqual(['S3']);
  });

  it('never masks the middle sensor', async () => {
    const t = setup();
    t.raw.set('high', 'low', 'low');
    await t.idleFor(5000);
    expect((await t.q.read()).middle).toBe('high');
    expect(t.q.faultyLabels()).toEqual([]);
  });

  it('never counts a reading taken while a cycle runs', async () => {
    let running = true;
    const t = setup(900, () => running);
    t.raw.set('high', 'high', 'high');
    await t.idleFor(3000);
    expect(t.q.faultyLabels()).toEqual([]);
    running = false;
    await t.q.read();
    t.clock.now += 899_000;
    await t.q.read();
    expect(t.q.faultyLabels()).toEqual([]);
  });

  it('a low reading restarts the clock', async () => {
    const t = setup();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(800);
    t.raw.set('low', 'low', 'low');
    await t.q.read();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(800);
    expect(t.q.faultyLabels()).toEqual([]);
  });

  it('never turns unknown into low', async () => {
    const t = setup();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(901);
    t.raw.unreadable();
    expect(await t.q.read()).toEqual({ middle: 'unknown', ends: ['unknown', 'unknown'] });
  });

  it('trusts the sensor again after three low readings in a row', async () => {
    const t = setup();
    t.raw.set('low', 'high', 'low');
    await t.idleFor(901);
    t.raw.set('low', 'low', 'low');
    await t.q.read();
    await t.q.read();
    expect(t.q.faultyLabels()).toEqual(['S1']);
    await t.q.read();
    expect(t.q.faultyLabels()).toEqual([]);
    expect(t.logger.find('sensor_restored')).toBeDefined();
    t.raw.set('low', 'high', 'low');
    expect((await t.q.read()).ends[0]).toBe('high');
  });

  it('ignores a masked sensor while a cycle runs too', async () => {
    let running = false;
    const t = setup(900, () => running);
    t.raw.set('low', 'high', 'low');
    await t.idleFor(901);
    running = true;
    expect((await t.q.read()).ends).toEqual(['low', 'low']);
  });
});

describe('a stuck end sensor in a real cycle', () => {
  it('refuses trucks with pad_occupied, then admits them once it is quarantined', async () => {
    const h = createHarness({}, 900);
    h.sensors.set('low', 'high', 'low');
    expect((await h.submit('A1', 'LEFT')).status).toBe('rejected');
    let admitted = false;
    for (let t = 0; t < 960 && !admitted; t += 5) {
      await h.clock.advance(5000);
      admitted = (await h.submit('A1', 'LEFT')).status === 'accepted';
    }
    expect(admitted).toBe(true);
    expect(h.quarantine.faultyLabels()).toEqual(['S1']);
    h.sensors.set('high', 'high', 'low');
    await h.reach('AWAITING_WEIGHMENT');
  });

  it('shows the quarantine in the status', async () => {
    const h = createHarness({}, 900);
    h.sensors.set('low', 'high', 'low');
    for (let t = 0; t < 960; t += 5) {
      await h.clock.advance(5000);
      await h.quarantine.read();
    }
    const status = await h.clock.settle(h.status.snapshot());
    expect(status.sensors.faulty).toEqual(['S1']);
    expect(status.sensors.values.S1).toBe('high');
  });
});
