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
  readonly different: readonly Visit[];
  readonly visits: readonly Visit[];
}

/** Below this many checked visits one odd scan moves a percentage too far to be worth showing. */
const MIN_FOR_PERCENT = 20;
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

const localTime = (iso: string, timeZone: string): string =>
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
    refused: input.orphans.filter((o) => localDay(o.ts, timeZone) === day).length,
    different: visits.filter((v) => v.verdict === 'DIFFERENT'),
    visits,
  };
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;
const shortCode = (code: string | null): string => (code === null ? 'none' : code.slice(0, 8));

/** One line, plain words: a WhatsApp template variable cannot hold more. */
export function digestLine(r: DayReport): string {
  const head = `${r.weighbridgeId} ${r.day}:`;
  if (r.weighed === 0 && r.refused === 0 && r.visits.length === 0)
    return `${head} no trucks weighed.`;
  const c = r.counts;
  const same = c.SAME ?? 0;
  const different = c.DIFFERENT ?? 0;
  const parts = [
    `${head} ${plural(r.weighed, 'truck', 'trucks')} weighed, ${String(r.checked)} checked: ${String(same)} same, ${String(different)} does not match${
      r.checked >= MIN_FOR_PERCENT ? ` (${String(Math.round((same / r.checked) * 100))}% same)` : ''
    }.`,
  ];
  if ((c.NO_EXPECTED_ID ?? 0) > 0) parts.push(`${String(c.NO_EXPECTED_ID)} had no expected code.`);
  if ((c.NO_SCANNED_ID ?? 0) > 0) parts.push(`${String(c.NO_SCANNED_ID)} had no scanned code.`);
  if ((c.WEIGH_FAILED ?? 0) > 0) parts.push(`${String(c.WEIGH_FAILED)} failed to weigh.`);
  if ((c.NOT_WEIGHED ?? 0) > 0) parts.push(`${String(c.NOT_WEIGHED)} not weighed.`);
  if (r.refused > 0) {
    parts.push(`${plural(r.refused, 'weighing was', 'weighings were')} not matched to a truck.`);
  }
  for (const v of r.different) {
    parts.push(
      `${v.plate} at ${localTime(v.startedAt, r.timeZone)} weighed code ${shortCode(v.scannedBackendId)}, expected ${shortCode(v.expectedBackendId)}.`,
    );
  }
  return parts.join(' ');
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
