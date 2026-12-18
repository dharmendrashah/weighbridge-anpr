import { describe, expect, it, vi } from 'vitest';
import { createDailyReport, scheduleDailyReport, type DailyDeps } from '../../src/checker/daily.js';
import type { Mail } from '../../src/checker/report.js';

const ledger = [
  { ev: 'service_started', version: '0.11.0' },
  {
    ev: 'cycle_started',
    cycleId: 'c1',
    vehicleNumber: '3422',
    side: 'LEFT',
    expectedBackendId: 'ab24',
  },
  { ev: 'weighment_reported', cycleId: 'c1', outcome: 'pass', scan: 'SAME', backendId: 'ab24' },
  { ev: 'cycle_completed', cycleId: 'c1' },
]
  .map((e, i) =>
    JSON.stringify({ v: 1, seq: i + 1, boot: 'b', ts: '2026-12-15T06:00:00Z', wb: 'WB-T', ...e }),
  )
  .join('\n');

/** Muscat is UTC+4, so 03:00Z is 07:00 there. */
const setup = (nowIso: string, over: Partial<DailyDeps> = {}) => {
  const state = { now: new Date(nowIso), sent: null as string | null, mails: [] as Mail[] };
  const deps: DailyDeps = {
    now: () => state.now,
    at: '07:00',
    timeZone: 'Asia/Muscat',
    weighbridgeId: 'WB-T',
    readText: () => Promise.resolve(ledger),
    lastSent: () => Promise.resolve(state.sent),
    markSent: (day) => {
      state.sent = day;
      return Promise.resolve();
    },
    send: (mail) => {
      state.mails.push(mail);
      return Promise.resolve('ok');
    },
    retryAfterMs: 600_000,
    ...over,
  };
  return { state, daily: createDailyReport(deps) };
};

describe('the daily report', () => {
  it('waits until the time of day', async () => {
    const { state, daily } = setup('2026-12-16T02:59:00Z');
    expect(await daily.tick()).toBe('not_due');
    expect(state.mails).toEqual([]);
  });

  it('sends yesterday once the time has come, and writes down that it did', async () => {
    const { state, daily } = setup('2026-12-16T03:00:00Z');
    expect(await daily.tick()).toBe('sent');
    expect(state.mails).toHaveLength(1);
    expect(state.mails[0]?.subject).toContain('WB-T 2026-12-15');
    expect(state.mails[0]?.attachment.name).toBe('WB-T-2026-12-15.csv');
    expect(state.mails[0]?.html).toContain('WB-T');
    expect(state.mails[0]?.html).toContain('2026-12-15');
    expect(state.sent).toBe('2026-12-15');
  });

  it('names the hours the backend could not be reached', async () => {
    const text = [
      ledger,
      ...[
        { ev: 'backend_unreachable', since: '2026-12-15T07:00:00Z', ts: '2026-12-15T07:01:00Z' },
        { ev: 'backend_reachable', since: '2026-12-15T07:00:00Z', ts: '2026-12-15T09:00:00Z' },
      ].map((e, i) => JSON.stringify({ v: 1, seq: 50 + i, boot: 'b', wb: 'WB-T', ...e })),
    ].join('\n');
    const { state, daily } = setup('2026-12-16T03:00:00Z', {
      readText: () => Promise.resolve(text),
    });
    await daily.tick();
    expect(state.mails[0]?.text).toContain('Backend could not be reached: 11:00 to 13:00');
    expect(state.mails[0]?.html).toContain('Without the hours the backend could not be reached');
  });

  it('does not send the same day twice, even after a restart', async () => {
    const { state, daily } = setup('2026-12-16T05:00:00Z');
    await daily.tick();
    await daily.tick();
    expect(state.mails).toHaveLength(1);
    const again = createDailyReport({
      now: () => state.now,
      at: '07:00',
      timeZone: 'Asia/Muscat',
      weighbridgeId: 'WB-T',
      readText: () => Promise.resolve(ledger),
      lastSent: () => Promise.resolve(state.sent),
      markSent: () => Promise.resolve(),
      send: (mail) => {
        state.mails.push(mail);
        return Promise.resolve('ok');
      },
      retryAfterMs: 1,
    });
    expect(await again.tick()).toBe('not_due');
    expect(state.mails).toHaveLength(1);
  });

  it('sends the next day when the next morning comes', async () => {
    const { state, daily } = setup('2026-12-16T03:00:00Z');
    await daily.tick();
    state.now = new Date('2026-12-17T03:00:00Z');
    expect(await daily.tick()).toBe('sent');
    expect(state.sent).toBe('2026-12-16');
  });

  it('catches up when the service was down at the time', async () => {
    const { state, daily } = setup('2026-12-16T09:30:00Z');
    expect(await daily.tick()).toBe('sent');
    expect(state.sent).toBe('2026-12-15');
  });

  it('a failed send is not written down, and is tried again only after the wait', async () => {
    let accept = false;
    let calls = 0;
    const { state, daily } = setup('2026-12-16T03:00:00Z', {
      send: () => {
        calls += 1;
        return Promise.resolve(accept ? 'ok' : 'failed');
      },
    });
    expect(await daily.tick()).toBe('failed');
    expect(state.sent).toBeNull();
    state.now = new Date('2026-12-16T03:05:00Z');
    expect(await daily.tick()).toBe('waiting');
    expect(calls).toBe(1);
    accept = true;
    state.now = new Date('2026-12-16T03:10:00Z');
    expect(await daily.tick()).toBe('sent');
    expect(state.sent).toBe('2026-12-15');
  });
});

describe('the timer', () => {
  it('ticks every minute until stopped, and never overlaps itself', async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      let release: () => void = () => undefined;
      const stop = scheduleDailyReport(
        {
          tick: () => {
            calls += 1;
            return new Promise<'sent'>((resolve) => {
              release = () => {
                resolve('sent');
              };
            });
          },
        },
        () => undefined,
      );
      await vi.advanceTimersByTimeAsync(180_000);
      expect(calls).toBe(1);
      release();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(2);
      stop();
      release();
      await vi.advanceTimersByTimeAsync(300_000);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a tick that throws is reported, and the next minute still runs', async () => {
    vi.useFakeTimers();
    try {
      const errors: unknown[] = [];
      let calls = 0;
      const stop = scheduleDailyReport(
        {
          tick: () => {
            calls += 1;
            return Promise.reject(new Error('disk'));
          },
        },
        (e) => errors.push(e),
      );
      await vi.advanceTimersByTimeAsync(120_000);
      stop();
      expect(calls).toBe(2);
      expect(errors).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
