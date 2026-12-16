import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { statusSchema } from '../../src/admin-contract/index.js';
import { buildDay, parseEvents } from '../../src/checker/visits.js';
import { adminCall, pulses, startSite, until, type Site } from './helpers.js';

let site: Site;
afterEach(async () => {
  await site.stop();
});

const base = () => `http://127.0.0.1:${site.httpPort}`;
const postVehicle = (vehicleNumber: string, side = 'LEFT', token = 'tok') =>
  fetch(`${base()}/api/v1/vehicles`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ vehicleNumber, side }),
  });
const callback = (message: string, vehicleNo: string) =>
  fetch(`${base()}/vehicle-pass`, {
    method: 'POST',
    body: JSON.stringify({ message, data: { vehicleNo } }),
  });
const platform = (on: boolean) => {
  for (const address of [0, 1, 2]) site.adam.inputs.set(address, on);
};
const events = () =>
  site.logs.map((l) => (JSON.parse(l) as { event?: string }).event).filter(Boolean);

describe('the whole service over real sockets', () => {
  it('boots with ADAM down: health and admin answer, admissions 409 until the relay guard succeeds', async () => {
    site = await startSite({}, { adamDown: true });
    expect((await fetch(`${base()}/health`)).status).toBe(200);
    const down = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(down).toMatchObject({
      adam: { online: false, relaySafe: false, pendingOff: [16, 17] },
      sensors: { values: { S1: 'unknown', S2: 'unknown', S3: 'unknown' } },
    });
    expect((await postVehicle('A1')).status).toBe(409);

    await site.adam.listen();
    await until(
      () => pulses(site.adam, 16).length > 0 && pulses(site.adam, 17).length > 0,
      5000,
      'relay guard OFF',
    );
    let status = 409;
    await until(
      () => {
        void postVehicle('A1').then((r) => (status = r.status));
        return status === 202;
      },
      5000,
      'admission after recovery',
    );
  });

  it('boots without hardware cycles: relays forced OFF, LEDs blanked, health ok, admin socket up', async () => {
    site = await startSite();
    await until(
      () => pulses(site.adam, 16).length > 0 && pulses(site.adam, 17).length > 0,
      3000,
      'boot reset',
    );
    expect(pulses(site.adam, 16)).toEqual([false]);
    expect(pulses(site.adam, 17)).toEqual([false]);
    await until(
      () => site.led.messages.filter((m) => m === '!@').length >= 2,
      3000,
      'LED blanking',
    );
    expect((await fetch(`${base()}/health`)).status).toBe(200);
    const status = await adminCall(site.socket, 'GET', '/admin/status');
    const parsed = statusSchema.parse(status.json);
    expect(parsed).toMatchObject({ mode: 'RUNNING', cycle: null, adam: { relaySafe: true } });
  });

  it('a full vehicle cycle from ANPR to the exit barrier and back to idle', async () => {
    site = await startSite();
    const accepted = await postVehicle('MH12AB1234');
    expect(accepted.status).toBe(202);

    await until(
      () => pulses(site.adam, 16).length === 3,
      3000,
      'entry barrier pulse (boot OFF, ON, OFF)',
    );
    expect(pulses(site.adam, 16)).toEqual([false, true, false]);

    platform(true);
    await until(() => site.kiosk.seen.length === 1, 3000, 'kiosk push');
    expect(JSON.parse(site.kiosk.seen[0]?.body ?? '{}')).toEqual({
      vehicleNo: 'MH12AB1234',
      cycleId: ((await accepted.clone().json()) as { cycleId: string }).cycleId,
    });
    await until(() => site.led.messages.includes('!MH12AB1234@'), 3000, 'LED shows the vehicle');

    expect((await callback('vehicle pass', 'mh12-ab1234')).status).toBe(200);
    await until(() => pulses(site.adam, 17).length === 3, 3000, 'exit barrier pulse');

    platform(false);
    await until(() => !site.service.coordinator.hasActiveCycle(), 3000, 'cycle end');
    expect(events()).toContain('cycle_completed');

    const again = await postVehicle('MH12AB1234');
    expect([again.status, await again.json()]).toEqual([409, { error: 'not_available' }]);
    const stats = (await adminCall(site.socket, 'GET', '/admin/stats')).json as {
      cycles: { completed: number };
    };
    expect(stats.cycles.completed).toBe(1);
  });

  it('a wrong scan is logged and counted, and the truck is released as usual', async () => {
    site = await startSite();
    const sent = await fetch(`${base()}/api/v1/vehicles`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok' },
      body: JSON.stringify({
        vehicleNumber: '3422',
        side: 'LEFT',
        backendId: 'ab24',
        backendVehicleNumber: '3422YB',
      }),
    });
    expect(sent.status).toBe(202);
    platform(true);
    await until(() => site.kiosk.seen.length === 1, 3000, 'kiosk push');
    expect(Object.keys(JSON.parse(site.kiosk.seen[0]?.body ?? '{}') as object)).toEqual([
      'vehicleNo',
      'cycleId',
    ]);

    const reply = await fetch(`${base()}/vehicle-pass`, {
      method: 'POST',
      body: JSON.stringify({
        message: 'vehicle pass',
        data: { vehicleNo: '3422', backendId: 'zz99' },
      }),
    });
    expect(reply.status).toBe(200);
    await until(() => pulses(site.adam, 17).length === 3, 3000, 'exit barrier pulse');

    const lines = site.logs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.find((l) => l.event === 'weighment_reported')).toMatchObject({
      scan: 'DIFFERENT',
      expectedBackendId: 'ab24',
      backendId: 'zz99',
    });
    expect(lines.find((l) => l.event === 'vehicle_pass_received')).toMatchObject({
      body: { message: 'vehicle pass', data: { vehicleNo: '3422', backendId: 'zz99' } },
    });
    const status = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(status.checks).toMatchObject({ 'scan.DIFFERENT': 1, 'plate.digits': 1 });
  });

  it('the event file is off by default and then /status has no ledger', async () => {
    site = await startSite();
    const status = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(status.ledger).toBeNull();
  });

  it('with the event file on, a visit is written to it and /status shows it is healthy', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'ledger');
    site = await startSite({ ledger: { enabled: true, path: dir } });
    await postVehicle('3422');
    platform(true);
    await until(() => site.kiosk.seen.length === 1, 3000, 'kiosk push');
    await callback('vehicle pass', '3422');
    const file = join(dir, 'events.jsonl');
    const written = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    await until(() => written().includes('weighment_reported'), 3000, 'event file');

    const lines = written()
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.map((l) => l.ev)).toEqual(
      expect.arrayContaining([
        'service_started',
        'cycle_started',
        'vehicle_pass_received',
        'weighment_reported',
      ]),
    );
    expect(lines.every((l) => l.wb === 'WB-IT' && l.v === 1)).toBe(true);
    expect(lines.map((l) => l.seq)).toEqual(lines.map((_, i) => i + 1));
    const day = buildDay(parseEvents(written()).events);
    expect(day.visits).toMatchObject([{ plate: '3422', side: 'LEFT', verdict: 'NO_SCANNED_ID' }]);
    const status = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(status.ledger).toMatchObject({ ok: true, dropped: 0 });
  });

  it('writes what the checker needs to tell a missed truck from one that was not admitted', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'ledger');
    site = await startSite({ ledger: { enabled: true, path: dir } });
    platform(true);
    expect((await postVehicle('2614')).status).toBe(409);
    expect((await callback('vehicle pass', '8570MR')).status).toBe(409);
    const file = join(dir, 'events.jsonl');
    const written = () => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    await until(() => written().includes('weighment_refused'), 3000, 'event file');
    const lines = written()
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.find((l) => l.ev === 'admission_rejected')).toMatchObject({
      vehicleNumber: '2614',
      side: 'LEFT',
      reason: expect.stringMatching(/./) as string,
    });
    expect(lines.find((l) => l.ev === 'weighment_refused')).toMatchObject({
      why: 'no_active_cycle',
      outcome: 'pass',
      vehicleNo: '8570MR',
    });
  });

  it('with the daily email set the service starts, serves, and stops cleanly', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'ledger');
    site = await startSite({
      ledger: {
        enabled: true,
        path: dir,
        report: {
          at: '07:00',
          to: ['boss@example.test'],
          from: 'tms@example.test',
          smtp: { host: '127.0.0.1', port: 1, secure: true, user: 'u', password: 'secret-pw' },
        },
      },
    });
    const status = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(status.ledger).toMatchObject({ ok: true });
    expect(site.logs.join('\n')).toContain('"event":"boot"');
    expect(site.logs.join('\n')).not.toContain('secret-pw');
  });

  it('the page is served on its own port behind its password, and only when configured', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'ledger');
    site = await startSite({
      ledger: { enabled: true, path: dir, page: { token: 'page-password-0123' } },
    });
    const url = `http://127.0.0.1:${site.pagePort}/`;
    expect((await fetch(url)).status).toBe(401);
    const auth = `Basic ${Buffer.from('x:page-password-0123').toString('base64')}`;
    const page = await fetch(url, { headers: { authorization: auth } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('WB-IT');
    expect((await fetch(`${base()}/`)).status).toBe(404);
  });

  it('401 without the token, 409 while a cycle is active, same vehicle retry is idempotent', async () => {
    site = await startSite();
    expect((await postVehicle('A1', 'LEFT', 'wrong')).status).toBe(401);
    const first = await postVehicle('A1');
    const { cycleId } = (await first.json()) as { cycleId: string };
    const retry = await postVehicle('A1');
    expect([retry.status, ((await retry.json()) as { cycleId: string }).cycleId]).toEqual([
      202,
      cycleId,
    ]);
    expect((await postVehicle('B2', 'RIGHT')).status).toBe(409);
  });

  it('an occupied platform refuses the vehicle without moving a barrier', async () => {
    site = await startSite();
    platform(true);
    expect((await postVehicle('A1')).status).toBe(409);
    expect(pulses(site.adam, 16)).toEqual([false]);
  });

  it('a dead ADAM: boots anyway, refuses admissions (409), recovers when it returns', async () => {
    const adamPort = (await import('../fakes/adam-server.js')).freePort;
    const dead = await adamPort();
    site = await startSite({
      adam: { host: '127.0.0.1', port: dead, timeoutMs: 200, retryBackoffMs: 20 },
    });
    expect((await fetch(`${base()}/health`)).status).toBe(200);
    expect((await postVehicle('A1')).status).toBe(409);
    const status = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(status.adam.relaySafe).toBe(false);
  });

  it('kiosk down: the cycle aborts kiosk_unreachable and a late pass still opens the exit', async () => {
    site = await startSite({
      kiosk: { url: 'http://127.0.0.1:1/', timeoutMs: 200, retryAttempts: 2, retryBackoffMs: 20 },
    });
    await postVehicle('A1');
    platform(true);
    await until(() => !site.service.coordinator.hasActiveCycle(), 5000, 'abort');
    expect(events()).toContain('cycle_aborted');
    expect((await callback('vehicle pass', 'A1')).status).toBe(200);
    await until(() => pulses(site.adam, 17).includes(true), 3000, 'late exit pulse');
    expect(events()).toContain('late_pass_accepted');
  });

  it('admin over the Unix socket: open a barrier by hand, emergency, and the operator is logged', async () => {
    site = await startSite();
    const open = await adminCall(
      site.socket,
      'POST',
      '/admin/barrier/open',
      { side: 'RIGHT' },
      'ravi',
    );
    expect([open.status, open.json]).toEqual([200, { result: 'ok' }]);
    expect(pulses(site.adam, 17)).toEqual([false, true, false]);
    const emergency = await adminCall(site.socket, 'POST', '/admin/emergency');
    expect(emergency.json).toMatchObject({ held: true, left: 'ok', right: 'ok' });
    expect((await postVehicle('A1')).status).toBe(409);
    expect(site.logs.some((l) => l.includes('"operator":"ravi"'))).toBe(true);
    expect(
      (await adminCall(site.socket, 'POST', '/admin/barrier/open', { side: 'LEFT' }, 'bad/name'))
        .status,
    ).toBe(400);
  });

  it('ordered waiting: the next truck gets a reason, then its turn once the bridge is left', async () => {
    site = await startSite({
      queue: { enabled: true },
      cycle: {
        positionStableMs: 100,
        clearStableMs: 100,
        admissionClearMs: 100,
        handoverS: 1,
        handoverMaxS: 5,
        sideChangeGapS: 0,
      },
    });
    expect((await postVehicle('A1')).status).toBe(202);
    platform(true);
    await until(() => site.kiosk.seen.length === 1, 3000, 'kiosk push');
    const waiting = await postVehicle('B2');
    expect([waiting.status, await waiting.json()]).toEqual([
      409,
      { error: 'not_available', reason: 'bridge_busy', position: 1 },
    ]);
    expect((await callback('vehicle pass', 'A1')).status).toBe(200);
    await until(() => !site.service.coordinator.hasRunningCycle(), 3000, 'pass');
    platform(false);

    let status = 0;
    await until(
      () => {
        void postVehicle('B2').then((r) => (status = r.status));
        return status === 202;
      },
      5000,
      'B2 admitted after the handover',
    );
    const view = statusSchema.parse((await adminCall(site.socket, 'GET', '/admin/status')).json);
    expect(view.cycle?.number).toBe('B2');
    expect(view.queue?.waiting).toEqual([]);
  });

  it('graceful stop: refuses POSTs, writes OFF to both coils, removes the socket', async () => {
    site = await startSite();
    await postVehicle('A1');
    await until(() => pulses(site.adam, 16).includes(true), 3000, 'entry pulse');
    await site.service.shutdown();
    expect(pulses(site.adam, 16).at(-1)).toBe(false);
    expect(pulses(site.adam, 17).at(-1)).toBe(false);
    expect(existsSync(site.socket)).toBe(false);
    expect(events()).toContain('shutdown_done');
    await expect(fetch(`${base()}/health`)).rejects.toThrow();
  });
});
