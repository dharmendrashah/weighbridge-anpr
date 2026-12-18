import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Uploader, type ObjectStore, type PutResult } from '../../src/camera/uploader.js';

let spool: string;
let now: number;
let puts: { name: string; size: number }[];
let results: PutResult[];
let running: number;
let maxRunning: number;
let logs: { event: string; fields: Record<string, unknown> }[];

const store: ObjectStore = {
  async put(name, data) {
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    puts.push({ name, size: data.length });
    return results.shift() ?? { ok: true, existed: false };
  },
};

const make = (o: Partial<ConstructorParameters<typeof Uploader>[0]> = {}): Uploader =>
  new Uploader({
    spoolDir: spool,
    store,
    now: () => new Date(now),
    log: (_l, event, fields = {}) => {
      logs.push({ event, fields });
    },
    prefix: 'vehicle-cycles',
    timeZone: 'Asia/Muscat',
    concurrency: 4,
    retryBaseMs: 5000,
    retryMaxMs: 300_000,
    authRetryMs: 900_000,
    ...o,
  });

const cycle = (
  id: string,
  backendId: string,
  files: string[],
  firstTs = '2026-12-17T10:00:00.000Z',
): void => {
  const dir = join(spool, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'cycle.json'),
    JSON.stringify({
      cycleId: id,
      backendId,
      side: 'LEFT',
      lateOf: null,
      firstTs,
      nextSeq: 9,
      phases: [],
    }),
  );
  for (const f of files) writeFileSync(join(dir, f), Buffer.alloc(10, 1));
};
const pngs = (id: string): string[] =>
  readdirSync(join(spool, id)).filter((f) => f.endsWith('.png'));
const done = (id: string): string[] => readdirSync(join(spool, id, 'uploaded'));

beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'up-'));
  now = Date.parse('2026-12-17T10:05:00Z');
  puts = [];
  results = [];
  running = 0;
  maxRunning = 0;
  logs = [];
});
afterEach(() => {
  rmSync(spool, { recursive: true, force: true });
});

const A = '1-detected-172.19.22.2-1797508020.png';
const B = '2-detected-172.19.22.3-1797508020.png';

describe('Uploader', () => {
  it('uploads each picture under the dated name, keeps an empty record, deletes the picture', async () => {
    cycle('c1', 'BID-1', [A, B]);
    const u = make();
    await u.tick();
    expect(puts.map((p) => p.name).sort()).toEqual([
      `vehicle-cycles/2026/12/17/BID-1/c1/${A}`,
      `vehicle-cycles/2026/12/17/BID-1/c1/${B}`,
    ]);
    expect(pngs('c1')).toEqual([]);
    expect(done('c1').sort()).toEqual([A, B]);
    expect(statSync(join(spool, 'c1', 'uploaded', A)).size).toBe(0);
    expect(u.status()).toMatchObject({ uploaded: 2, pending: 0, problem: null });
  });

  it('the date is the calendar date of the first shot in the site time zone', async () => {
    cycle('c1', 'BID-1', [A], '2026-12-17T21:30:00.000Z');
    await make().tick();
    expect(puts[0]?.name).toBe(`vehicle-cycles/2026/12/18/BID-1/c1/${A}`);
  });

  it('"already there" counts as uploaded', async () => {
    cycle('c1', 'BID-1', [A]);
    results = [{ ok: true, existed: true }];
    await make().tick();
    expect(pngs('c1')).toEqual([]);
    expect(done('c1')).toEqual([A]);
  });

  it('ignores half-written files, other files and folders without a header', async () => {
    cycle('c1', 'BID-1', [A, `${A}.part`, '3-x.txt', 'ended']);
    mkdirSync(join(spool, 'stray'));
    writeFileSync(join(spool, 'stray', B), 'x');
    await make().tick();
    expect(puts).toHaveLength(1);
    expect(existsSync(join(spool, 'stray', B))).toBe(true);
    expect(existsSync(join(spool, 'c1', `${A}.part`))).toBe(true);
  });

  it('puts each cycle in its own folder under the backend id, so two weighings of one truck stay apart', async () => {
    cycle('c1', 'BID-1', [A], '2026-12-17T10:00:00.000Z');
    cycle('c2', 'BID-1', [A], '2026-12-17T18:00:00.000Z');
    await make({ concurrency: 1 }).tick();
    expect(puts.map((p) => p.name)).toEqual([
      `vehicle-cycles/2026/12/17/BID-1/c1/${A}`,
      `vehicle-cycles/2026/12/17/BID-1/c2/${A}`,
    ]);
  });

  it('sends a picture named with the weighbridge, and still one named without it', async () => {
    const withWb = '3-entering-172.19.22.2-1797508020-WB01.png';
    cycle('c1', 'BID-1', [A, withWb]);
    await make({ concurrency: 1 }).tick();
    expect(puts.map((p) => p.name)).toEqual([
      `vehicle-cycles/2026/12/17/BID-1/c1/${A}`,
      `vehicle-cycles/2026/12/17/BID-1/c1/${withWb}`,
    ]);
  });

  it('cleans the cycle id to letters, digits, - and _ before it is a folder name', async () => {
    cycle('c1', 'BID-1', [A]);
    writeFileSync(
      join(spool, 'c1', 'cycle.json'),
      JSON.stringify({
        cycleId: 'a/../b c',
        backendId: 'BID-1',
        firstTs: '2026-12-17T10:00:00.000Z',
      }),
    );
    await make().tick();
    expect(puts[0]?.name).toBe(`vehicle-cycles/2026/12/17/BID-1/a____b_c/${A}`);
  });

  it('takes the oldest cycle and the lowest seq first', async () => {
    cycle('new', 'N', [B], '2026-12-17T10:04:00.000Z');
    cycle('old', 'O', [B, A], '2026-12-17T10:00:00.000Z');
    await make({ concurrency: 1 }).tick();
    expect(puts.map((p) => p.name)).toEqual([
      `vehicle-cycles/2026/12/17/O/old/${A}`,
      `vehicle-cycles/2026/12/17/O/old/${B}`,
      `vehicle-cycles/2026/12/17/N/new/${B}`,
    ]);
  });

  it('never has more than the allowed uploads open', async () => {
    const files = [1, 2, 3, 4, 5, 6, 7, 8].map(
      (n) => `${String(n)}-detected-172.19.22.2-1797508020.png`,
    );
    cycle('c1', 'BID-1', files);
    await make({ concurrency: 3 }).tick();
    expect(puts).toHaveLength(8);
    expect(maxRunning).toBeLessThanOrEqual(3);
  });

  it('on a failure keeps the picture, waits, doubles the wait, and starts again when it works', async () => {
    cycle('c1', 'BID-1', [A, B]);
    const u = make({ concurrency: 1 });
    results = [{ ok: false, kind: 'retry', reason: 'HTTP 503' }];
    await u.tick();
    expect(puts).toHaveLength(1);
    expect(pngs('c1')).toHaveLength(2);
    expect(u.status()).toMatchObject({ uploaded: 0, pending: 2 });
    expect(u.status().problem).toContain('503');

    now += 4000;
    await u.tick();
    expect(puts).toHaveLength(1);

    now += 2000;
    results = [{ ok: false, kind: 'retry', reason: 'HTTP 503' }];
    await u.tick();
    expect(puts).toHaveLength(2);
    now += 9000;
    await u.tick();
    expect(puts).toHaveLength(2);
    now += 2000;
    await u.tick();
    expect(puts).toHaveLength(4);
    expect(pngs('c1')).toEqual([]);
    expect(u.status().problem).toBeNull();
  });

  it('the wait never goes above the limit', async () => {
    cycle('c1', 'BID-1', [A]);
    const u = make({ retryBaseMs: 1000, retryMaxMs: 4000 });
    for (let i = 0; i < 6; i += 1) {
      results = [{ ok: false, kind: 'retry', reason: 'x' }];
      await u.tick();
      now += 4001;
    }
    expect(puts).toHaveLength(6);
  });

  it('a refused key waits long and says so', async () => {
    cycle('c1', 'BID-1', [A]);
    const u = make();
    results = [{ ok: false, kind: 'auth', reason: 'HTTP 403' }];
    await u.tick();
    expect(u.status().problem).toContain('403');
    now += 600_000;
    await u.tick();
    expect(puts).toHaveLength(1);
    now += 400_000;
    await u.tick();
    expect(puts).toHaveLength(2);
  });

  it('a picture that vanishes (trimmed by the size cap) is skipped quietly', async () => {
    cycle('c1', 'BID-1', [A]);
    const u = make();
    rmSync(join(spool, 'c1', A));
    await u.tick();
    expect(puts).toHaveLength(0);
    expect(u.status().problem).toBeNull();
  });

  it('a throwing store is a retry, not a crash', async () => {
    cycle('c1', 'BID-1', [A]);
    const u = make({ store: { put: () => Promise.reject(new Error('boom')) } });
    await u.tick();
    expect(pngs('c1')).toEqual([A]);
    expect(u.status().problem).toContain('boom');
  });

  it('two ticks at once do not upload a picture twice', async () => {
    cycle('c1', 'BID-1', [A, B]);
    const u = make();
    await Promise.all([u.tick(), u.tick()]);
    expect(puts).toHaveLength(2);
  });

  it('survives a crash between upload and clean-up: the picture is simply uploaded again as "existed"', async () => {
    cycle('c1', 'BID-1', [A]);
    mkdirSync(join(spool, 'c1', 'uploaded'));
    writeFileSync(join(spool, 'c1', 'uploaded', A), '');
    results = [{ ok: true, existed: true }];
    await make().tick();
    expect(pngs('c1')).toEqual([]);
    expect(done('c1')).toEqual([A]);
  });
});
