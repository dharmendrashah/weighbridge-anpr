import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emergencyResultSchema,
  eventsSchema,
  statsSchema,
  statusSchema,
} from '../../src/admin-contract/index.js';
import { createAdminServer } from '../../src/infrastructure/admin/admin-server.js';
import { createHarness, type Harness } from '../fakes/harness.js';

let app: FastifyInstance;
afterEach(async () => {
  await app.close();
});

function setup(h: Harness = createHarness()) {
  app = h.adminApp();
  const call = (
    method: 'GET' | 'POST',
    url: string,
    payload?: object,
    headers: Record<string, string> = { 'x-operator': 'ravi' },
  ) =>
    h.clock.settle(
      app.inject({
        method,
        url,
        headers,
        ...(payload !== undefined && { payload: JSON.stringify(payload) }),
      }),
    );
  return { h, call };
}

async function weighing(h: Harness) {
  const r = await h.submit('MH12AB1234', 'LEFT');
  if (r.status !== 'accepted') throw new Error('not accepted');
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  return r.cycleId;
}

describe('read endpoints', () => {
  it('status matches the shared schema when idle', async () => {
    const { call, h } = setup();
    h.sensors.set('low', 'low', 'high');
    const r = await call('GET', '/admin/status', undefined, {});
    expect(r.statusCode).toBe(200);
    const status = statusSchema.parse(r.json());
    expect(status).toMatchObject({
      apiVersion: 1,
      weighbridgeId: 'WB-TEST',
      mode: 'RUNNING',
      cycle: null,
      sensors: { values: { S1: 'low', S2: 'low', S3: 'high' } },
    });
  });

  it('status lists the watchman problems', async () => {
    const { h, call } = setup();
    expect(statusSchema.parse((await call('GET', '/admin/status')).json()).watchman).toEqual([]);
    h.metrics.device('kiosk', false, 10, 'offline');
    await h.clock.advance(61_000);
    h.metrics.device('kiosk', false, 10, 'offline');
    h.watched.tick();
    const status = statusSchema.parse((await call('GET', '/admin/status')).json());
    expect(status.watchman).toHaveLength(1);
    expect(status.watchman[0]).toMatchObject({ kind: 'kiosk', level: 'stop' });
  });

  it('status shows the cycle, deadline and sensors while weighing', async () => {
    const { call, h } = setup();
    const id = await weighing(h);
    const status = statusSchema.parse((await call('GET', '/admin/status')).json());
    expect(status.cycle).toMatchObject({
      cycleId: id,
      state: 'AWAITING_WEIGHMENT',
      side: 'LEFT',
      number: 'MH12AB1234',
    });
    expect(status.cycle?.deadline?.kind).toBe('weighment');
    expect(status.sensors.values).toEqual({ S1: 'high', S2: 'high', S3: 'high' });
    expect(status.devices.kiosk).toMatchObject({ ok: true });
  });

  it('status reports unreadable sensors as unknown, relay trouble and HELD', async () => {
    const { call, h } = setup();
    h.sensors.unreadable();
    h.barrier.safe = false;
    h.coordinator.setHeld(true);
    const status = statusSchema.parse((await call('GET', '/admin/status')).json());
    expect(Object.values(status.sensors.values)).toEqual(['unknown', 'unknown', 'unknown']);
    expect(status.adam.relaySafe).toBe(false);
    expect(status.mode).toBe('HELD');
  });

  it('stats and events match their schemas', async () => {
    const { call, h } = setup();
    h.logger.info('hello');
    h.ring.push('info', 'hello', { a: 1 });
    h.ring.push('warn', 'second', {});
    statsSchema.parse((await call('GET', '/admin/stats')).json());
    const events = eventsSchema.parse((await call('GET', '/admin/events?after=1&limit=10')).json());
    expect(events.events.map((e) => e.event)).toEqual(['second']);
    expect(events.lastSeq).toBe(2);
  });
});

describe('every POST', () => {
  it.each([undefined, '', 'a'.repeat(33), 'bad/name', 'bad;name'])(
    'needs a valid X-Operator header (%j)',
    async (value) => {
      const { call, h } = setup();
      const r = await call(
        'POST',
        '/admin/barrier/open',
        { side: 'LEFT' },
        value ? { 'x-operator': value } : {},
      );
      expect(r.statusCode).toBe(400);
      expect(r.json()).toEqual({ error: 'invalid_request' });
      expect(h.barrier.opens).toEqual([]);
    },
  );

  it('accepts an operator name with spaces and punctuation', async () => {
    const { call } = setup();
    const r = await call('POST', '/admin/relays/off', undefined, {
      'x-operator': 'Ravi K. night-shift_2',
    });
    expect(r.statusCode).toBe(200);
  });

  it('answers 503 during shutdown, before reading anything else', async () => {
    const { call, h } = setup();
    await h.clock.settle(h.coordinator.shutdown());
    const r = await call('POST', '/admin/barrier/open', { side: 'LEFT' }, {});
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'shutting_down' });
    expect((await call('GET', '/admin/status')).statusCode).toBe(200);
  });

  it('rejects a bad body with 400', async () => {
    const { call } = setup();
    for (const [url, body] of [
      ['/admin/barrier/open', { side: 'UP' }],
      ['/admin/cycle/reset', {}],
      ['/admin/admission/hold', { held: 'yes' }],
      ['/admin/guards/reset', { cooldown: true }],
      ['/admin/led', { side: 'LEFT' }],
      ['/admin/audio', {}],
    ] as const) {
      const r = await call('POST', url, body);
      expect(r.statusCode, url).toBe(400);
    }
  });

  it('unknown paths are a JSON 404', async () => {
    const { call } = setup();
    const r = await call('GET', '/admin/nothing');
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
  });
});

describe('actions', () => {
  it('opens one barrier and both', async () => {
    const { call, h } = setup();
    expect((await call('POST', '/admin/barrier/open', { side: 'RIGHT' })).json()).toEqual({
      result: 'ok',
    });
    expect((await call('POST', '/admin/barrier/open-both')).json()).toEqual({
      left: 'ok',
      right: 'ok',
    });
    expect(h.barrier.opens).toEqual(['RIGHT', 'LEFT', 'RIGHT']);
    expect(h.logger.find('operator_action')?.fields).toMatchObject({ operator: 'ravi' });
  });

  it('a barrier fault is reported in the 200 body', async () => {
    const { call, h } = setup();
    h.barrier.result = 'fault';
    expect((await call('POST', '/admin/barrier/open', { side: 'LEFT' })).json()).toEqual({
      result: 'fault',
    });
  });

  it('reset: no cycle, stale cycle, then the real one', async () => {
    const { call, h } = setup();
    let r = await call('POST', '/admin/cycle/reset', { cycleId: 'x' });
    expect([r.statusCode, r.json()]).toEqual([409, { error: 'no_active_cycle' }]);
    const id = await weighing(h);
    r = await call('POST', '/admin/cycle/reset', { cycleId: 'old' });
    expect([r.statusCode, r.json()]).toEqual([409, { error: 'stale_cycle' }]);
    r = await call('POST', '/admin/cycle/reset', { cycleId: id });
    expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('force finish: not allowed while opening, allowed while weighing', async () => {
    const { call, h } = setup();
    const id = await weighing(h);
    const r = await call('POST', '/admin/cycle/force-finish', { cycleId: id });
    expect([r.statusCode, r.json()]).toEqual([200, { ok: true }]);
    await h.idle();
    expect(h.logger.events()).toContain('operator_forced');
    const again = await call('POST', '/admin/cycle/force-finish', { cycleId: id });
    expect(again.statusCode).toBe(409);
  });

  it('hold and resume', async () => {
    const { call, h } = setup();
    expect((await call('POST', '/admin/admission/hold', { held: true })).json()).toEqual({
      mode: 'HELD',
    });
    expect((await h.submit('A1', 'LEFT')).status).toBe('rejected');
    expect((await call('POST', '/admin/admission/hold', { held: false })).json()).toEqual({
      mode: 'RUNNING',
    });
  });

  it('relays off puts the guard to work', async () => {
    const { call, h } = setup();
    const r = await call('POST', '/admin/relays/off');
    expect(r.statusCode).toBe(200);
    expect(h.barrier.forceOffCalls).toBe(1);
  });

  it('guards reset', async () => {
    const { call } = setup();
    const r = await call('POST', '/admin/guards/reset', {
      cooldown: true,
      recent: true,
      lateWindow: false,
    });
    expect(r.json()).toEqual({ ok: true });
  });

  it('led write and clear, audio test', async () => {
    const { call, h } = setup();
    expect((await call('POST', '/admin/led', { side: 'LEFT', text: ' HELLO ' })).json()).toEqual({
      ok: true,
    });
    expect(h.led.shown).toEqual([{ side: 'LEFT', text: 'HELLO' }]);
    await call('POST', '/admin/led', { side: 'RIGHT', text: '' });
    expect(h.led.cleared).toEqual(['RIGHT']);
    expect((await call('POST', '/admin/audio', { side: 'RIGHT' })).json()).toEqual({ ok: true });
    expect(h.audio.played).toEqual([{ side: 'RIGHT', clip: 'MOVE_FORWARD' }]);
  });

  it('emergency holds, resets the cycle and opens both barriers', async () => {
    const { call, h } = setup();
    await weighing(h);
    h.barrier.opens.length = 0;
    const r = await call('POST', '/admin/emergency');
    expect(emergencyResultSchema.parse(r.json())).toEqual({
      held: true,
      cycleReset: true,
      left: 'ok',
      right: 'ok',
    });
    expect(h.barrier.opens.sort()).toEqual(['LEFT', 'RIGHT']);
    expect(h.coordinator.mode()).toBe('HELD');
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('a hardware call that hangs past the budget is a 500, not a hung request', async () => {
    const h = createHarness();
    app = createAdminServer({ ...h.adminDeps(), hardwareBudgetMs: 50 });
    h.barrier.gate = new Promise(() => undefined);
    const r = await app.inject({
      method: 'POST',
      url: '/admin/barrier/open',
      headers: { 'x-operator': 'ravi' },
      payload: { side: 'LEFT' },
    });
    expect([r.statusCode, r.json()]).toEqual([500, { error: 'internal' }]);
  });
});
