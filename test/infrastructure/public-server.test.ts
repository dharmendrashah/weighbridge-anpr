import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CallbackResult,
  SubmitResult,
  WeighmentReport,
} from '../../src/application/cycle-coordinator.js';
import type { AnprRecord } from '../../src/domain/anpr-record.js';
import type { VehicleNumber } from '../../src/domain/vehicle-number.js';
import type { Side } from '../../src/domain/side.js';
import { createPublicServer } from '../../src/infrastructure/http/public-server.js';
import { RecordingLogger } from '../fakes/fakes.js';

class StubCoordinator {
  submitted: { number: VehicleNumber; side: Side; record?: AnprRecord | undefined }[] = [];
  reports: WeighmentReport[] = [];
  submitResult: SubmitResult = { status: 'accepted', cycleId: 'cycle-1' };
  callbackResult: CallbackResult = 'matched';
  shuttingDown = false;
  boom = false;
  submitVehicle(number: VehicleNumber, side: Side, record?: AnprRecord): Promise<SubmitResult> {
    if (this.boom) return Promise.reject(new Error('secret internal detail'));
    this.submitted.push({ number, side, record });
    return Promise.resolve(this.submitResult);
  }
  reportWeighment(report: WeighmentReport): Promise<CallbackResult> {
    this.reports.push(report);
    return Promise.resolve(this.callbackResult);
  }
  isShuttingDown(): boolean {
    return this.shuttingDown;
  }
}

let app: FastifyInstance;
afterEach(async () => {
  await app.close();
});

let logger: RecordingLogger;

function setup(allowFrom: string[] = []) {
  const coordinator = new StubCoordinator();
  logger = new RecordingLogger();
  app = createPublicServer({
    coordinator,
    logger,
    anprToken: 'secret-token',
    vehiclePassAllowFrom: allowFrom,
  });
  return coordinator;
}

const auth = { authorization: 'Bearer secret-token' };
const anpr = (payload: string | object, headers: Record<string, string> = auth) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/vehicles',
    headers,
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
const pass = (payload: string | object, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url: '/vehicle-pass',
    headers,
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });

describe('GET /health and framework errors', () => {
  it('health is ok, also while shutting down', async () => {
    const c = setup();
    c.shuttingDown = true;
    const r = await app.inject({ method: 'GET', url: '/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
  });

  it('unknown routes are a JSON 404', async () => {
    setup();
    const r = await app.inject({ method: 'GET', url: '/nope' });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'not_found' });
  });

  it('an unexpected exception is a 500 without detail', async () => {
    const c = setup();
    c.boom = true;
    const r = await anpr({ vehicleNumber: 'MH12', side: 'LEFT' });
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: 'internal' });
    expect(r.body).not.toContain('secret internal detail');
  });
});

describe('POST /api/v1/vehicles', () => {
  it('accepts a valid request: 202 with the cycle id', async () => {
    const c = setup();
    const r = await anpr({ vehicleNumber: '  MH12AB1234 ', side: 'LEFT', extra: 1 });
    expect(r.statusCode).toBe(202);
    expect(r.json()).toEqual({ cycleId: 'cycle-1' });
    expect(c.submitted[0]?.number).toEqual({ display: 'MH12AB1234', key: 'MH12AB1234' });
    expect(c.submitted[0]?.side).toBe('LEFT');
  });

  it('every rejection reason is the same vague 409', async () => {
    const c = setup();
    c.submitResult = { status: 'rejected', reason: 'cooldown' };
    const r = await anpr({ vehicleNumber: 'X1', side: 'RIGHT' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'not_available' });
  });

  it('401 for a missing, malformed or wrong token, before the body is read', async () => {
    const c = setup();
    for (const headers of [
      {},
      { authorization: 'Bearer wrong' },
      { authorization: 'secret-token' },
    ]) {
      const r = await anpr('this is not json', headers);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toEqual({ error: 'unauthorized' });
    }
    expect(c.submitted).toHaveLength(0);
  });

  it.each([
    ['empty body', ''],
    ['malformed json', '{nope'],
    ['an array', '[]'],
    ['a missing side', '{"vehicleNumber":"X1"}'],
    ['an invalid side', '{"vehicleNumber":"X1","side":"UP"}'],
    ['a number for vehicleNumber', '{"vehicleNumber":12,"side":"LEFT"}'],
    ['only punctuation', '{"vehicleNumber":"---","side":"LEFT"}'],
    ['blank', '{"vehicleNumber":"   ","side":"LEFT"}'],
    ['31 characters', `{"vehicleNumber":"${'A'.repeat(31)}","side":"LEFT"}`],
  ])('400 for %s', async (_name, body) => {
    const c = setup();
    const r = await anpr(body);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'invalid_request' });
    expect(c.submitted).toHaveLength(0);
  });

  it('oversize bodies are 400, not 413', async () => {
    setup();
    const r = await anpr(
      JSON.stringify({ vehicleNumber: 'X1', side: 'LEFT', pad: 'x'.repeat(17_000) }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'invalid_request' });
  });

  it.each(['application/json; charset=utf-8', 'text/plain', 'application/x-www-form-urlencoded'])(
    'parses the body as JSON whatever the content type says (%s)',
    async (type) => {
      setup();
      const r = await anpr(
        { vehicleNumber: 'X1', side: 'LEFT' },
        { ...auth, 'content-type': type },
      );
      expect(r.statusCode).toBe(202);
    },
  );

  it('parses the body with no content type at all', async () => {
    setup();
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: auth,
      payload: Buffer.from('{"vehicleNumber":"X1","side":"LEFT"}'),
    });
    expect(r.statusCode).toBe(202);
  });

  it('503 while shutting down, before anything else', async () => {
    const c = setup();
    c.shuttingDown = true;
    const r = await anpr({ vehicleNumber: 'X1', side: 'LEFT' }, {});
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'shutting_down' });
  });

  it('503 when the coordinator reports shutting_down mid-admission', async () => {
    const c = setup();
    c.submitResult = { status: 'shutting_down' };
    expect((await anpr({ vehicleNumber: 'X1', side: 'LEFT' })).statusCode).toBe(503);
  });
});

describe('POST /api/v1/unconfirmed', () => {
  const unconfirmed = (payload: string | object, headers: Record<string, string> = auth) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/unconfirmed',
      headers,
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });

  it('notes a read the backend did not confirm, and starts no cycle', async () => {
    const c = setup();
    const r = await unconfirmed({ vehicleNumber: '3422', side: 'LEFT', result: 'not_found' });
    expect(r.statusCode).toBe(202);
    expect(c.submitted).toEqual([]);
    expect(logger.find('anpr_unconfirmed')?.fields).toEqual({
      vehicleNumber: '3422',
      side: 'LEFT',
      result: 'not_found',
    });
  });

  it('takes the error answer too, and nothing else', async () => {
    setup();
    expect(
      (await unconfirmed({ vehicleNumber: '3422', side: 'RIGHT', result: 'error' })).statusCode,
    ).toBe(202);
    for (const bad of [
      { vehicleNumber: '3422', side: 'RIGHT', result: 'found' },
      { vehicleNumber: '3422', side: 'UP', result: 'error' },
      { vehicleNumber: '', side: 'LEFT', result: 'error' },
      { side: 'LEFT', result: 'error' },
      '{not json',
    ]) {
      expect((await unconfirmed(bad)).statusCode).toBe(400);
    }
  });

  it('401 without the camera token', async () => {
    setup();
    const r = await unconfirmed({ vehicleNumber: '3422', side: 'LEFT', result: 'error' }, {});
    expect(r.statusCode).toBe(401);
    expect(logger.find('anpr_unconfirmed')).toBeUndefined();
  });
});

describe('POST /vehicle-pass', () => {
  const success = {
    message: 'vehicle pass',
    data: { vehicleNo: 'MH12AB1234', weight: 41230, backendId: 'A-991' },
  };

  it('the documented success example matches', async () => {
    const c = setup();
    const r = await pass(success);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'ok' });
    expect(c.reports[0]).toMatchObject({ kind: 'pass', key: 'MH12AB1234' });
    expect(c.reports[0]?.details).toMatchObject({ weight: 41230, backendId: 'A-991' });
  });

  it('the documented failure example', async () => {
    const c = setup();
    const r = await pass({ message: 'vehicle failed', data: { vehicleNo: 'MH12AB1234' } });
    expect(r.statusCode).toBe(200);
    expect(c.reports[0]).toMatchObject({ kind: 'failed', key: 'MH12AB1234' });
  });

  it('keeps the reason a failure carries', async () => {
    const c = setup();
    await pass({ message: 'vehicle failed', data: { vehicleNo: 'A1', reason: 'overweight' } });
    expect(c.reports[0]?.details).toMatchObject({ reason: 'overweight' });
    expect((await pass({ message: 'vehicle failed', data: { reason: null } })).statusCode).toBe(
      200,
    );
  });

  it.each([
    ['vehicle pass', 'pass'],
    ['PASS', 'pass'],
    [' Success ', 'pass'],
    ['Vehicle Failed', 'failed'],
    ['vehicle fail', 'failed'],
    ['failed', 'failed'],
    ['FAIL', 'failed'],
  ])('message %j means %s', async (message, kind) => {
    const c = setup();
    await pass({ message, data: { vehicleNo: 'A1' } });
    expect(c.reports[0]?.kind).toBe(kind);
  });

  it('a numeric vehicleNo is normalised (leading zeros stripped)', async () => {
    const c = setup();
    await pass({ message: 'vehicle pass', data: { vehicleNo: 7 } });
    await pass({ message: 'vehicle pass', data: { vehicleNo: '0007' } });
    await pass({ message: 'vehicle pass', data: { vehicleNo: 'mh-12 ab' } });
    expect(c.reports.map((r) => r.key)).toEqual(['7', '7', 'MH12AB']);
  });

  it('a failure may carry no number', async () => {
    const c = setup();
    expect((await pass({ message: 'vehicle failed' })).statusCode).toBe(200);
    expect((await pass({ message: 'failed', data: { vehicleNo: null } })).statusCode).toBe(200);
    expect(c.reports.map((r) => r.key)).toEqual([null, null]);
  });

  it.each([
    ['unknown message', { message: 'ok', data: { vehicleNo: 'A1' } }],
    ['legacy msg shape', { msg: 'success' }],
    ['no message', { data: { vehicleNo: 'A1' } }],
    ['success without data', { message: 'vehicle pass' }],
    ['success with null number', { message: 'vehicle pass', data: { vehicleNo: null } }],
    ['success with a boolean', { message: 'vehicle pass', data: { vehicleNo: true } }],
    ['success with an object', { message: 'vehicle pass', data: { vehicleNo: {} } }],
    ['success with an array', { message: 'vehicle pass', data: { vehicleNo: [1] } }],
    ['success with a float', { message: 'vehicle pass', data: { vehicleNo: 1.5 } }],
    ['success beyond safe integers', { message: 'vehicle pass', data: { vehicleNo: 2 ** 60 } }],
    ['success with an empty key', { message: 'vehicle pass', data: { vehicleNo: '--' } }],
  ])('400 for %s', async (_name, body) => {
    const c = setup();
    const r = await pass(body);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'invalid_request' });
    expect(c.reports).toHaveLength(0);
  });

  it('400 for malformed JSON and an empty body', async () => {
    setup();
    expect((await pass('nope')).statusCode).toBe(400);
    expect((await pass('')).statusCode).toBe(400);
  });

  it('late_pass is also 200; unmatched is 409; shutting_down is 503', async () => {
    const c = setup();
    c.callbackResult = 'late_pass';
    expect((await pass(success)).statusCode).toBe(200);
    c.callbackResult = 'unmatched';
    const r = await pass(success);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: 'no_matching_cycle' });
    c.callbackResult = 'shutting_down';
    expect((await pass(success)).statusCode).toBe(503);
  });

  it('needs no bearer token', async () => {
    setup();
    expect((await pass(success)).statusCode).toBe(200);
  });

  it('source allow-list: others get 403 before the body is read', async () => {
    const c = setup(['172.19.22.24']);
    const denied = await app.inject({
      method: 'POST',
      url: '/vehicle-pass',
      remoteAddress: '10.0.0.5',
      payload: 'not even json',
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: 'forbidden' });

    const allowed = await app.inject({
      method: 'POST',
      url: '/vehicle-pass',
      remoteAddress: '172.19.22.24',
      payload: JSON.stringify(success),
    });
    expect(allowed.statusCode).toBe(200);
    const mapped = await app.inject({
      method: 'POST',
      url: '/vehicle-pass',
      remoteAddress: '::ffff:172.19.22.24',
      payload: JSON.stringify(success),
    });
    expect(mapped.statusCode).toBe(200);
    expect(c.reports).toHaveLength(2);
  });
});

describe('the ANPR record on POST /api/v1/vehicles', () => {
  const send = (extra: object) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/vehicles',
      headers: auth,
      payload: JSON.stringify({ vehicleNumber: '3422', side: 'LEFT', ...extra }),
    });

  it('passes backendId and backendVehicleNumber on', async () => {
    const c = setup();
    expect((await send({ backendId: ' ab24 ', backendVehicleNumber: '3422YB' })).statusCode).toBe(
      202,
    );
    expect(c.submitted[0]?.record).toEqual({ backendId: 'ab24', vehicleNumber: '3422YB' });
  });

  it('a numeric id becomes text', async () => {
    const c = setup();
    await send({ backendId: 42 });
    expect(c.submitted[0]?.record).toEqual({ backendId: '42', vehicleNumber: null });
  });

  it('absent fields give an empty record', async () => {
    const c = setup();
    await send({});
    expect(c.submitted[0]?.record).toEqual({ backendId: null, vehicleNumber: null });
  });

  it.each([null, {}, [], true, '', '   ', 'x'.repeat(101), 1.5])(
    'a bad backendId (%j) is ignored and never a 400',
    async (bad) => {
      const c = setup();
      expect((await send({ backendId: bad, backendVehicleNumber: bad })).statusCode).toBe(202);
      expect(c.submitted[0]?.record).toEqual({ backendId: null, vehicleNumber: null });
    },
  );
});

describe('POST /vehicle-pass logging', () => {
  it('logs the raw body of an accepted callback', async () => {
    setup();
    const body = { message: 'vehicle pass', data: { vehicleNo: '3422', backendId: 'ab24' } };
    await pass(body);
    expect(logger.entries.find((e) => e.event === 'vehicle_pass_received')?.fields).toMatchObject({
      body,
    });
  });

  it('logs the body of a refused (409) callback', async () => {
    const c = setup();
    c.callbackResult = 'unmatched';
    await pass({ message: 'vehicle pass', data: { vehicleNo: '3422' } });
    expect(logger.events()).toContain('vehicle_pass_received');
  });

  it('logs the body of a bad one (400)', async () => {
    setup();
    const body = { message: 'vehicle pass', data: { vehicleNo: null } };
    expect((await pass(body)).statusCode).toBe(400);
    expect(logger.entries.find((e) => e.event === 'vehicle_pass_received')?.fields).toMatchObject({
      body,
    });
  });
});
