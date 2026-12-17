import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createPageServer } from '../../src/infrastructure/http/page-server.js';

const ledger = [
  { ev: 'service_started', version: '0.12.0' },
  {
    ev: 'cycle_started',
    cycleId: 'c1',
    vehicleNumber: '3422',
    side: 'LEFT',
    expectedBackendId: 'ab24',
  },
  {
    ev: 'weighment_reported',
    cycleId: 'c1',
    outcome: 'pass',
    scan: 'SAME',
    backendId: 'ab24',
    weight: '1',
  },
  { ev: 'cycle_completed', cycleId: 'c1' },
  {
    ev: 'cycle_started',
    cycleId: 'c2',
    vehicleNumber: '5840',
    side: 'LEFT',
    expectedBackendId: 'ab24',
  },
  {
    ev: 'weighment_reported',
    cycleId: 'c2',
    outcome: 'pass',
    scan: 'DIFFERENT',
    backendId: 'zz',
    weight: '2',
  },
  { ev: 'cycle_completed', cycleId: 'c2' },
]
  .map((e, i) =>
    JSON.stringify({ v: 1, seq: i + 1, boot: 'b', ts: '2026-12-15T06:00:00Z', wb: 'WB-T', ...e }),
  )
  .join('\n');

const basic = (password: string, user = 'anyone') =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
const GOOD = { authorization: basic('s3cret-token-value') };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
});
const server = (text = ledger) => {
  app = createPageServer({
    token: 's3cret-token-value',
    readText: () => Promise.resolve(text),
    now: () => new Date('2026-12-16T12:00:00Z'),
    timeZone: 'Asia/Muscat',
    weighbridgeId: 'WB-T',
  });
  return app;
};

describe('the page server', () => {
  it.each([
    ['no password', {}],
    ['a wrong password', { authorization: basic('nope') }],
    ['a different scheme', { authorization: 'Bearer s3cret-token-value' }],
    ['a broken header', { authorization: 'Basic %%%' }],
  ])('asks for a password: %s', async (_name, headers) => {
    const r = await server().inject({ method: 'GET', url: '/', headers });
    expect(r.statusCode).toBe(401);
    expect(r.headers['www-authenticate']).toMatch(/^Basic realm=/);
    expect(r.body).not.toContain('WB-T');
  });

  it('with no token configured the page opens without a login', async () => {
    app = createPageServer({
      token: null,
      readText: () => Promise.resolve(ledger),
      now: () => new Date('2026-12-16T12:00:00Z'),
      timeZone: 'Asia/Muscat',
      weighbridgeId: 'WB-T',
    });
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/report.csv' })).statusCode).toBe(200);
  });

  it('any user name works with the right password', async () => {
    const r = await server().inject({
      method: 'GET',
      url: '/',
      headers: { authorization: basic('s3cret-token-value', '') },
    });
    expect(r.statusCode).toBe(200);
  });

  it('shows the day asked for, as HTML that is not kept or framed', async () => {
    const r = await server().inject({ method: 'GET', url: '/?day=2026-12-15', headers: GOOD });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/html/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.body).toContain('1 of 2');
    expect(r.body).toContain('5840');
  });

  it('today is the default, and today has no next day', async () => {
    const r = await server().inject({ method: 'GET', url: '/', headers: GOOD });
    expect(r.body).toContain('2026-12-16');
    expect(r.body).toContain('No trucks weighed');
    expect(r.body).not.toContain('Next day');
  });

  it('shows a missed truck in the page and the CSV, and filters on it', async () => {
    const text = [
      JSON.stringify({
        v: 1,
        seq: 1,
        boot: 'b',
        ts: '2026-12-15T05:00:00Z',
        ev: 'service_started',
        version: '0.14.0',
      }),
      JSON.stringify({
        v: 1,
        seq: 2,
        boot: 'b',
        ts: '2026-12-15T06:00:00Z',
        ev: 'weighment_refused',
        why: 'no_active_cycle',
        outcome: 'pass',
        vehicleNo: '8570MR',
        weight: '20220',
        backendId: '731e',
      }),
    ].join('\n');
    const a = server(text);
    const page = await a.inject({
      method: 'GET',
      url: '/?day=2026-12-15&only=missed',
      headers: GOOD,
    });
    expect(page.body).toContain('8570MR');
    expect(page.body).toContain('1 of 1');
    const csv = await a.inject({ method: 'GET', url: '/report.csv?day=2026-12-15', headers: GOOD });
    expect(csv.body.split('\n')[1]).toBe(
      '2026-12-15,10:00,,8570MR,MISSED,not_detected,,,731e,20220,',
    );
  });

  it('serves the picture of a day, behind the same password', async () => {
    const a = server();
    expect((await a.inject({ method: 'GET', url: '/picture?day=2026-12-15' })).statusCode).toBe(
      401,
    );
    const r = await a.inject({ method: 'GET', url: '/picture?day=2026-12-15', headers: GOOD });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.body).toContain('WB-T');
    expect(r.body).toContain('1 of 2 trucks went great');
    expect(r.body).not.toContain('not started yet');
    const bad = await a.inject({ method: 'GET', url: '/picture?day=nope', headers: GOOD });
    expect(bad.statusCode).toBe(400);
  });

  it('on today the picture says the evening has not started yet', async () => {
    const b = server(ledger.replaceAll('2026-12-15T06:00:00Z', '2026-12-16T05:00:00Z'));
    const today = await b.inject({ method: 'GET', url: '/picture?day=2026-12-16', headers: GOOD });
    expect(today.body).toContain('not started yet');
  });

  it('only=different filters the rows', async () => {
    const r = await server().inject({
      method: 'GET',
      url: '/?day=2026-12-15&only=different',
      headers: GOOD,
    });
    expect(r.body.match(/<tr class="row/g)).toHaveLength(1);
  });

  it.each(['/?day=monday', '/?day=2026-13-45x', '/report.csv?day=nope'])(
    'refuses a bad day: %s',
    async (url) => {
      const r = await server().inject({ method: 'GET', url, headers: GOOD });
      expect(r.statusCode).toBe(400);
    },
  );

  it('serves the CSV of the day as a download', async () => {
    const r = await server().inject({
      method: 'GET',
      url: '/report.csv?day=2026-12-15',
      headers: GOOD,
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/csv/);
    expect(r.headers['content-disposition']).toBe('attachment; filename="WB-T-2026-12-15.csv"');
    expect(r.body.split('\n')).toHaveLength(3);
  });

  it('the CSV needs the password too', async () => {
    expect((await server().inject({ method: 'GET', url: '/report.csv' })).statusCode).toBe(401);
  });

  it('only reads: other methods and paths are not served', async () => {
    const a = server();
    expect((await a.inject({ method: 'POST', url: '/', headers: GOOD })).statusCode).toBe(404);
    expect(
      (await a.inject({ method: 'GET', url: '/admin/status', headers: GOOD })).statusCode,
    ).toBe(404);
  });

  it('an unreadable ledger is a 500 without the details', async () => {
    app = createPageServer({
      token: 's3cret-token-value',
      readText: () => Promise.reject(new Error('/app/data/ledger EACCES')),
      now: () => new Date('2026-12-16T12:00:00Z'),
      timeZone: 'Asia/Muscat',
      weighbridgeId: 'WB-T',
    });
    const r = await app.inject({ method: 'GET', url: '/', headers: GOOD });
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('EACCES');
  });
});
