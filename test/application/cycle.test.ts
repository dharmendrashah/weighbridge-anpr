import { describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../fakes/harness.js';

async function accepted(h: Harness, number = 'MH12AB1234', side: 'LEFT' | 'RIGHT' = 'LEFT') {
  const result = await h.submit(number, side);
  if (result.status !== 'accepted')
    throw new Error(`expected accepted, got ${JSON.stringify(result)}`);
  return result.cycleId;
}

async function toWeighment(h: Harness, number = 'MH12AB1234', side: 'LEFT' | 'RIGHT' = 'LEFT') {
  const id = await accepted(h, number, side);
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  return id;
}

const pass = (h: Harness, vehicleNo = 'MH12AB1234') =>
  h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle(vehicleNo).key });

describe('happy path', () => {
  it.each([
    ['LEFT', 'RIGHT'],
    ['RIGHT', 'LEFT'],
  ] as const)('arriving from %s opens %s as exit', async (entry, exit) => {
    const h = createHarness();
    await toWeighment(h, 'MH12AB1234', entry);
    expect(h.barrier.opens).toEqual([entry]);
    expect(h.led.shown).toEqual([{ side: entry, text: 'MH12AB1234' }]);
    expect(h.audio.played).toEqual([{ side: entry, clip: 'MOVE_FORWARD' }]);
    expect(h.kiosk.sent).toEqual(['MH12AB1234']);

    expect(await pass(h)).toBe('matched');
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual([entry, exit]);

    h.sensors.empty();
    await h.idle();
    expect(h.logger.events()).toContain('cycle_completed');
    expect(h.led.cleared).toEqual([entry]);
    expect(h.metrics.stats().cycles).toMatchObject({ total: 1, completed: 1 });
  });

  it('records phase timings', async () => {
    const h = createHarness();
    await toWeighment(h);
    await pass(h);
    await h.reach('AWAITING_CLEAR');
    h.sensors.empty();
    await h.idle();
    const record = h.metrics.stats().last[0];
    expect(record?.phases.position).toBeGreaterThanOrEqual(5000);
    expect(record?.phases.clear).toBeGreaterThanOrEqual(3000);
  });

  it('logs which sensor rose first', async () => {
    const h = createHarness();
    await accepted(h);
    h.sensors.set('low', 'low', 'high');
    await h.clock.advance(1000);
    h.sensors.set('high', 'high', 'high');
    await h.clock.advance(1000);
    const rises = h.logger.entries.filter((e) => e.event === 'first_sensor_high');
    expect(rises).toHaveLength(1);
    expect(rises[0]?.fields).toMatchObject({ sensors: ['S3'] });
  });

  it('gives a median beside the 95th percentile', async () => {
    const h = createHarness();
    for (const plate of ['A1', 'B2', 'C3']) {
      await toWeighment(h, plate);
      await pass(h, plate);
      await h.reach('AWAITING_CLEAR');
      h.sensors.empty();
      await h.idle();
      await h.clock.advance(15_000);
    }
    const total = h.metrics.stats().timings.total;
    expect(total?.count).toBe(3);
    expect(total?.p50Ms).toBeGreaterThan(0);
    expect(total?.p50Ms).toBeLessThanOrEqual(total?.p95Ms ?? 0);
  });

  it('a truck rolling over S2 does not count as positioned', async () => {
    const h = createHarness();
    await accepted(h);
    h.sensors.set('high', 'high', 'high');
    await h.clock.advance(3000);
    h.sensors.set('low', 'high', 'low');
    await h.clock.advance(1000);
    h.sensors.set('high', 'high', 'high');
    await h.clock.advance(3000);
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_POSITION');
    await h.clock.advance(2500);
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_WEIGHMENT');
  });

  it('LED and speaker failures do not stop the cycle', async () => {
    const h = createHarness();
    h.led.result = 'failed';
    h.audio.result = 'failed';
    await toWeighment(h);
    expect(h.logger.events()).toContain('led_show_failed');
    expect(h.logger.events()).toContain('audio_play_failed');
  });
});

describe('aborts', () => {
  it('entry barrier fault', async () => {
    const h = createHarness();
    h.barrier.result = 'fault';
    await accepted(h);
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'entry_barrier_fault' });
    expect(h.led.shown).toEqual([]);
  });

  it('position timeout', async () => {
    const h = createHarness();
    await accepted(h);
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'position_timeout' });
    expect(h.barrier.opens).toEqual(['LEFT']);
  });

  it('vehicle left before positioned (only after the middle sensor was seen high)', async () => {
    const h = createHarness();
    await accepted(h);
    await h.clock.advance(10_000);
    expect(h.coordinator.hasActiveCycle()).toBe(true);
    h.sensors.set('high', 'low', 'low');
    await h.clock.advance(500);
    h.sensors.empty();
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'vehicle_left' });
  });

  it('vehicle left before positioned (the exit end was seen high)', async () => {
    const h = createHarness();
    await accepted(h);
    h.sensors.set('low', 'low', 'high');
    await h.clock.advance(500);
    h.sensors.empty();
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'vehicle_left' });
  });

  it('a truck seen only on the entry end that goes dark for a while is still coming', async () => {
    const h = createHarness();
    await accepted(h);
    h.sensors.set('low', 'high', 'low');
    await h.clock.advance(500);
    h.sensors.empty();
    await h.clock.advance(10_000);
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_POSITION');
    h.sensors.set('high', 'low', 'low');
    await h.clock.advance(5500);
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_WEIGHMENT');
  });

  it('kiosk unreachable after all attempts, and the number is not remembered as recent', async () => {
    const h = createHarness();
    h.kiosk.defaultResult = 'failed';
    await accepted(h);
    h.truckOn();
    await h.idle();
    expect(h.kiosk.sent).toHaveLength(3);
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'kiosk_unreachable' });
    expect(h.barrier.opens).toEqual(['LEFT']);
    expect(h.coordinator.guardsInfo().recent).toEqual([]);
  });

  it('a callback during the retries stops them and is not turned into kiosk_unreachable', async () => {
    const h = createHarness();
    h.kiosk.defaultResult = 'failed';
    h.kiosk.onSend = (attempt) => {
      if (attempt === 2) void pass(h);
    };
    await accepted(h);
    h.truckOn();
    await h.reach('AWAITING_CLEAR');
    expect(h.kiosk.sent).toHaveLength(2);
    expect(h.barrier.opens).toEqual(['LEFT', 'RIGHT']);
  });

  it('a callback that arrives before the first ack is not lost', async () => {
    const h = createHarness();
    h.kiosk.onSend = () => {
      void pass(h);
    };
    await accepted(h);
    h.truckOn();
    await h.reach('AWAITING_CLEAR');
  });

  it('weighment failed', async () => {
    const h = createHarness();
    await toWeighment(h);
    const key = h.vehicle('MH12AB1234').key;
    expect(await h.coordinator.reportWeighment({ kind: 'failed', key })).toBe('matched');
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'weighment_failed' });
    expect(h.barrier.opens).toEqual(['LEFT']);
  });

  it('the cycle id is pushed to the kiosk and a callback echoing it is matched by id', async () => {
    const h = createHarness();
    const id = await toWeighment(h);
    expect(h.kiosk.sentCycleIds).toEqual([id]);
    expect(
      await h.coordinator.reportWeighment({ kind: 'pass', key: null, cycleId: 'older-visit' }),
    ).toBe('unmatched');
    expect(h.barrier.opens).toEqual(['LEFT']);
    expect(await h.coordinator.reportWeighment({ kind: 'pass', key: null, cycleId: id })).toBe(
      'matched',
    );
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual(['LEFT', 'RIGHT']);
  });

  it('a cycle id outranks the number: a stale id with the right number is refused', async () => {
    const h = createHarness();
    await toWeighment(h);
    const key = h.vehicle('MH12AB1234').key;
    expect(await h.coordinator.reportWeighment({ kind: 'pass', key, cycleId: 'stale' })).toBe(
      'unmatched',
    );
  });

  it('a failure without a number applies to the active cycle', async () => {
    const h = createHarness();
    await toWeighment(h);
    expect(await h.coordinator.reportWeighment({ kind: 'failed', key: null })).toBe('matched');
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'weighment_failed' });
  });

  it('weighment timeout counts from the first push', async () => {
    const h = createHarness();
    await toWeighment(h);
    const startedAt = h.clock.now;
    await h.idle();
    expect(h.clock.now - startedAt).toBeLessThanOrEqual(300_100);
    expect(h.clock.now - startedAt).toBeGreaterThan(290_000);
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'weighment_timeout' });
  });

  it('vehicle left while weighing', async () => {
    const h = createHarness();
    await toWeighment(h);
    h.sensors.empty();
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'vehicle_left' });
    expect(h.barrier.opens).toEqual(['LEFT']);
  });

  it('a flicker while weighing is absorbed', async () => {
    const h = createHarness();
    await toWeighment(h);
    h.sensors.empty();
    await h.clock.advance(1000);
    h.truckOn();
    await h.clock.advance(5000);
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_WEIGHMENT');
  });

  it('empty platform at the moment of the pass: nothing is opened', async () => {
    const h = createHarness();
    await toWeighment(h);
    h.sensors.empty();
    await h.clock.advance(300);
    await pass(h);
    await h.idle();
    expect(h.barrier.opens).toEqual(['LEFT']);
  });

  it('unknown sensors at step 5 still open the exit', async () => {
    const h = createHarness();
    await toWeighment(h);
    h.sensors.unreadable();
    await pass(h);
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual(['LEFT', 'RIGHT']);
  });

  it('exit barrier fault', async () => {
    const h = createHarness();
    await toWeighment(h);
    h.barrier.result = 'fault';
    await pass(h);
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'exit_barrier_fault' });
  });

  it('clear timeout logs an error and still releases as completed', async () => {
    const h = createHarness();
    await toWeighment(h);
    await pass(h);
    await h.idle();
    expect(h.logger.entries.find((e) => e.event === 'clear_timeout')?.level).toBe('error');
    expect(h.logger.events()).toContain('cycle_completed');
  });

  it('a port that throws against its contract becomes internal_error and frees the lock', async () => {
    const h = createHarness();
    h.barrier.open = () => Promise.reject(new Error('boom'));
    await accepted(h);
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'internal_error' });
    expect(h.logger.events()).toContain('workflow_error');
  });

  it('failActiveCycle ends the cycle with internal_error', async () => {
    const h = createHarness();
    await accepted(h);
    h.coordinator.failActiveCycle();
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'internal_error' });
  });
});

describe('kiosk callback matching', () => {
  it('matches on the normalised number', async () => {
    const h = createHarness();
    await toWeighment(h, 'MH 12-ab 1234');
    expect(await pass(h, 'mh12ab1234')).toBe('matched');
  });

  it('a second callback for the same cycle is unmatched', async () => {
    const h = createHarness();
    await toWeighment(h);
    expect(await pass(h)).toBe('matched');
    expect(await pass(h)).toBe('unmatched');
  });

  it('another number is unmatched and changes nothing', async () => {
    const h = createHarness();
    await toWeighment(h);
    expect(await pass(h, 'OTHER1')).toBe('unmatched');
    expect(h.coordinator.activeInfo()?.state).toBe('AWAITING_WEIGHMENT');
  });

  it('no active cycle: unmatched', async () => {
    const h = createHarness();
    expect(await pass(h)).toBe('unmatched');
  });

  it('is refused while shutting down', async () => {
    const h = createHarness();
    await h.coordinator.shutdown();
    expect(await pass(h)).toBe('shutting_down');
  });
});

describe('late pass', () => {
  async function abortedByTimeout(h: Harness) {
    await toWeighment(h);
    await h.idle();
    expect(h.coordinator.guardsInfo().lateWindow?.number).toBe('MH12AB1234');
  }

  it('releases a trapped truck with an exit-only cycle', async () => {
    const h = createHarness();
    await abortedByTimeout(h);
    h.barrier.opens.length = 0;
    expect(await pass(h)).toBe('late_pass');
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual(['RIGHT']);
    expect(h.logger.events()).toContain('late_pass_accepted');
    h.sensors.empty();
    await h.idle();
    expect(h.coordinator.guardsInfo().lateWindow).toBeNull();
  });

  it('is refused when the platform is empty', async () => {
    const h = createHarness();
    await abortedByTimeout(h);
    h.sensors.empty();
    h.barrier.opens.length = 0;
    expect(await pass(h)).toBe('unmatched');
    expect(h.barrier.opens).toEqual([]);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('is refused after the window', async () => {
    const h = createHarness();
    await abortedByTimeout(h);
    await h.clock.advance(901_000);
    expect(await pass(h)).toBe('unmatched');
  });

  it('is refused for another number and for a failure outcome', async () => {
    const h = createHarness();
    await abortedByTimeout(h);
    expect(await pass(h, 'OTHER1')).toBe('unmatched');
    expect(await h.coordinator.reportWeighment({ kind: 'failed', key: null })).toBe('unmatched');
  });

  it('works while admissions are held', async () => {
    const h = createHarness();
    await abortedByTimeout(h);
    h.coordinator.setHeld(true);
    expect(await pass(h)).toBe('late_pass');
  });

  it('is not offered after weighment_failed with operator reset', async () => {
    const h = createHarness();
    const id = await toWeighment(h);
    await h.clock.settle(h.coordinator.resetCycle(id));
    expect(h.coordinator.guardsInfo().lateWindow).toBeNull();
  });

  it('is offered after weighment_failed and kiosk_unreachable', async () => {
    const h = createHarness();
    await toWeighment(h);
    await h.coordinator.reportWeighment({ kind: 'failed', key: null });
    await h.idle();
    expect(h.coordinator.guardsInfo().lateWindow).not.toBeNull();
  });

  it('is not offered after position_timeout', async () => {
    const h = createHarness();
    await accepted(h);
    await h.idle();
    expect(h.coordinator.guardsInfo().lateWindow).toBeNull();
  });
});

describe('shutdown', () => {
  it('aborts the active cycle with reason shutdown and skips the LED clear', async () => {
    const h = createHarness();
    await toWeighment(h);
    await h.clock.settle(h.coordinator.shutdown());
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'shutdown' });
    expect(h.led.cleared).toEqual([]);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('refuses new vehicles', async () => {
    const h = createHarness();
    await h.coordinator.shutdown();
    expect(await h.submit('MH12AB1234', 'LEFT')).toEqual({ status: 'shutting_down' });
  });
});
