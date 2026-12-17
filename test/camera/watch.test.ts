import { beforeEach, describe, expect, it } from 'vitest';
import { CameraWatch, type WatchDeps } from '../../src/camera/watch.js';
import type { CameraName } from '../../src/camera/shots.js';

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
  (Object.keys(IPS) as CameraName[]).map((c) => [c, { url: urlOf(c) }]),
) as WatchDeps['cameras'];

const MIN = 60_000;
let now: number;
let down: Set<string>;
let sent: string[];
let sendResult: 'ok' | 'failed';
let logs: { event: string; fields: Record<string, unknown> }[];

const make = (o: Partial<WatchDeps> = {}): CameraWatch =>
  new CameraWatch({
    cameras: ALL,
    probe: { up: (url) => Promise.resolve(![...down].some((ip) => url.includes(ip))) },
    notify: {
      send: (text) => {
        sent.push(text);
        return Promise.resolve(sendResult);
      },
    },
    now: () => new Date(now),
    log: (_l, event, fields = {}) => {
      logs.push({ event, fields });
    },
    weighbridgeId: 'WB01',
    downAfterMs: 60_000,
    clearAfterMs: 30_000,
    reminderMs: 30 * MIN,
    maxPerHour: 20,
    missesToRaise: 3,
    ...o,
  });

const tick = async (w: CameraWatch, ms = 30_000): Promise<void> => {
  now += ms;
  await w.check();
  await w.flush();
};

beforeEach(() => {
  now = Date.parse('2026-12-17T10:00:00Z');
  down = new Set();
  sent = [];
  sendResult = 'ok';
  logs = [];
});

describe('CameraWatch', () => {
  it('says nothing while every camera answers', async () => {
    const w = make();
    for (let i = 0; i < 5; i += 1) await tick(w);
    expect(sent).toEqual([]);
    expect(w.problems()).toEqual([]);
  });

  it('one short failure is never a message, a minute of failure is', async () => {
    const w = make();
    await tick(w);
    down.add('172.19.22.2');
    await tick(w);
    expect(sent).toEqual([]);
    expect(w.isDown('lf-l')).toBe(false);
    await tick(w);
    await tick(w);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CHECK: WB01 · LEFT · CAMERA');
    expect(sent[0]).toContain('left-end camera looking left');
    expect(sent[0]).toContain('172.19.22.2');
    expect(sent[0]).toContain('not answering');
    expect(w.isDown('lf-l')).toBe(true);
    expect(w.problems()).toMatchObject([{ camera: 'lf-l', ip: '172.19.22.2', kind: 'silent' }]);
  });

  it('never shows the camera password', async () => {
    const w = make();
    down.add('172.19.22.2');
    for (let i = 0; i < 5; i += 1) await tick(w);
    expect(JSON.stringify([sent, logs, w.problems()])).not.toContain('s3cret');
  });

  it('keeps one message while it stays down, a reminder every 30 minutes, then FIXED after 30 seconds of good answers', async () => {
    const w = make();
    down.add('172.19.22.6');
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(sent).toHaveLength(1);
    await tick(w, 29 * MIN);
    expect(sent).toHaveLength(1);
    await tick(w, 2 * MIN);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatch(/^STILL OPEN 31 min\. CHECK: WB01 · RIGHT · CAMERA/);
    down.clear();
    await tick(w, 10_000);
    expect(sent).toHaveLength(2);
    await tick(w, 30_000);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatch(/^FIXED: WB01 · RIGHT · CAMERA/);
    expect(w.isDown('rt-l')).toBe(false);
    expect(w.problems()).toEqual([]);
  });

  it('a camera that flaps is not cleared too early', async () => {
    const w = make();
    down.add('172.19.22.4');
    for (let i = 0; i < 4; i += 1) await tick(w);
    down.clear();
    await tick(w, 10_000);
    down.add('172.19.22.4');
    await tick(w, 10_000);
    down.clear();
    await tick(w, 10_000);
    await tick(w, 10_000);
    expect(sent).toHaveLength(1);
  });

  it('tells about several cameras in one message (a power cut must not send six)', async () => {
    const w = make();
    ['172.19.22.2', '172.19.22.3', '172.19.22.5'].forEach((ip) => down.add(ip));
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('CHECK: WB01 · BOTH · CAMERAS');
    expect(sent[0]).toContain('3 cameras');
    for (const ip of ['172.19.22.2', '172.19.22.3', '172.19.22.5']) expect(sent[0]).toContain(ip);
    expect(sent[0]).not.toContain('172.19.22.4');
  });

  it('a top camera is not on one side', async () => {
    const w = make();
    down.add('172.19.22.8');
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(sent[0]).toContain('CHECK: WB01 · BOTH · CAMERA |');
    expect(sent[0]).toContain('top camera 2');
  });

  it('three pictures missed in a row raise "no picture" even if the camera answers', async () => {
    const w = make();
    w.recordShot('lf-r', false);
    w.recordShot('lf-r', false);
    await tick(w);
    expect(sent).toEqual([]);
    w.recordShot('lf-r', false);
    await tick(w);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('gave no picture 3 times in a row');
    expect(w.isDown('lf-r')).toBe(false);
    expect(w.problems()).toMatchObject([{ camera: 'lf-r', kind: 'no_picture' }]);
    w.recordShot('lf-r', true);
    await tick(w);
    await tick(w);
    expect(sent.at(-1)).toMatch(/^FIXED/);
  });

  it('a picture that works resets the count of misses', async () => {
    const w = make();
    w.recordShot('lf-r', false);
    w.recordShot('lf-r', false);
    w.recordShot('lf-r', true);
    w.recordShot('lf-r', false);
    await tick(w);
    expect(sent).toEqual([]);
  });

  it('sends nothing but still records when there is no WhatsApp set up', async () => {
    const w = make({ notify: null });
    down.add('172.19.22.2');
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(sent).toEqual([]);
    expect(logs.some((l) => l.event === 'camera_down')).toBe(true);
    expect(w.isDown('lf-l')).toBe(true);
  });

  it('a failed WhatsApp post is logged and changes nothing else', async () => {
    sendResult = 'failed';
    const w = make();
    down.add('172.19.22.2');
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(logs.some((l) => l.event === 'camera_alert_failed')).toBe(true);
    expect(w.isDown('lf-l')).toBe(true);
  });

  it('sends at most 20 messages an hour', async () => {
    const w = make({ reminderMs: 60_000 });
    down.add('172.19.22.2');
    for (let i = 0; i < 70; i += 1) await tick(w, 30_000);
    expect(sent.length).toBeLessThanOrEqual(20);
    expect(logs.some((l) => l.event === 'camera_alert_dropped')).toBe(true);
  });

  it('a probe that throws counts as not answering and never stops the check', async () => {
    const w = make({ probe: { up: () => Promise.reject(new Error('boom')) } });
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(w.isDown('lf-l')).toBe(true);
  });

  it('only looks at the cameras that are set up', async () => {
    const w = make({ cameras: { 'lf-l': { url: urlOf('lf-l') } } });
    down.add('172.19.22.3');
    for (let i = 0; i < 4; i += 1) await tick(w);
    expect(sent).toEqual([]);
  });

  it('uses plain words in every message', async () => {
    const w = make();
    down.add('172.19.22.2');
    for (let i = 0; i < 4; i += 1) await tick(w);
    w.recordShot('rt-r', false);
    w.recordShot('rt-r', false);
    w.recordShot('rt-r', false);
    await tick(w);
    for (const text of sent) {
      expect(text).toMatch(/WHAT: .*\| WHY: .*\| HOW: 1\) /);
      expect(text).not.toMatch(/HTTP|TCP|RTSP|timeout|relay|telnet/i);
    }
  });
});
