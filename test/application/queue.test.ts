import { describe, expect, it } from 'vitest';
import type { QueueConfig } from '../../src/application/cycle-config.js';
import { createHarness, testQueueConfig, type Harness } from '../fakes/harness.js';

type SideName = 'LEFT' | 'RIGHT';

const queued = (over: Partial<QueueConfig> = {}): Harness =>
  createHarness({ queue: { ...testQueueConfig, ...over } });

async function accepted(h: Harness, plate: string, side: SideName = 'LEFT'): Promise<string> {
  const result = await h.submit(plate, side);
  if (result.status !== 'accepted') throw new Error(`expected 202, got ${JSON.stringify(result)}`);
  return result.cycleId;
}

const reason = async (h: Harness, plate: string, side: SideName = 'LEFT') => {
  const result = await h.submit(plate, side);
  return result.status === 'rejected'
    ? { reason: result.reason, position: result.position }
    : { reason: result.status, position: undefined };
};

/** Runs a truck from the 202 to the pass. It is left standing on the exit end. */
async function toPass(h: Harness, plate: string, side: SideName = 'LEFT'): Promise<void> {
  await accepted(h, plate, side);
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle(plate).key });
  await h.clock.until(() => h.coordinator.activeInfo() === null);
}

/** Both ends and the middle are free, as after a truck has driven off. */
const bridgeEmpty = (h: Harness): void => {
  h.sensors.empty();
};

describe('ordered waiting', () => {
  it('lets the first plate in when the bridge is free', async () => {
    const h = queued();
    await accepted(h, 'A1');
    expect(h.coordinator.queueInfo()?.waiting).toEqual([]);
  });

  it('answers the same 202 to a plate that already has a cycle', async () => {
    const h = queued();
    const id = await accepted(h, 'A1');
    const again = await h.submit('A1', 'LEFT');
    expect(again).toEqual({ status: 'accepted', cycleId: id });
  });

  it('keeps first-come order and refuses everyone but the head', async () => {
    const h = queued();
    await accepted(h, 'A1');
    expect(await reason(h, 'B2')).toEqual({ reason: 'bridge_busy', position: 1 });
    expect(await reason(h, 'C3')).toEqual({ reason: 'waiting_turn', position: 2 });
    expect(await reason(h, 'B2')).toEqual({ reason: 'bridge_busy', position: 1 });
  });

  it('a later plate cannot jump the head even when the bridge is free', async () => {
    const h = queued();
    await toPass(h, 'A1');
    expect((await reason(h, 'B2')).reason).toBe('bridge_busy');
    expect(await reason(h, 'C3')).toEqual({ reason: 'waiting_turn', position: 2 });
    bridgeEmpty(h);
    for (let i = 0; i < 6; i += 1) {
      await h.clock.advance(2000);
      await reason(h, 'B2');
      expect((await reason(h, 'C3')).reason).toBe('waiting_turn');
    }
    await h.clock.advance(4000);
    expect((await reason(h, 'C3')).reason).toBe('waiting_turn');
    expect((await h.submit('B2', 'LEFT')).status).toBe('accepted');
  });

  it('drops a plate that stopped retrying, so the next one moves up', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2');
    await reason(h, 'C3');
    await h.clock.advance(5000);
    await reason(h, 'C3');
    await h.clock.advance(7000);
    expect(await reason(h, 'C3')).toEqual({ reason: 'bridge_busy', position: 1 });
    expect(h.coordinator.queueInfo()?.waiting.map((w) => w.plate)).toEqual(['C3']);
  });

  it('refuses beyond queue.max with a 503 reason', async () => {
    const h = queued({ max: 2 });
    await accepted(h, 'A1');
    await reason(h, 'B2');
    await reason(h, 'C3');
    expect((await reason(h, 'D4')).reason).toBe('queue_full');
    const res = await h.publicApp().inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: { authorization: 'Bearer test-token' },
      payload: { vehicleNumber: 'D4', side: 'LEFT' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'not_available', reason: 'queue_full' });
  });

  it('the 409 body carries the reason and the position', async () => {
    const h = queued();
    await accepted(h, 'A1');
    const res = await h.publicApp().inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: { authorization: 'Bearer test-token' },
      payload: { vehicleNumber: 'B2', side: 'LEFT' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'not_available', reason: 'bridge_busy', position: 1 });
  });

  it('keeps a plate on the side it was first seen on', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2', 'LEFT');
    await reason(h, 'B2', 'RIGHT');
    expect(h.coordinator.queueInfo()?.waiting[0]?.side).toBe('LEFT');
    expect(h.logger.events()).toContain('side_conflict');
  });

  it('keeps the placeholder plate apart per side', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, '0', 'LEFT');
    await reason(h, '0', 'RIGHT');
    expect(h.coordinator.queueInfo()?.waiting).toHaveLength(2);
  });
});

describe('the handover gate', () => {
  it('holds the same side until the truck has left and handoverS has passed', async () => {
    const h = queued();
    await toPass(h, 'A1');
    h.sensors.set('high', 'low', 'high');
    expect((await reason(h, 'B2')).reason).toBe('bridge_busy');
    bridgeEmpty(h);
    await h.clock.advance(5000);
    expect((await reason(h, 'B2')).reason).toBe('handover');
    await h.clock.advance(11_000);
    expect((await h.submit('B2', 'LEFT')).status).toBe('accepted');
  });

  it('the bridge is bidirectional: the opposite side waits for its entry end and the gap', async () => {
    const h = queued({ sideChangeGapS: 40, handoverMaxS: 200 });
    await toPass(h, 'A1', 'LEFT');
    bridgeEmpty(h);
    await h.clock.advance(20_000);
    expect((await reason(h, 'B2', 'RIGHT')).reason).toBe('side_change');
    await h.clock.advance(25_000);
    expect((await h.submit('B2', 'RIGHT')).status).toBe('accepted');
  });

  it('the opposite side keeps waiting while its entry end was never seen low', async () => {
    const h = queued();
    await toPass(h, 'A1', 'LEFT');
    h.sensors.set('low', 'low', 'high');
    await h.clock.advance(60_000);
    expect((await reason(h, 'B2', 'RIGHT')).reason).toBe('side_change');
  });

  it('does not start while the exit end is high', async () => {
    const h = queued();
    h.sensors.set('low', 'low', 'high');
    expect((await reason(h, 'A1', 'LEFT')).reason).toBe('exit_end_high');
    expect(h.coordinator.queueInfo()?.blocked).toEqual({ reason: 'exit_end_high' });
  });

  it('ignores the head’s own entry end while it is high', async () => {
    const h = queued();
    h.sensors.set('low', 'high', 'low');
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
  });

  it('does not start while the middle is high', async () => {
    const h = queued();
    h.sensors.set('high', 'low', 'low');
    expect((await reason(h, 'A1')).reason).toBe('middle_high');
  });

  it('does not start on an unknown sensor, and says the sensors are unreadable when all are', async () => {
    const h = queued();
    h.sensors.set('low', 'unknown', 'low');
    expect((await reason(h, 'A1')).reason).toBe('sensors_unknown');
    h.sensors.unreadable();
    expect((await reason(h, 'A1')).reason).toBe('sensors_unreadable');
    expect(h.coordinator.queueInfo()?.waiting).toHaveLength(1);
  });

  it('an aborted cycle needs only the middle to stay low', async () => {
    const h = queued();
    const id = await accepted(h, 'A1');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.clock.settle(h.coordinator.resetCycle(id));
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    expect((await reason(h, 'B2')).reason).toBe('bridge_busy');
    bridgeEmpty(h);
    await h.clock.advance(4000);
    expect((await h.submit('B2', 'LEFT')).status).toBe('accepted');
  });

  it('is active, for the idle checks, while the bridge is being left', async () => {
    const h = queued();
    await toPass(h, 'A1');
    expect(h.coordinator.hasActiveCycle()).toBe(true);
    expect(h.coordinator.hasRunningCycle()).toBe(false);
    bridgeEmpty(h);
    await h.clock.until(() => !h.coordinator.hasActiveCycle());
  });

  it('logs the handover time once', async () => {
    const h = queued();
    await toPass(h, 'A1');
    h.sensors.set('high', 'low', 'high');
    await h.clock.advance(6000);
    bridgeEmpty(h);
    await h.clock.until(() => !h.coordinator.hasActiveCycle());
    const done = h.logger.entries.filter((e) => e.event === 'handover_done');
    expect(done).toHaveLength(1);
    expect(done[0]?.fields).toMatchObject({ kind: 'passed', side: 'LEFT' });
    expect(done[0]?.fields.handoverMs).toBeGreaterThan(5000);
  });
});

describe('operator Skip and Call next', () => {
  it('Skip drops the entry and refuses the plate for skipBlockS', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2');
    expect(await h.coordinator.skipPlate('B2', 'LEFT')).toEqual({ ok: true });
    expect(h.coordinator.queueInfo()?.waiting).toEqual([]);
    expect((await reason(h, 'B2')).reason).toBe('skipped');
    await h.clock.advance(61_000);
    expect((await reason(h, 'B2')).reason).not.toBe('skipped');
  });

  it('Skip of a plate that is not in the list is stale', async () => {
    const h = queued();
    expect(await h.coordinator.skipPlate('ZZ9', 'LEFT')).toEqual({
      ok: false,
      error: 'stale_entry',
    });
  });

  it('Skip of the plate being served resets its cycle', async () => {
    const h = queued();
    await accepted(h, 'A1');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    expect(await h.clock.settle(h.coordinator.skipPlate('A1', 'LEFT'))).toEqual({ ok: true });
    expect(h.coordinator.activeInfo()).toBeNull();
    expect((await reason(h, 'A1')).reason).toBe('skipped');
  });

  it('Call next admits the first in line now, past the handover wait', async () => {
    const h = queued();
    await toPass(h, 'A1');
    bridgeEmpty(h);
    await h.clock.advance(4000);
    expect((await reason(h, 'B2')).reason).toBe('handover');
    expect(await h.clock.settle(h.coordinator.callNext(false))).toEqual({ ok: true });
    expect(h.coordinator.activeInfo()?.number).toBe('B2');
    expect((await h.submit('B2', 'LEFT')).status).toBe('accepted');
  });

  it('Call next with nobody waiting says so', async () => {
    const h = queued();
    expect(await h.coordinator.callNext(false)).toEqual({ ok: false, error: 'no_waiting' });
  });

  it('Call next needs force while the middle is high', async () => {
    const h = queued();
    await toPass(h, 'A1');
    h.sensors.set('high', 'low', 'high');
    await reason(h, 'B2');
    expect(await h.clock.settle(h.coordinator.callNext(false))).toEqual({
      ok: false,
      error: 'middle_high',
    });
    expect(await h.clock.settle(h.coordinator.callNext(true))).toEqual({ ok: true });
    expect(
      h.logger.entries.filter((e) => e.event === 'cycle_started').at(-1)?.fields,
    ).toMatchObject({
      calledByOperator: true,
      middleWasHigh: true,
    });
  });

  it('refuses Call next while a cycle is running', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2');
    expect(await h.coordinator.callNext(false)).toEqual({
      ok: false,
      error: 'not_allowed_in_state',
    });
  });
});

describe('the operator view', () => {
  it('reports who waits, and why the head is held', async () => {
    const h = queued();
    await toPass(h, 'A1');
    await reason(h, 'B2');
    await reason(h, 'C3', 'RIGHT');
    await h.clock.advance(2000);
    const info = h.coordinator.queueInfo();
    expect(info?.waiting.map((w) => [w.plate, w.side, w.position])).toEqual([
      ['B2', 'LEFT', 1],
      ['C3', 'RIGHT', 2],
    ]);
    expect(info?.blocked).toEqual({ reason: 'bridge_busy' });
  });

  it('flags a bridge that does not clear', async () => {
    const h = queued();
    await toPass(h, 'A1');
    h.sensors.set('high', 'low', 'high');
    await h.clock.advance(121_000);
    expect(h.coordinator.queueInfo()?.alerts).toContain('bridge_not_clearing');
    expect(h.logger.events()).toContain('bridge_not_clearing');
  });

  it('flags a weight to check when the exit end rises during the weighing', async () => {
    const h = queued();
    await accepted(h, 'A1');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    expect(h.coordinator.queueInfo()?.alerts).toContain('check_weight');
    expect(h.logger.events()).toContain('check_weight');
  });

  it('says the line is stalled when nothing moves for stallS', async () => {
    const h = queued();
    h.sensors.set('low', 'low', 'high');
    await reason(h, 'A1');
    for (let i = 0; i < 62; i += 1) {
      await h.clock.advance(5000);
      await reason(h, 'A1');
    }
    expect(h.coordinator.queueInfo()?.stalled).toEqual({ cause: 'exit_end_high' });
  });

  it('shows up in the admin status', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2');
    const status = await h.clock.settle(h.status.snapshot());
    expect(status.queue?.waiting).toHaveLength(1);
  });

  it('is absent from the status with the flag off', async () => {
    const h = createHarness();
    const status = await h.clock.settle(h.status.snapshot());
    expect(status.queue).toBeNull();
  });

  it('has admin routes for Skip and Call next', async () => {
    const h = queued();
    await accepted(h, 'A1');
    await reason(h, 'B2');
    const app = h.adminApp();
    const headers = { 'x-operator': 'tester' };
    const skip = await app.inject({
      method: 'POST',
      url: '/admin/queue/skip',
      headers,
      payload: { plate: 'B2', side: 'LEFT' },
    });
    expect(skip.statusCode).toBe(200);
    const stale = await app.inject({
      method: 'POST',
      url: '/admin/queue/skip',
      headers,
      payload: { plate: 'B2', side: 'LEFT' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: 'stale_entry' });
    const none = await app.inject({
      method: 'POST',
      url: '/admin/queue/call-next',
      headers,
      payload: {},
    });
    expect(none.json()).toEqual({ error: 'not_allowed_in_state' });
  });
});

describe('with the flag off', () => {
  it('gives the old 409 body', async () => {
    const h = createHarness();
    await h.submit('A1', 'LEFT');
    const res = await h.publicApp().inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: { authorization: 'Bearer test-token' },
      payload: { vehicleNumber: 'B2', side: 'LEFT' },
    });
    expect(res.json()).toEqual({ error: 'not_available' });
    expect(h.coordinator.queueInfo()).toBeNull();
    expect(await h.coordinator.callNext(false)).toEqual({ ok: false, error: 'no_waiting' });
  });
});

describe('races', () => {
  it('two plates posting at the same moment: one 202, the other waits', async () => {
    const h = queued();
    const [a, b] = await h.clock.settle(
      Promise.all([
        h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT'),
        h.coordinator.submitVehicle(h.vehicle('B2'), 'RIGHT'),
      ]),
    );
    expect([a.status, b.status].sort()).toEqual(['accepted', 'rejected']);
    expect(h.logger.entries.filter((e) => e.event === 'cycle_started')).toHaveLength(1);
  });

  it('the same plate posting twice at once gets one cycle', async () => {
    const h = queued();
    const [a, b] = await h.clock.settle(
      Promise.all([
        h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT'),
        h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT'),
      ]),
    );
    expect(h.logger.entries.filter((e) => e.event === 'cycle_started')).toHaveLength(1);
    expect([a.status, b.status]).toContain('accepted');
  });
});
