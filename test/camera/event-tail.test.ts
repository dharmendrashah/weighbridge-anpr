import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventTail } from '../../src/camera/event-tail.js';

const NOW = new Date('2026-12-17T10:00:00.000Z');
let root: string;
let dir: string;
let cursor: string;

const line = (cycleId: string, phase = 'detected', ts = NOW, extra: object = {}): string =>
  JSON.stringify({
    v: 1,
    seq: 1,
    boot: 'b',
    ts: ts.toISOString(),
    ev: 'cycle_phase',
    wb: 'wb1',
    phase,
    cycleId,
    side: 'LEFT',
    backendId: '12345',
    ...extra,
  }) + '\n';

const tail = (now = NOW): EventTail => new EventTail(dir, cursor, () => now);
const ids = async (t: EventTail): Promise<string[]> => {
  const b = await t.poll();
  await b.commit();
  return b.events.map((e) => `${e.cycleId}:${e.phase}`);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tail-'));
  dir = join(root, 'ledger');
  cursor = join(root, 'cursor.json');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('EventTail', () => {
  it('waits when the ledger folder or file does not exist yet (CM-P11)', async () => {
    expect(await ids(tail())).toEqual([]);
    expect(await ids(tail())).toEqual([]);
  });

  it('reads cycle_phase lines and skips other events and bad lines', async () => {
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'events.jsonl'),
      line('c1') +
        '{"ev":"cycle_started","ts":"2026-12-17T10:00:00Z"}\n' +
        'not json\n' +
        line('c2', 'bogus') +
        line('c3', 'entering') +
        line('c4', 'detected', NOW, { side: 'UP' }),
    );
    expect(await ids(tail())).toEqual(['c1:detected', 'c3:entering']);
  });

  it('reads a line only when it is complete, then reads it once', async () => {
    mkdirSync(dir);
    const file = join(dir, 'events.jsonl');
    const whole = line('c1');
    writeFileSync(file, whole.slice(0, 40));
    const t = tail();
    expect(await ids(t)).toEqual([]);
    appendFileSync(file, whole.slice(40));
    expect(await ids(t)).toEqual(['c1:detected']);
    expect(await ids(t)).toEqual([]);
  });

  it('gives the same events again until they are committed, and a new tail resumes after a commit', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'events.jsonl'), line('c1') + line('c2'));
    const first = await tail().poll();
    expect(first.events).toHaveLength(2);
    const again = await tail().poll();
    expect(again.events).toHaveLength(2);
    await again.commit();
    appendFileSync(join(dir, 'events.jsonl'), line('c3'));
    expect(await ids(tail())).toEqual(['c3:detected']);
  });

  it('on first start ignores events older than two minutes (CM-N25)', async () => {
    mkdirSync(dir);
    const old = new Date(NOW.getTime() - 121_000);
    const recent = new Date(NOW.getTime() - 60_000);
    writeFileSync(
      join(dir, 'events.jsonl'),
      line('old', 'detected', old) + line('new', 'detected', recent),
    );
    expect(await ids(tail())).toEqual(['new:detected']);
  });

  it('after a restart with a cursor, takes old events it has not read', async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'events.jsonl'), line('c1'));
    await ids(tail());
    const old = new Date(NOW.getTime() - 3_600_000);
    appendFileSync(join(dir, 'events.jsonl'), line('c2', 'detected', old));
    expect(await ids(tail())).toEqual(['c2:detected']);
  });

  it('follows a rotation: loses none, repeats none (CM-P10)', async () => {
    mkdirSync(dir);
    const file = join(dir, 'events.jsonl');
    writeFileSync(file, line('c1'));
    const t = tail();
    expect(await ids(t)).toEqual(['c1:detected']);
    appendFileSync(file, line('c2'));
    renameSync(file, join(dir, 'events-20261217T100000Z.jsonl'));
    writeFileSync(file, line('c3'));
    expect(await ids(t)).toEqual(['c2:detected', 'c3:detected']);
    expect(await ids(t)).toEqual([]);
    appendFileSync(file, line('c4'));
    expect(await ids(tail())).toEqual(['c4:detected']);
  });

  it('carries backendId, side and lateOf, with null for a missing id', async () => {
    mkdirSync(dir);
    writeFileSync(
      join(dir, 'events.jsonl'),
      line('c1', 'weighed', NOW, { backendId: null, lateOf: 'c0' }),
    );
    const b = await tail().poll();
    expect(b.events[0]).toMatchObject({
      cycleId: 'c1',
      phase: 'weighed',
      side: 'LEFT',
      backendId: null,
      lateOf: 'c0',
    });
    expect(b.events[0]?.ts.toISOString()).toBe(NOW.toISOString());
  });

  it('starts again from the top if the file is shorter than the cursor', async () => {
    mkdirSync(dir);
    const file = join(dir, 'events.jsonl');
    writeFileSync(file, line('c1') + line('c2'));
    await ids(tail());
    writeFileSync(file, line('c9'));
    expect(await ids(tail())).toEqual(['c9:detected']);
  });
});
