import { buildDay, parseEvents } from './visits.js';
import { dayPicture } from './picture.js';
import { dayReport, emailMessage, localDay, reportCsv, type Mail } from './report.js';

export interface DailyDeps {
  readonly now: () => Date;
  /** `HH:MM` on the site clock. */
  readonly at: string;
  readonly timeZone: string;
  readonly weighbridgeId: string;
  readonly readText: () => Promise<string>;
  /** The last day that was sent, or null. */
  readonly lastSent: () => Promise<string | null>;
  readonly markSent: (day: string) => Promise<void>;
  readonly send: (mail: Mail) => Promise<'ok' | 'failed'>;
  readonly retryAfterMs: number;
}

export type DailyResult = 'not_due' | 'waiting' | 'sent' | 'failed';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The mail for one site day, built from the event files. */
export async function dayMail(
  d: Pick<DailyDeps, 'readText' | 'timeZone' | 'weighbridgeId'> & { readonly clock?: Date },
  day: string,
): Promise<Mail> {
  const { visits, orphans, outages } = buildDay(parseEvents(await d.readText()).events);
  const report = dayReport({
    visits,
    orphans,
    outages,
    day,
    timeZone: d.timeZone,
    weighbridgeId: d.weighbridgeId,
  });
  return { ...emailMessage(report, reportCsv(report)), html: dayPicture(report, d.clock ?? null) };
}

const localClock = (date: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);

/**
 * Each morning, after `at`, sends the day that just ended. The day is written down only once the
 * mail is accepted, so a restart never repeats it and a missed morning is made up when the service
 * is next up. A failed send waits `retryAfterMs` before the next try.
 */
export function createDailyReport(d: DailyDeps): { tick: () => Promise<DailyResult> } {
  let retryAt = 0;
  return {
    async tick(): Promise<DailyResult> {
      const now = d.now();
      if (localClock(now, d.timeZone) < d.at) return 'not_due';
      const day = localDay(new Date(now.getTime() - DAY_MS).toISOString(), d.timeZone);
      if ((await d.lastSent()) === day) return 'not_due';
      if (now.getTime() < retryAt) return 'waiting';
      if ((await d.send(await dayMail({ ...d, clock: now }, day))) === 'ok') {
        await d.markSent(day);
        return 'sent';
      }
      retryAt = now.getTime() + d.retryAfterMs;
      return 'failed';
    },
  };
}

/** Ticks every minute. A tick still running is not started again. Returns the stop function. */
export function scheduleDailyReport(
  daily: { tick: () => Promise<DailyResult> },
  onError: (error: unknown) => void,
  everyMs = 60_000,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    daily
      .tick()
      .catch(onError)
      .finally(() => {
        running = false;
      });
  }, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
