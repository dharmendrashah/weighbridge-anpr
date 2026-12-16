import { describe, expect, it } from 'vitest';
import { parseArgs, runChecker } from '../../src/checker/run.js';

const NOW = new Date('2026-12-16T12:00:00Z');
const ledger = [
  { ev: 'service_started', version: '0.9.0' },
  {
    ev: 'cycle_started',
    cycleId: 'c1',
    vehicleNumber: '3422',
    side: 'LEFT',
    expectedBackendId: 'ab24',
    expectedVehicleNumber: '3422YB',
    plateCheck: 'digits',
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
]
  .map((e, i) =>
    JSON.stringify({ v: 1, seq: i + 1, boot: 'b', ts: '2026-12-16T06:00:00Z', wb: 'WB-T', ...e }),
  )
  .join('\n');

const run = async (
  argv: string[],
  over: { send?: ((t: string) => Promise<'ok' | 'failed'>) | null } = {},
) => {
  const out: string[] = [];
  const sent: string[] = [];
  const code = await runChecker(parseArgs(argv), {
    readText: () => Promise.resolve(ledger),
    now: NOW,
    timeZone: 'Asia/Muscat',
    weighbridgeId: 'WB-T',
    send:
      over.send === undefined ? (t) => (sent.push(t), Promise.resolve('ok' as const)) : over.send,
    print: (s) => out.push(s),
  });
  return { code, out: out.join('\n'), sent };
};

describe('arguments', () => {
  it('default to today, no csv, no send', () => {
    expect(parseArgs([])).toEqual({ day: 'today', csv: false, send: false });
  });
  it('take a day, --csv and --send', () => {
    expect(parseArgs(['--day', '2026-12-15', '--csv', '--send'])).toEqual({
      day: '2026-12-15',
      csv: true,
      send: true,
    });
  });
  it.each([['--day'], ['--day', 'monday'], ['--wat']])('refuse %s', (...argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});

describe('the checker', () => {
  it('prints the day digest', async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      'WB-T 2026-12-16: 1 truck weighed, 1 checked: 1 same, 0 does not match.',
    );
  });

  it('yesterday is the site day before today', async () => {
    const r = await run(['--day', 'yesterday']);
    expect(r.out).toContain('WB-T 2026-12-15: no trucks weighed.');
  });

  it('prints a CSV of the day', async () => {
    const r = await run(['--csv']);
    expect(r.out.split('\n')[1]).toBe('2026-12-16,10:00,LEFT,3422,SAME,,3422YB,ab24,ab24,1,');
  });

  it('--send sends the digest line and prints it', async () => {
    const r = await run(['--send']);
    expect(r.sent).toEqual([expect.stringContaining('1 truck weighed')]);
    expect(r.code).toBe(0);
  });

  it('--send fails loudly when it cannot send, or has nowhere to send', async () => {
    expect((await run(['--send'], { send: () => Promise.resolve('failed') })).code).toBe(1);
    const none = await run(['--send'], { send: null });
    expect(none.code).toBe(1);
    expect(none.out).toContain('watchman.whatsapp');
  });
});
