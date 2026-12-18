import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Poster, type BackendPort, type PostResult } from '../../src/camera/poster.js';

let spool: string;
let now: number;
let posts: { id: string; images: readonly string[] }[];
let results: PostResult[];
let sent: string[];
let logs: { level: string; event: string; fields: Record<string, unknown> }[];
let concurrent: number;
let maxConcurrent: number;

const backend: BackendPort = {
  async post(id, images) {
    concurrent += 1;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise((r) => setTimeout(r, 5));
    concurrent -= 1;
    posts.push({ id, images });
    return results.shift() ?? { ok: true };
  },
};

const MIN = 60_000;
const make = (o: Partial<ConstructorParameters<typeof Poster>[0]> = {}): Poster =>
  new Poster({
    spoolDir: spool,
    backend,
    now: () => new Date(now),
    log: (level, event, fields = {}) => {
      logs.push({ level, event, fields });
    },
    bucket: 'bkt',
    prefix: 'vehicle-cycles',
    timeZone: 'Asia/Muscat',
    settleMs: 60_000,
    notify: {
      send: (text) => {
        sent.push(text);
        return Promise.resolve('ok');
      },
    },
    weighbridgeId: 'WB01',
    alertEveryMs: 30 * MIN,
    ...o,
  });

const A = '1-detected-172.19.22.2-1797508020.png';
const B = '2-detected-172.19.22.3-1797508020.png';
const C = '10-top-172.19.22.4-1797508046.png';

interface Opts {
  backendId?: string;
  rawId?: string;
  firstTs?: string;
  uploaded?: string[];
  pending?: string[];
  ended?: boolean;
  endedAgoMs?: number;
  markers?: string[];
}
const cycle = (id: string, o: Opts = {}): string => {
  const dir = join(spool, id);
  mkdirSync(join(dir, 'uploaded'), { recursive: true });
  writeFileSync(
    join(dir, 'cycle.json'),
    JSON.stringify({
      cycleId: id,
      backendId: o.backendId ?? 'BID-1',
      ...(o.rawId === undefined ? {} : { backendIdRaw: o.rawId }),
      side: 'LEFT',
      lateOf: null,
      firstTs: o.firstTs ?? '2026-12-17T10:00:00.000Z',
      nextSeq: 20,
      phases: [],
    }),
  );
  for (const f of o.uploaded ?? [A, B]) writeFileSync(join(dir, 'uploaded', f), '');
  for (const f of o.pending ?? []) writeFileSync(join(dir, f), 'x');
  if (o.ended !== false) {
    writeFileSync(join(dir, 'ended'), '');
    const at = new Date(now - (o.endedAgoMs ?? 2 * MIN));
    utimesSync(join(dir, 'ended'), at, at);
  }
  for (const m of o.markers ?? []) writeFileSync(join(dir, m), '{}');
  return dir;
};
const files = (id: string): string[] => readdirSync(join(spool, id)).sort();

beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'post-'));
  now = Date.now();
  posts = [];
  results = [];
  sent = [];
  logs = [];
  concurrent = 0;
  maxConcurrent = 0;
});
afterEach(() => {
  rmSync(spool, { recursive: true, force: true });
});

describe('Poster: when a cycle is posted', () => {
  it('posts the uploaded pictures of an ended cycle once, in order, then closes it', async () => {
    cycle('c1', { uploaded: [C, B, A] });
    const p = make();
    await p.tick();
    expect(posts).toEqual([
      {
        id: 'BID-1',
        images: [
          `gs://bkt/vehicle-cycles/2026/12/17/BID-1/c1/${A}`,
          `gs://bkt/vehicle-cycles/2026/12/17/BID-1/c1/${B}`,
          `gs://bkt/vehicle-cycles/2026/12/17/BID-1/c1/${C}`,
        ],
      },
    ]);
    expect(files('c1')).toEqual(['cycle.json', 'posted']);
    expect(p.status()).toMatchObject({
      posted: 1,
      failed: 0,
      uncertain: 0,
      waiting: 0,
      problem: null,
    });
    await p.tick();
    expect(posts).toHaveLength(1);
  });

  it('uses the id as ANPR sent it, not the cleaned folder name', async () => {
    cycle('c1', { backendId: 'a_b', rawId: 'a/b' });
    await make().tick();
    expect(posts[0]?.id).toBe('a/b');
    expect(posts[0]?.images[0]).toContain('/a_b/');
  });

  it('lists pictures named with the weighbridge as well as older ones without it', async () => {
    const withWb = '3-entering-172.19.22.2-1797508020-WB01.png';
    cycle('c1', { uploaded: [A, withWb] });
    await make().tick();
    expect(posts[0]?.images).toEqual([
      `gs://bkt/vehicle-cycles/2026/12/17/BID-1/c1/${A}`,
      `gs://bkt/vehicle-cycles/2026/12/17/BID-1/c1/${withWb}`,
    ]);
  });

  it('the date in the name is the calendar date of the first shot in the site time zone', async () => {
    cycle('c1', { firstTs: '2026-12-17T21:30:00.000Z', uploaded: [A] });
    await make().tick();
    expect(posts[0]?.images).toEqual([`gs://bkt/vehicle-cycles/2026/12/18/BID-1/c1/${A}`]);
  });

  it('waits for: the cycle to end, a quiet minute after that, every picture uploaded, no half-written file', async () => {
    cycle('not-ended', { ended: false });
    cycle('fresh', { endedAgoMs: 30_000 });
    cycle('pending', { pending: [C] });
    cycle('half', { pending: [`${C}.part`] });
    const p = make();
    await p.tick();
    expect(posts).toEqual([]);
    expect(p.status().waiting).toBe(4);
    now += 40_000;
    await p.tick();
    expect(posts.map((x) => x.id)).toEqual(['BID-1']);
  });

  it('a cycle with no uploaded picture gets no post and is closed as empty', async () => {
    cycle('c1', { uploaded: [] });
    const p = make();
    await p.tick();
    expect(posts).toEqual([]);
    expect(files('c1')).toContain('empty');
    expect(sent).toEqual([]);
    await p.tick();
    expect(posts).toEqual([]);
  });

  it('never posts a cycle twice: posted, failed, uncertain or empty is final', async () => {
    for (const m of ['posted', 'failed', 'uncertain', 'empty']) cycle(`c-${m}`, { markers: [m] });
    await make().tick();
    expect(posts).toEqual([]);
  });

  it('posts the oldest cycle first, one at a time', async () => {
    cycle('new', { backendId: 'N', firstTs: '2026-12-17T10:04:00.000Z' });
    cycle('old', { backendId: 'O', firstTs: '2026-12-17T10:00:00.000Z' });
    await make().tick();
    expect(posts.map((x) => x.id)).toEqual(['O', 'N']);
    expect(maxConcurrent).toBe(1);
  });

  it('the counts never drop to zero while a tick is scanning', async () => {
    cycle('done', { markers: ['posted'] });
    cycle('c1');
    const p = make();
    await p.tick();
    const before = p.status().posted;
    expect(before).toBe(2);
    const t = p.tick();
    const during = p.status().posted;
    await t;
    expect(during).toBe(before);
  });

  it('two ticks at once post once', async () => {
    cycle('c1');
    const p = make();
    await Promise.all([p.tick(), p.tick()]);
    expect(posts).toHaveLength(1);
  });

  it('a folder without a backend id or a header is left alone', async () => {
    cycle('c1', { backendId: '' });
    mkdirSync(join(spool, 'stray'));
    await make().tick();
    expect(posts).toEqual([]);
  });
});

describe('Poster: fire and forget, tell by WhatsApp only on a failure', () => {
  it('a refused post is logged, kept, never sent again, and sent to WhatsApp once', async () => {
    cycle('c1');
    results = [{ ok: false, reason: 'HTTP 503' }];
    const p = make();
    await p.tick();
    await p.flush();
    expect(posts).toHaveLength(1);
    expect(files('c1')).toEqual(expect.arrayContaining(['failed', 'uploaded', 'cycle.json']));
    expect(files('c1')).not.toContain('posted');
    expect(logs.find((l) => l.event === 'post_failed')).toMatchObject({
      level: 'error',
      fields: { cycleId: 'c1', backendId: 'BID-1', reason: 'HTTP 503', images: 2 },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CHECK: WB01 · BOTH · BACKEND');
    expect(sent[0]).toContain('BID-1');
    expect(sent[0]).toContain('HTTP 503');
    expect(sent[0]).toMatch(/WHAT: .*\| WHY: .*\| HOW: 1\) /);
    expect(p.status()).toMatchObject({ posted: 0, failed: 1 });
    await p.tick();
    expect(posts).toHaveLength(1);
  });

  it('a throwing backend is a failure, not a crash', async () => {
    cycle('c1');
    const p = make({ backend: { post: () => Promise.reject(new Error('boom')) } });
    await p.tick();
    await p.flush();
    expect(files('c1')).toContain('failed');
    expect(sent).toHaveLength(1);
  });

  it('sends nothing to WhatsApp when the post works', async () => {
    cycle('c1');
    const p = make();
    await p.tick();
    await p.flush();
    expect(sent).toEqual([]);
  });

  it('a backend that stays down is one message, then one per half hour that counts the rest', async () => {
    const p = make();
    for (const id of ['c1', 'c2', 'c3']) {
      cycle(id, { backendId: id });
      results.push({ ok: false, reason: 'HTTP 502' });
    }
    await p.tick();
    await p.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('more');

    now += 31 * MIN;
    cycle('c4', { backendId: 'c4' });
    results.push({ ok: false, reason: 'HTTP 502' });
    await p.tick();
    await p.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('2 more');
    expect(p.status().failed).toBe(4);
  });

  it('with no WhatsApp set up the failure is only logged', async () => {
    cycle('c1');
    results = [{ ok: false, reason: 'HTTP 500' }];
    const p = make({ notify: null });
    await p.tick();
    expect(logs.some((l) => l.event === 'post_failed')).toBe(true);
    expect(sent).toEqual([]);
  });

  it('a WhatsApp that fails is logged and changes nothing else', async () => {
    cycle('c1');
    results = [{ ok: false, reason: 'HTTP 500' }];
    const p = make({ notify: { send: () => Promise.resolve('failed') } });
    await p.tick();
    await p.flush();
    expect(logs.some((l) => l.event === 'post_alert_failed')).toBe(true);
    expect(files('c1')).toContain('failed');
  });

  it('a crash after "posting" is never sent again: it becomes uncertain and is told once', async () => {
    cycle('c1', { markers: ['posting'] });
    const p = make();
    await p.tick();
    await p.flush();
    expect(posts).toEqual([]);
    expect(files('c1')).toContain('uncertain');
    expect(logs.find((l) => l.event === 'post_uncertain')).toMatchObject({
      level: 'error',
      fields: { cycleId: 'c1' },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('may or may not');
    await p.tick();
    expect(sent).toHaveLength(1);
    expect(p.status().uncertain).toBe(1);
  });

  it('the "posting" marker is on disk before the call is made', async () => {
    const dir = cycle('c1');
    let seen = false;
    const p = make({
      backend: {
        post: () => {
          seen = existsSync(join(dir, 'posting'));
          return Promise.resolve({ ok: true });
        },
      },
    });
    await p.tick();
    expect(seen).toBe(true);
  });

  it('the marker of a closed cycle says what happened', async () => {
    const dir = cycle('c1');
    await make().tick();
    expect(JSON.parse(readFileSync(join(dir, 'posted'), 'utf8'))).toMatchObject({ images: 2 });
  });
});
