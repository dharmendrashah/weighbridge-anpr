import type { Orphan, Verdict, Visit } from './visits.js';

export interface DayReport {
  readonly day: string;
  readonly weighbridgeId: string;
  readonly timeZone: string;
  /** Visits that were weighed: any pass, whether or not it could be checked. */
  readonly weighed: number;
  /** Weighed visits where both codes were present: SAME and DIFFERENT. */
  readonly checked: number;
  readonly counts: Readonly<Partial<Record<Verdict, number>>>;
  /** Callbacks the controller refused with no visit to put them in. */
  readonly refused: number;
  /** Those callbacks, for the page. */
  readonly unmatched: readonly Orphan[];
  readonly different: readonly Visit[];
  readonly visits: readonly Visit[];
}

const WEIGHED: readonly Verdict[] = ['SAME', 'DIFFERENT', 'NO_EXPECTED_ID', 'NO_SCANNED_ID'];

const part = (iso: string, timeZone: string, type: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', ...options })
    .formatToParts(new Date(iso))
    .find((p) => p.type === type)?.value ?? '';

/** The site-local date, `YYYY-MM-DD`. The day ends at local midnight. */
export function localDay(iso: string, timeZone: string): string {
  const get = (type: string) =>
    part(iso, timeZone, type, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const localTime = (iso: string, timeZone: string): string =>
  `${part(iso, timeZone, 'hour', { hour: '2-digit', minute: '2-digit' })}:${part(iso, timeZone, 'minute', { hour: '2-digit', minute: '2-digit' })}`;

export function dayReport(input: {
  readonly visits: readonly Visit[];
  readonly orphans: readonly Orphan[];
  readonly day: string;
  readonly timeZone: string;
  readonly weighbridgeId: string;
}): DayReport {
  const { timeZone, day } = input;
  const visits = input.visits.filter((v) => localDay(v.startedAt, timeZone) === day);
  const unmatched = input.orphans.filter((o) => localDay(o.ts, timeZone) === day);
  const counts: Partial<Record<Verdict, number>> = {};
  for (const v of visits) counts[v.verdict] = (counts[v.verdict] ?? 0) + 1;
  const count = (list: readonly Verdict[]) => list.reduce((sum, k) => sum + (counts[k] ?? 0), 0);
  return {
    day,
    weighbridgeId: input.weighbridgeId,
    timeZone,
    weighed: count(WEIGHED),
    checked: count(['SAME', 'DIFFERENT']),
    counts,
    refused: unmatched.length,
    unmatched,
    different: visits.filter((v) => v.verdict === 'DIFFERENT'),
    visits,
  };
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;
const shortCode = (code: string | null): string => (code === null ? 'none' : code.slice(0, 8));
const percent = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(1)}%`;
const count = (r: DayReport, verdict: Verdict): number => r.counts[verdict] ?? 0;

const differentLine = (v: Visit, timeZone: string): string =>
  `${v.plate} at ${localTime(v.startedAt, timeZone)} weighed code ${shortCode(v.scannedBackendId)}, expected ${shortCode(v.expectedBackendId)}`;

const isEmpty = (r: DayReport): boolean => r.visits.length === 0 && r.refused === 0;

/** One line, plain words: a WhatsApp template variable cannot hold more. */
export function digestLine(r: DayReport): string {
  const head = `${r.weighbridgeId} ${r.day}:`;
  if (isEmpty(r)) return `${head} no trucks weighed.`;
  const parts = [`${head} ${plural(r.weighed, 'truck', 'trucks')} weighed.`];
  if (r.weighed > 0) {
    parts.push(
      `Different: ${String(count(r, 'DIFFERENT'))} of ${String(r.weighed)} (${percent(count(r, 'DIFFERENT'), r.weighed)}).`,
      `Same: ${String(count(r, 'SAME'))}.`,
    );
  }
  if (count(r, 'NO_EXPECTED_ID') > 0)
    parts.push(`${String(count(r, 'NO_EXPECTED_ID'))} had no expected code.`);
  if (count(r, 'NO_SCANNED_ID') > 0)
    parts.push(`${String(count(r, 'NO_SCANNED_ID'))} had no scanned code.`);
  if (count(r, 'WEIGH_FAILED') > 0)
    parts.push(`${String(count(r, 'WEIGH_FAILED'))} failed to weigh.`);
  if (count(r, 'NOT_WEIGHED') > 0) parts.push(`${String(count(r, 'NOT_WEIGHED'))} not weighed.`);
  if (r.refused > 0) {
    parts.push(`${plural(r.refused, 'weighing was', 'weighings were')} not matched to a truck.`);
  }
  for (const v of r.different) parts.push(`${differentLine(v, r.timeZone)}.`);
  return parts.join(' ');
}

export interface Mail {
  readonly subject: string;
  readonly text: string;
  readonly attachment: { readonly name: string; readonly content: string };
}

/** The day as an email: the totals one per line, then each scan that differs, and the CSV. */
export function emailMessage(r: DayReport, csv: string): Mail {
  const attachment = { name: `${r.weighbridgeId}-${r.day}.csv`, content: csv };
  const head = `${r.weighbridgeId} ${r.day}`;
  if (isEmpty(r))
    return { subject: `${head}: no trucks weighed`, text: 'No trucks weighed.', attachment };

  const different = count(r, 'DIFFERENT');
  const lines = [head, '', `Trucks weighed: ${String(r.weighed)}`];
  let subject = `${head}: ${plural(r.weighed, 'truck', 'trucks')} weighed`;
  if (r.weighed > 0) {
    subject = `${head}: ${String(different)} of ${String(r.weighed)} weighed trucks differ (${percent(different, r.weighed)})`;
    const same = count(r, 'SAME');
    lines.push(
      `Different scan: ${String(different)} of ${String(r.weighed)} (${percent(different, r.weighed)})`,
      `Same scan: ${String(same)} of ${String(r.weighed)} (${percent(same, r.weighed)})`,
    );
  }
  const noExpected = count(r, 'NO_EXPECTED_ID');
  const noScanned = count(r, 'NO_SCANNED_ID');
  if (noExpected + noScanned > 0) {
    lines.push(
      `Could not check: ${String(noExpected + noScanned)} (no expected code ${String(noExpected)}, no scanned code ${String(noScanned)})`,
    );
  }
  if (count(r, 'WEIGH_FAILED') > 0)
    lines.push(`Failed to weigh: ${String(count(r, 'WEIGH_FAILED'))}`);
  if (count(r, 'NOT_WEIGHED') > 0) lines.push(`Not weighed: ${String(count(r, 'NOT_WEIGHED'))}`);
  if (r.refused > 0) lines.push(`Weighings not matched to a truck: ${String(r.refused)}`);
  if (r.different.length > 0) {
    lines.push('', 'Scans that differ:');
    for (const v of r.different) lines.push(`- ${differentLine(v, r.timeZone)}`);
  }
  lines.push('', 'Every truck of the day is in the attached CSV.');
  return { subject, text: lines.join('\n'), attachment };
}

const COLUMNS =
  'day,time,side,plate,result,why,expected_number,expected_code,scanned_code,weight,flags';

/** A field that starts with `=`, `+`, `-` or `@` would run as a formula in a spreadsheet. */
const cell = (value: string | null): string => {
  const text = value ?? '';
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function visitsCsv(visits: readonly Visit[], timeZone: string): string {
  const rows = visits.map((v) =>
    [
      localDay(v.startedAt, timeZone),
      localTime(v.startedAt, timeZone),
      v.side,
      v.plate,
      v.verdict,
      v.why,
      v.expectedVehicleNumber,
      v.expectedBackendId,
      v.scannedBackendId,
      v.weight,
      v.flags.join(' '),
    ]
      .map(cell)
      .join(','),
  );
  return [COLUMNS, ...rows].join('\n');
}
