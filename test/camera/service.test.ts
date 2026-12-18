import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PhaseEvent, TailBatch } from '../../src/camera/event-tail.js';
import type { GrabResult } from '../../src/camera/grabber.js';
import { CameraService, type CameraServiceDeps, type Log } from '../../src/camera/service.js';
import type { CameraName, Phase } from '../../src/camera/shots.js';

const NOW = new Date('2026-12-17T10:00:00.000Z');
const IPS: Record<CameraName, string> = {
  'lf-l': '172.19.22.2',
  'lf-r': '172.19.22.3',
  top1: '172.19.22.4',
  top2: '172.19.22.8',
  'rt-l': '172.19.22.6',
  'rt-r': '172.19.22.5',
};
const urlOf = (c: CameraName): string => `rtsp://admin:s3cret@${IPS[c]}:554/live/ch0`;
const ALL = Object.fromEntries(
  Object.entries(IPS).map(([k]) => [k, { url: urlOf(k as CameraName) }]),
);

class FakeTail {
  batches: PhaseEvent[][] = [];
  commits = 0;
  poll(): Promise<TailBatch> {
    const events = this.batches.shift() ?? [];
    return Promise.resolve({
      events,
      commit: () => {
        this.commits += 1;
        return Promise.resolve();
      },
    });
  }
  push(...events: PhaseEvent[]): void {
    this.batches.push(events);
  }
}

class FakeGrabber {
  calls: string[] = [];
  failHosts = new Set<string>();
  active = 0;
  maxActive = 0;
  delayMs = 0;
  async grab(url: string, out: string): Promise<GrabResult> {
    this.calls.push(url);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
      if ([...this.failHosts].some((h) => url.includes(h))) {
        return { ok: false, reason: `gst: no picture; ffmpeg: Connection to ${url} refused` };
      }
      writeFileSync(out, Buffer.alloc(2000, 1));
      return { ok: true, bytes: 2000, engine: 'gst' };
    } finally {
      this.active -= 1;
    }
  }
}

const ev = (cycleId: string, phase: Phase, o: Partial<PhaseEvent> = {}): PhaseEvent => ({
  ts: NOW,
  phase,
  cycleId,
  side: 'LEFT',
  backendId: '12345',
  lateOf: null,
  ...o,
});

let spool: string;
let now: Date;
let tail: FakeTail;
let grabber: FakeGrabber;
let logs: { event: string; fields: Record<string, unknown> }[];
const log: Log = (_level, event, fields = {}) => {
  logs.push({ event, fields });
};

const make = (o: Partial<CameraServiceDeps> = {}): CameraService =>
  new CameraService({
    tail,
    grabber,
    now: () => now,
    spoolDir: spool,
    cameras: ALL,
    spoolMaxMb: 15_360,
    spoolMaxHours: 72,
    concurrency: 6,
    log,
    weighbridgeId: 'WB01',
    ...o,
  });

const run = async (s: CameraService): Promise<void> => {
  await s.tick();
  await s.idle();
};
const files = (cycle: string): string[] =>
  readdirSync(join(spool, cycle))
    .filter((f) => f.endsWith('.png'))
    .sort((a, b) => parseInt(a) - parseInt(b));
interface Status {
  problem: string | null;
  shots: { taken: number; missed: number };
  cycles: number;
  spoolBytes: number;
  updatedAt: string;
  cameras: Record<string, { ok: number; missed: number }>;
  problems: unknown[];
  upload: unknown;
  post: unknown;
}
const status = (): Status => JSON.parse(readFileSync(join(spool, 'status.json'), 'utf8')) as Status;
const header = (cycle: string): { backendId: string } =>
  JSON.parse(readFileSync(join(spool, cycle, 'cycle.json'), 'utf8')) as { backendId: string };
const unix = String(Math.floor(NOW.getTime() / 1000));

beforeEach(() => {
  spool = mkdtempSync(join(tmpdir(), 'spool-'));
  now = new Date(NOW.getTime() + 1000);
  tail = new FakeTail();
  grabber = new FakeGrabber();
  logs = [];
});
afterEach(() => {
  rmSync(spool, { recursive: true, force: true });
});

describe('CameraService', () => {
  it('photographs the two arrival cameras when a truck is detected', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make());
    expect(files('c1')).toEqual([
      `1-detected-172.19.22.2-${unix}-WB01.png`,
      `2-detected-172.19.22.3-${unix}-WB01.png`,
    ]);
    expect(JSON.parse(readFileSync(join(spool, 'c1', 'cycle.json'), 'utf8'))).toMatchObject({
      cycleId: 'c1',
      backendId: '12345',
      side: 'LEFT',
      phases: ['detected'],
    });
    expect(tail.commits).toBe(1);
  });

  it('takes 18 numbered shots for a whole cycle, in order (CM-P1)', async () => {
    const phases: Phase[] = ['detected', 'entering', 'positioned', 'weighed', 'exiting', 'exited'];
    tail.push(...phases.map((p) => ev('c1', p)));
    await run(make());
    const names = files('c1');
    expect(names).toHaveLength(18);
    expect(names.map((n) => parseInt(n))).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect(names[6]).toContain('-positioned-');
    expect(names.filter((n) => n.includes('-top-'))).toHaveLength(2);
    expect(existsSync(join(spool, 'c1', 'ended'))).toBe(true);
  });

  it('ends each picture name with the weighbridge, cleaned to letters, digits, - and _', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make({ weighbridgeId: 'WB 02/x' }));
    expect(files('c1')).toEqual([
      `1-detected-172.19.22.2-${unix}-WB_02_x.png`,
      `2-detected-172.19.22.3-${unix}-WB_02_x.png`,
    ]);
  });

  it('writes the ended marker once: later passes do not make it look newer', async () => {
    tail.push(ev('c1', 'detected'));
    const s = make();
    await run(s);
    now = new Date(NOW.getTime() + 31 * 60_000);
    await run(s);
    const marker = join(spool, 'c1', 'ended');
    const old = new Date(NOW.getTime() - 3_600_000);
    utimesSync(marker, old, old);
    now = new Date(NOW.getTime() + 33 * 60_000);
    await run(s);
    expect(statSync(marker).mtimeMs).toBe(old.getTime());
  });

  it('mirrors the cameras for a truck from the right (CM-P2)', async () => {
    tail.push(ev('c1', 'detected', { side: 'RIGHT' }));
    await run(make());
    expect(files('c1').map((n) => n.split('-')[2])).toEqual(['172.19.22.6', '172.19.22.5']);
  });

  it('keeps two trucks in separate folders (CM-P3)', async () => {
    tail.push(ev('a', 'detected'), ev('b', 'detected'), ev('a', 'exited'));
    await run(make());
    expect(files('a')).toHaveLength(4);
    expect(files('b')).toHaveLength(2);
  });

  it('works with fewer cameras and leaves no gap in the numbers (CM-P8)', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make({ cameras: { 'lf-r': { url: urlOf('lf-r') } } }));
    expect(files('c1')).toEqual([`1-detected-172.19.22.3-${unix}-WB01.png`]);
  });

  it('takes no pictures and writes no folder without a backendId (CM-N12)', async () => {
    tail.push(ev('c1', 'detected', { backendId: null }), ev('c1', 'entering', { backendId: null }));
    await run(make());
    expect(existsSync(join(spool, 'c1'))).toBe(false);
    expect(grabber.calls).toEqual([]);
    expect(logs.filter((l) => l.event === 'camera_skipped')).toHaveLength(1);
    expect(logs.find((l) => l.event === 'camera_skipped')?.fields).toMatchObject({
      reason: 'no_backend_id',
      cycleId: 'c1',
    });
  });

  it('starts a folder when the id appears later (CM-N13)', async () => {
    tail.push(ev('c1', 'detected', { backendId: null }), ev('c1', 'entering'));
    await run(make());
    expect(files('c1')).toEqual([
      `1-entering-172.19.22.2-${unix}-WB01.png`,
      `2-entering-172.19.22.3-${unix}-WB01.png`,
    ]);
  });

  it('cleans a strange backendId before it is used (CM-N30)', async () => {
    tail.push(ev('c1', 'detected', { backendId: '../etc/pass wd' }));
    await run(make());
    expect(header('c1').backendId).toBe('___etc_pass_wd');
    expect(header('c1')).toMatchObject({ backendIdRaw: '../etc/pass wd' });
  });

  it('cleans a cycle id used as a folder name', async () => {
    tail.push(ev('../x', 'detected'));
    await run(make());
    expect(readdirSync(spool).filter((n) => !n.endsWith('.json'))).toEqual(['___x']);
  });

  it('ignores a repeated event and, after a restart, does not repeat or reuse numbers (CM-P4)', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make());
    tail.push(ev('c1', 'detected'), ev('c1', 'entering'));
    await run(make());
    expect(files('c1').map((n) => parseInt(n))).toEqual([1, 2, 3, 4]);
    expect(grabber.calls).toHaveLength(4);
  });

  it('skips a shot when the event is older than 15 seconds (CM-N28)', async () => {
    tail.push(ev('c1', 'detected'));
    now = new Date(NOW.getTime() + 16_000);
    await run(make());
    expect(grabber.calls).toEqual([]);
    expect(logs.some((l) => l.event === 'camera_skipped' && l.fields.reason === 'too_late')).toBe(
      true,
    );
  });

  it('a camera that fails costs only its shot, and its password never reaches the log (CM-N1, CM-N35)', async () => {
    grabber.failHosts.add('172.19.22.3');
    tail.push(ev('c1', 'detected'));
    await run(make());
    expect(files('c1')).toEqual([`1-detected-172.19.22.2-${unix}-WB01.png`]);
    const miss = logs.find((l) => l.event === 'shot_missed');
    expect(miss?.fields).toMatchObject({
      camera: 'lf-r',
      ip: '172.19.22.3',
      cycleId: 'c1',
      shot: 'detected',
    });
    expect(JSON.stringify(logs)).not.toContain('s3cret');
    expect(JSON.stringify(status())).not.toContain('s3cret');
    expect(status().cameras['lf-r']).toMatchObject({ ok: 0, missed: 1 });
    expect(status().cameras['lf-l']).toMatchObject({ ok: 1, missed: 0 });
  });

  it('does not try a camera that the watch says is down, and the others carry on (CM-N1)', async () => {
    tail.push(ev('c1', 'detected'));
    const shots: [string, boolean][] = [];
    const s = make({ isDown: (c) => c === 'lf-r', onShot: (c, ok) => shots.push([c, ok]) });
    await run(s);
    expect(files('c1')).toEqual([`1-detected-172.19.22.2-${unix}-WB01.png`]);
    expect(grabber.calls.some((u) => u.includes('172.19.22.3'))).toBe(false);
    expect(logs.find((l) => l.event === 'shot_missed')?.fields).toMatchObject({
      camera: 'lf-r',
      reason: 'camera_down',
    });
    expect(shots).toEqual([['lf-l', true]]);
    expect(status().cameras['lf-r']).toMatchObject({ ok: 0, missed: 1 });
  });

  it('tells the watch about every real attempt, good or bad', async () => {
    grabber.failHosts.add('172.19.22.3');
    tail.push(ev('c1', 'detected'));
    const shots: [string, boolean][] = [];
    await run(make({ onShot: (c, ok) => shots.push([c, ok]) }));
    expect(shots.sort()).toEqual([
      ['lf-l', true],
      ['lf-r', false],
    ]);
  });

  it('puts the upload state in status.json', async () => {
    const upload = { uploaded: 3, pending: 1, problem: null, nextTryAt: null };
    await run(make({ uploadStatus: () => upload }));
    expect(status().upload).toEqual(upload);
  });

  it('puts the post state in status.json', async () => {
    const post = { posted: 2, failed: 0, uncertain: 0, waiting: 1, problem: null };
    await run(make({ postStatus: () => post }));
    expect(status().post).toEqual(post);
  });

  it('puts the camera problems in status.json', async () => {
    const problem = {
      camera: 'lf-r',
      ip: '172.19.22.3',
      kind: 'silent',
      since: NOW.toISOString(),
    } as const;
    await run(make({ problems: () => [problem] }));
    expect(status().problems).toEqual([problem]);
  });

  it('never runs more than 6 captures at a time (CM-N29)', async () => {
    grabber.delayMs = 15;
    tail.push(...['a', 'b', 'c', 'd'].map((id) => ev(id, 'positioned')));
    await run(make());
    expect(grabber.calls).toHaveLength(24);
    expect(grabber.maxActive).toBeLessThanOrEqual(6);
    expect(grabber.maxActive).toBeGreaterThan(1);
  });

  it('writes status.json with the counts', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make());
    expect(status()).toMatchObject({ shots: { taken: 2, missed: 0 }, cycles: 1 });
    expect(typeof status().updatedAt).toBe('string');
  });

  it('closes a cycle that never ended after 30 minutes (CM-N27)', async () => {
    tail.push(ev('c1', 'detected'));
    const s = make();
    await run(s);
    expect(existsSync(join(spool, 'c1', 'ended'))).toBe(false);
    now = new Date(NOW.getTime() + 31 * 60_000);
    await run(s);
    expect(existsSync(join(spool, 'c1', 'ended'))).toBe(true);
  });

  it('deletes cycles older than the age cap', async () => {
    tail.push(ev('c1', 'detected'));
    const s = make({ spoolMaxHours: 72 });
    await run(s);
    now = new Date(NOW.getTime() + 73 * 3_600_000);
    await run(s);
    expect(existsSync(join(spool, 'c1'))).toBe(false);
    expect(logs.some((l) => l.event === 'spool_trimmed')).toBe(true);
  });

  it('deletes the oldest cycles first when the spool is over its size cap (CM-N16)', async () => {
    for (const [id, hoursAgo] of [
      ['old', 3],
      ['mid', 2],
      ['new', 1],
    ] as const) {
      mkdirSync(join(spool, id));
      const firstTs = new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
      const header = {
        cycleId: id,
        backendId: '1',
        side: 'LEFT',
        firstTs,
        nextSeq: 2,
        phases: ['detected'],
      };
      writeFileSync(join(spool, id, 'cycle.json'), JSON.stringify(header));
      writeFileSync(join(spool, id, '1-detected-x-1.png'), Buffer.alloc(600_000));
    }
    await run(make({ spoolMaxMb: 1 }));
    expect(existsSync(join(spool, 'old'))).toBe(false);
    expect(existsSync(join(spool, 'mid'))).toBe(false);
    expect(existsSync(join(spool, 'new'))).toBe(true);
  });

  it('removes half-written files left by a power cut at start (CM-N18)', async () => {
    mkdirSync(join(spool, 'c1'));
    writeFileSync(join(spool, 'c1', '1-detected-x-1.png.part.png'), 'x');
    writeFileSync(join(spool, 'c1', 'cycle.json.tmp'), 'x');
    await make().start();
    expect(readdirSync(join(spool, 'c1'))).toEqual([]);
  });

  it('takes nothing while the clock is clearly wrong (CM-N19)', async () => {
    tail.push(ev('c1', 'detected', { ts: new Date('1970-01-01T00:00:00Z') }));
    now = new Date('1970-01-01T00:00:01Z');
    await run(make());
    expect(grabber.calls).toEqual([]);
    expect(status().problem ?? '').toContain('clock');
  });

  it('survives a spool folder it cannot write, and still commits (CM-N17)', async () => {
    tail.push(ev('c1', 'detected'));
    rmSync(spool, { recursive: true, force: true });
    writeFileSync(spool, 'a file, not a folder');
    const s = make();
    await expect(run(s)).resolves.toBeUndefined();
    expect(grabber.calls).toEqual([]);
    expect(tail.commits).toBe(1);
    expect(logs.some((l) => l.event === 'camera_error')).toBe(true);
    rmSync(spool, { force: true });
    mkdirSync(spool);
  });

  it('size of the files taken is counted in the status', async () => {
    tail.push(ev('c1', 'detected'));
    await run(make());
    expect(status().spoolBytes).toBeGreaterThanOrEqual(4000);
    expect(statSync(join(spool, 'status.json')).isFile()).toBe(true);
  });
});
