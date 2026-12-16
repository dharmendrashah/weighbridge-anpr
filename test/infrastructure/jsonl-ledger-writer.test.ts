import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { JsonlLedgerWriter } from '../../src/infrastructure/ledger/jsonl-ledger-writer.js';

const dir = () => mkdtempSync(join(tmpdir(), 'ledger-'));
const lines = (path: string) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const files = (d: string) => readdirSync(d).sort();
const writer = (
  d: string,
  over: Partial<ConstructorParameters<typeof JsonlLedgerWriter>[0]> = {},
) =>
  new JsonlLedgerWriter({
    dir: d,
    maxBytes: 1_000_000,
    weighbridgeId: 'WB-T',
    retryMs: 20,
    ...over,
  });

describe('the event file', () => {
  it('writes one line per recorded event, with the common fields', async () => {
    const d = dir();
    const w = writer(d, { now: () => new Date('2026-12-16T10:00:00Z') });
    w.record('cycle_started', { cycleId: 'c1', vehicleNumber: '3422' });
    w.record('weighment_reported', { cycleId: 'c1', scan: 'SAME' });
    await w.stop();
    const [a, b] = lines(join(d, 'events.jsonl'));
    expect(a).toMatchObject({
      v: 1,
      seq: 1,
      ts: '2026-12-16T10:00:00.000Z',
      ev: 'cycle_started',
      wb: 'WB-T',
      cycleId: 'c1',
      vehicleNumber: '3422',
    });
    expect(typeof a?.boot).toBe('string');
    expect(b).toMatchObject({ seq: 2, ev: 'weighment_reported', scan: 'SAME', boot: a?.boot });
  });

  it('keeps the ANPR refusals, so the checker can tell a missed truck from one that was not admitted', async () => {
    const d = dir();
    const w = writer(d);
    w.record('admission_rejected', { vehicleNumber: '2614', side: 'LEFT', reason: 'bridge_busy' });
    await w.stop();
    expect(lines(join(d, 'events.jsonl'))[0]).toMatchObject({
      ev: 'admission_rejected',
      vehicleNumber: '2614',
      reason: 'bridge_busy',
    });
  });

  it('ignores events that are not on the list', async () => {
    const d = dir();
    const w = writer(d);
    w.record('led_error', { side: 'LEFT' });
    w.record('service_started', { version: '0.9.0' });
    await w.stop();
    expect(lines(join(d, 'events.jsonl')).map((l) => l.ev)).toEqual(['service_started']);
  });

  it('a field cannot overwrite the common ones', async () => {
    const d = dir();
    const w = writer(d);
    w.record('service_started', { v: 9, seq: 99, ev: 'x', wb: 'other' });
    await w.stop();
    expect(lines(join(d, 'events.jsonl'))[0]).toMatchObject({
      v: 1,
      seq: 1,
      ev: 'service_started',
      wb: 'WB-T',
    });
  });

  it('a later start appends, continues seq and uses a new boot id', async () => {
    const d = dir();
    const first = writer(d);
    first.record('service_started', {});
    await first.stop();
    const second = writer(d);
    second.record('service_started', {});
    await second.stop();
    const [a, b] = lines(join(d, 'events.jsonl'));
    expect(b?.seq).toBe(2);
    expect(b?.boot).not.toBe(a?.boot);
  });

  it('ends a half-written last line before appending', async () => {
    const d = dir();
    writeFileSync(join(d, 'events.jsonl'), '{"v":1,"seq":7,"ev":"boot"}\n{"v":1,"seq":8,"ev":"bo');
    const w = writer(d);
    w.record('service_started', {});
    await w.stop();
    const text = readFileSync(join(d, 'events.jsonl'), 'utf8').split('\n');
    expect(text[1]).toBe('{"v":1,"seq":8,"ev":"bo');
    expect(JSON.parse(text[2] ?? '')).toMatchObject({ seq: 8 });
  });

  it('rotates by rename when the file reaches maxBytes', async () => {
    const d = dir();
    let n = 0;
    const w = writer(d, { maxBytes: 300, now: () => new Date(Date.UTC(2026, 11, 16, 10, 0, n++)) });
    for (let i = 0; i < 6; i++) {
      w.record('service_started', { pad: 'x'.repeat(60) });
      await w.flush();
    }
    await w.stop();
    const names = files(d);
    expect(names).toContain('events.jsonl');
    expect(names.filter((f) => f.startsWith('events-')).length).toBeGreaterThanOrEqual(1);
    const total = names.flatMap((f) => lines(join(d, f)));
    expect(total).toHaveLength(6);
  });

  it('rotates a file left over from an earlier day', async () => {
    const d = dir();
    const old = join(d, 'events.jsonl');
    writeFileSync(old, '{"v":1,"seq":1,"ev":"boot"}\n');
    const yesterday = new Date('2026-12-15T10:00:00Z');
    utimesSync(old, yesterday, yesterday);
    const w = writer(d, { now: () => new Date('2026-12-16T01:00:00Z') });
    w.record('service_started', {});
    await w.stop();
    expect(files(d)).toEqual(['events-20261215T100000Z.jsonl', 'events.jsonl']);
    expect(lines(join(d, 'events.jsonl'))[0]).toMatchObject({ seq: 1 });
  });

  it('a line over 8 KiB keeps its head and says it was cut', async () => {
    const d = dir();
    const w = writer(d);
    w.record('vehicle_pass_received', { body: 'x'.repeat(20_000) });
    await w.stop();
    const [line] = lines(join(d, 'events.jsonl'));
    expect(line).toMatchObject({ ev: 'vehicle_pass_received', trunc: true });
    expect(line).not.toHaveProperty('body');
  });

  it('keeps at most 1000 waiting lines and counts the ones it dropped', async () => {
    const d = dir();
    const w = writer(d);
    for (let i = 0; i < 1006; i++) w.record('service_started', { i });
    expect(w.status()).toMatchObject({ queued: 1000, dropped: 5, ok: true });
    await w.stop();
    const written = lines(join(d, 'events.jsonl'));
    expect(written).toHaveLength(1001);
    expect(written[1]).toMatchObject({ i: 6 });
  });
});

describe('when the disk is not writable', () => {
  it('reports it, drops lines, and recovers by itself', async () => {
    const d = dir();
    const blocked = join(d, 'ledger');
    writeFileSync(blocked, 'a file where the folder should be');
    const w = writer(blocked);
    w.record('service_started', {});
    await w.flush();
    expect(w.status()).toMatchObject({ ok: false, dropped: 1 });
    expect(w.status().lastErrorAt).not.toBeNull();

    w.record('service_started', {});
    expect(w.status().dropped).toBe(2);

    const { rmSync } = await import('node:fs');
    rmSync(blocked);
    mkdirSync(blocked);
    await new Promise((r) => setTimeout(r, 60));
    w.record('service_started', { after: true });
    await w.stop();
    expect(w.status().ok).toBe(true);
    expect(lines(join(blocked, 'events.jsonl'))).toHaveLength(1);
  });
});
