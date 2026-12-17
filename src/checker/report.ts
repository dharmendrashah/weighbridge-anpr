import { SENSOR_FAULT, type Orphan, type OrphanKind, type Verdict, type Visit } from './visits.js';

export interface DayReport {
  readonly day: string;
  readonly weighbridgeId: string;
  readonly timeZone: string;
  /** Visits that were weighed: any pass, whether or not it could be checked. */
  readonly weighed: number;
  /** Weighed visits where both codes were present: SAME and DIFFERENT. */
  readonly checked: number;
  readonly counts: Readonly<Partial<Record<Verdict, number>>>;
  /** Kiosk weighings with no cycle where ANPR sent no plate for that truck. */
  readonly missed: readonly Orphan[];
  /** Kiosk weighings with no cycle where ANPR sent the plate and no cycle was started. */
  readonly notAdmitted: readonly Orphan[];
  /** The not admitted trucks that were refused because of a sensor reading. */
  readonly sensorFaults: readonly Orphan[];
  /** Kiosk weighings with no cycle from before the cause was recorded. */
  readonly unclassified: readonly Orphan[];
  /** Other callbacks the controller refused: failed weighings and trucks that had a cycle. */
  readonly refused: number;
  /** Every callback with no visit, for the rows. */
  readonly unmatched: readonly Orphan[];
  /** Everything the kiosk weighed: handled, missed, not admitted and unclassified. */
  readonly total: number;
  readonly different: readonly Visit[];
  readonly visits: readonly Visit[];
}

const WEIGHED: readonly Verdict[] = ['SAME', 'DIFFERENT', 'NO_EXPECTED_ID', 'NO_SCANNED_ID'];

const part = (iso: string, timeZone: string, type: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', ...options })
    .formatToParts(new Date(iso))
    .find((p) => p.type === type)?.value ?? '';

/** The site day starts at this local hour and ends at the same hour the next morning. */
export const DAY_STARTS_AT_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;

/** The site day, `YYYY-MM-DD`: the date at which it started, at 06:00 local. */
export function localDay(iso: string, timeZone: string): string {
  const shifted = new Date(Date.parse(iso) - DAY_STARTS_AT_HOUR * HOUR_MS).toISOString();
  const get = (type: string) =>
    part(shifted, timeZone, type, { year: 'numeric', month: '2-digit', day: '2-digit' });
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
  const ofKind = (kind: OrphanKind): Orphan[] => unmatched.filter((o) => o.kind === kind);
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
    missed: ofKind('MISSED'),
    notAdmitted: ofKind('NOT_ADMITTED'),
    sensorFaults: ofKind('NOT_ADMITTED').filter((o) => o.cause.startsWith(SENSOR_FAULT)),
    unclassified: ofKind('NO_CYCLE'),
    refused: ofKind('REFUSED').length,
    unmatched,
    total:
      count(WEIGHED) +
      ofKind('MISSED').length +
      ofKind('NOT_ADMITTED').length +
      ofKind('NO_CYCLE').length,
    different: visits.filter((v) => v.verdict === 'DIFFERENT'),
    visits,
  };
}

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;
const shortCode = (code: string | null): string => (code === null ? 'none' : code.slice(0, 8));
const percent = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(1)}%`;
const count = (r: DayReport, verdict: Verdict): number => r.counts[verdict] ?? 0;
const share = (part: number, whole: number): string =>
  `${String(part)} of ${String(whole)} (${percent(part, whole)})`;

const differentLine = (v: Visit, timeZone: string): string =>
  `${v.plate} at ${localTime(v.startedAt, timeZone)} weighed code ${shortCode(v.scannedBackendId)}, expected ${shortCode(v.expectedBackendId)}`;

const orphanLine = (o: Orphan, timeZone: string): string =>
  `${o.vehicleNo ?? 'no number'} at ${localTime(o.ts, timeZone)}, weight ${o.weight ?? 'none'}${o.flags.includes('duplicate') ? ', repeat of an earlier weighing' : ''}`;

const isEmpty = (r: DayReport): boolean => r.visits.length === 0 && r.unmatched.length === 0;

/** One line, plain words: a WhatsApp template variable cannot hold more. */
export function digestLine(r: DayReport): string {
  const head = `${r.weighbridgeId} ${r.day}:`;
  if (isEmpty(r)) return `${head} no trucks weighed.`;
  const parts = [`${head} ${plural(r.total, 'truck', 'trucks')} weighed.`];
  if (r.weighed > 0) {
    parts.push(
      `Different: ${String(count(r, 'DIFFERENT'))} of ${String(r.weighed)} handled (${percent(count(r, 'DIFFERENT'), r.weighed)}).`,
      `Same: ${String(count(r, 'SAME'))}.`,
    );
  }
  if (r.total > 0) {
    parts.push(
      `Missed: ${share(r.missed.length, r.total)}.`,
      `Not admitted: ${share(r.notAdmitted.length, r.total)}.`,
    );
  }
  if (r.sensorFaults.length > 0) {
    parts.push(`${String(r.sensorFaults.length)} not admitted because of a position sensor fault.`);
  }
  if (count(r, 'NO_EXPECTED_ID') > 0)
    parts.push(`${String(count(r, 'NO_EXPECTED_ID'))} had no expected code.`);
  if (count(r, 'NO_SCANNED_ID') > 0)
    parts.push(`${String(count(r, 'NO_SCANNED_ID'))} had no scanned code.`);
  if (count(r, 'WEIGH_FAILED') > 0)
    parts.push(`${String(count(r, 'WEIGH_FAILED'))} failed to weigh.`);
  if (count(r, 'NOT_WEIGHED') > 0) parts.push(`${String(count(r, 'NOT_WEIGHED'))} not weighed.`);
  if (r.unclassified.length > 0) {
    parts.push(`${String(r.unclassified.length)} had no cycle and the cause was not recorded.`);
  }
  if (r.refused > 0) {
    parts.push(`${plural(r.refused, 'weighing was', 'weighings were')} not matched to a truck.`);
  }
  for (const v of r.different) parts.push(`${differentLine(v, r.timeZone)}.`);
  for (const o of r.missed)
    parts.push(
      `${o.vehicleNo ?? 'No number'} missed at ${localTime(o.ts, r.timeZone)}, weight ${o.weight ?? 'none'}.`,
    );
  return parts.join(' ');
}

export interface Mail {
  readonly subject: string;
  readonly text: string;
  readonly attachment: { readonly name: string; readonly content: string };
  /** The same day as a picture, for mail programs that show HTML. */
  readonly html?: string;
}

/** The day as an email: the totals one per line, then each truck that needs a look, and the CSV. */
export function emailMessage(r: DayReport, csv: string): Mail {
  const attachment = { name: `${r.weighbridgeId}-${r.day}.csv`, content: csv };
  const head = `${r.weighbridgeId} ${r.day}`;
  if (isEmpty(r))
    return { subject: `${head}: no trucks weighed`, text: 'No trucks weighed.', attachment };

  const different = count(r, 'DIFFERENT');
  const lines = [head, '', `Trucks weighed: ${String(r.total)}`];
  let subject = `${head}: ${plural(r.total, 'truck', 'trucks')} weighed`;
  if (r.total > 0) lines.push(`Handled by the controller: ${String(r.weighed)}`);
  if (r.weighed > 0) {
    subject = `${head}: ${String(different)} of ${String(r.weighed)} handled trucks differ (${percent(different, r.weighed)})`;
    const same = count(r, 'SAME');
    lines.push(
      `Different scan: ${String(different)} of ${String(r.weighed)} handled (${percent(different, r.weighed)})`,
      `Same scan: ${String(same)} of ${String(r.weighed)} handled (${percent(same, r.weighed)})`,
    );
  }
  if (r.total > 0) {
    lines.push(
      `Missed (ANPR did not detect the truck): ${share(r.missed.length, r.total)}`,
      `Not admitted (ANPR saw the truck, no cycle was started): ${share(r.notAdmitted.length, r.total)}`,
    );
  }
  if (r.sensorFaults.length > 0) {
    lines.push(`  of which position sensor fault: ${String(r.sensorFaults.length)}`);
  }
  if (r.missed.length > 0) subject += `, ${String(r.missed.length)} missed`;
  if (r.notAdmitted.length > 0) subject += `, ${String(r.notAdmitted.length)} not admitted`;
  if (r.unclassified.length > 0) {
    lines.push(
      `No cycle, cause not recorded (before ANPR sightings were kept): ${String(r.unclassified.length)}`,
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
  if (r.refused > 0) lines.push(`Other weighings not matched to a truck: ${String(r.refused)}`);
  if (r.different.length > 0) {
    lines.push('', 'Scans that differ:');
    for (const v of r.different) lines.push(`- ${differentLine(v, r.timeZone)}`);
  }
  if (r.missed.length > 0) {
    lines.push('', 'Missed trucks:');
    for (const o of r.missed) lines.push(`- ${orphanLine(o, r.timeZone)}`);
  }
  if (r.notAdmitted.length > 0) {
    lines.push('', 'Not admitted trucks:');
    for (const o of r.notAdmitted) {
      lines.push(`- ${orphanLine(o, r.timeZone)}, ANPR saw it, refused: ${o.cause}`);
    }
  }
  lines.push('', 'Every truck of the day is in the attached CSV.');
  return { subject, text: lines.join('\n'), attachment };
}

export type RowResult = Verdict | OrphanKind;

/** One line of the day: a truck with a cycle, or a kiosk weighing with none. */
export interface Row {
  readonly ts: string;
  readonly side: string;
  readonly plate: string;
  readonly result: RowResult;
  readonly why: string | null;
  readonly expectedNumber: string | null;
  readonly expectedCode: string | null;
  readonly scannedCode: string | null;
  readonly weight: string | null;
  readonly flags: readonly string[];
}

/** The day in time order, for the page and the CSV. */
export function dayRows(r: DayReport): Row[] {
  const fromVisits = r.visits.map((v): Row => ({
    ts: v.startedAt,
    side: v.side,
    plate: v.plate,
    result: v.verdict,
    why: v.why,
    expectedNumber: v.expectedVehicleNumber,
    expectedCode: v.expectedBackendId,
    scannedCode: v.scannedBackendId,
    weight: v.weight,
    flags: v.flags,
  }));
  const fromOrphans = r.unmatched.map((o): Row => ({
    ts: o.ts,
    side: '',
    plate: o.vehicleNo ?? '',
    result: o.kind,
    why: o.cause,
    expectedNumber: null,
    expectedCode: null,
    scannedCode: o.backendId,
    weight: o.weight,
    flags: o.flags,
  }));
  return [...fromVisits, ...fromOrphans].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
}

const COLUMNS =
  'day,time,side,plate,result,why,expected_number,expected_code,scanned_code,weight,flags';

/** A field that starts with `=`, `+`, `-` or `@` would run as a formula in a spreadsheet. */
const cell = (value: string | null): string => {
  const text = value ?? '';
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function reportCsv(r: DayReport): string {
  const rows = dayRows(r).map((row) =>
    [
      localDay(row.ts, r.timeZone),
      localTime(row.ts, r.timeZone),
      row.side,
      row.plate,
      row.result,
      row.why,
      row.expectedNumber,
      row.expectedCode,
      row.scannedCode,
      row.weight,
      row.flags.join(' '),
    ]
      .map(cell)
      .join(','),
  );
  return [COLUMNS, ...rows].join('\n');
}
