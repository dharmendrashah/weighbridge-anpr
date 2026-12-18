import {
  dayRows,
  localTime,
  successLines,
  type DayReport,
  type Row,
  type RowResult,
} from './report.js';
import type { Verdict } from './visits.js';

export interface PageView {
  /** Keep only the scans that differ, or only the trucks ANPR missed. */
  readonly only: 'different' | 'missed' | null;
  readonly prev: string;
  /** Null for today: there is no later day to show. */
  readonly next: string | null;
}

const LABEL: Readonly<Record<RowResult, string>> = {
  SAME: 'Same',
  DIFFERENT: 'Different',
  NO_EXPECTED_ID: 'No expected code',
  NO_SCANNED_ID: 'No scanned code',
  WEIGH_FAILED: 'Failed to weigh',
  NOT_WEIGHED: 'Not weighed',
  OPEN: 'In progress',
  MISSED: 'Missed (ANPR did not detect)',
  NOT_ADMITTED: 'Not admitted (ANPR saw it)',
  NOT_FOUND: 'Backend did not find',
  BACKEND_ERROR: 'Backend gave no answer',
  NO_CYCLE: 'No cycle (cause not recorded)',
  REFUSED: 'Refused callback',
};

const ROW_CLASS: Readonly<Partial<Record<RowResult, string>>> = {
  DIFFERENT: ' differ',
  MISSED: ' miss',
  NOT_ADMITTED: ' notadm',
};

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (value: string | null): string =>
  (value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
const percent = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(1)}%`;
const share = (part: number, whole: number): string =>
  `${String(part)} of ${String(whole)} (${percent(part, whole)})`;

const STYLE = `body{font:15px system-ui,sans-serif;margin:24px;color:#1a1a1a}
h1{font-size:20px;margin:0 0 4px}nav{margin:12px 0}nav a{margin-right:16px}
table{border-collapse:collapse;margin:12px 0}th,td{padding:5px 10px;border-bottom:1px solid #ddd;text-align:left}
th{background:#f3f3f3}.differ td{background:#fff0f0;font-weight:600}.miss td{background:#fff4e0;font-weight:600}.notadm td{background:#fffbe0}
.sum td{border:0;padding:2px 14px 2px 0}.muted{color:#666}`;

const row = (r: Row, timeZone: string): string =>
  `<tr class="row${ROW_CLASS[r.result] ?? ''}"><td>${esc(localTime(r.ts, timeZone))}</td><td>${esc(r.side)}</td><td>${esc(r.plate)}</td><td>${LABEL[r.result]}</td><td>${esc(r.why)}</td><td>${esc(r.expectedNumber)}</td><td>${esc(r.expectedCode)}</td><td>${esc(r.scannedCode)}</td><td>${esc(r.weight)}</td><td>${esc(r.flags.join(' '))}</td></tr>`;

const summary = (r: DayReport): string => {
  const n = (verdict: Verdict): number => r.counts[verdict] ?? 0;
  const different = n('DIFFERENT');
  const lines: [string, string][] = [...successLines(r), ['Trucks weighed', String(r.total)]];
  if (r.total > 0) lines.push(['Handled by the controller', String(r.weighed)]);
  if (r.weighed > 0) {
    lines.push(
      [
        'Different',
        `${String(different)} of ${String(r.weighed)} (${percent(different, r.weighed)})`,
      ],
      ['Same', `${String(n('SAME'))} of ${String(r.weighed)} (${percent(n('SAME'), r.weighed)})`],
    );
  }
  if (r.total > 0) {
    lines.push(
      ['Missed (ANPR did not detect)', share(r.missed.length, r.total)],
      ['Not admitted (ANPR saw it, no cycle started)', share(r.notAdmitted.length, r.total)],
    );
    if (r.notFound.length > 0)
      lines.push(['Backend did not find', share(r.notFound.length, r.total)]);
    if (r.backendErrors.length > 0)
      lines.push(['Backend gave no answer', share(r.backendErrors.length, r.total)]);
  }
  if (r.sensorFaults.length > 0) {
    lines.push(['  of which position sensor fault', String(r.sensorFaults.length)]);
  }
  if (r.unclassified.length > 0) {
    lines.push(['No cycle, cause not recorded', String(r.unclassified.length)]);
  }
  const unchecked = n('NO_EXPECTED_ID') + n('NO_SCANNED_ID');
  if (unchecked > 0) lines.push(['Could not check', String(unchecked)]);
  if (n('WEIGH_FAILED') > 0) lines.push(['Failed to weigh', String(n('WEIGH_FAILED'))]);
  if (n('NOT_WEIGHED') > 0) lines.push(['Not weighed', String(n('NOT_WEIGHED'))]);
  if (r.refused > 0) lines.push(['Other refused callbacks', String(r.refused)]);
  return `<table class="sum">${lines.map(([k, v]) => `<tr><td>${k}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`;
};

const ONLY: Readonly<Record<'different' | 'missed', { result: RowResult; none: string }>> = {
  different: { result: 'DIFFERENT', none: 'No scans differ this day.' },
  missed: { result: 'MISSED', none: 'No missed trucks this day.' },
};

/** One site day as a page. Everything a camera or kiosk sent is escaped. */
export function renderDayPage(r: DayReport, view: PageView): string {
  const all = dayRows(r);
  const filter = view.only === null ? null : ONLY[view.only];
  const rows = filter === null ? all : all.filter((x) => x.result === filter.result);
  const links = [
    `<a href="/?day=${view.prev}">Previous day</a>`,
    ...(view.next === null ? [] : [`<a href="/?day=${view.next}">Next day</a>`]),
    ...(view.only === null
      ? [
          `<a href="/?day=${r.day}&amp;only=different">Differences only</a>`,
          `<a href="/?day=${r.day}&amp;only=missed">Missed only</a>`,
        ]
      : [`<a href="/?day=${r.day}">All trucks</a>`]),
    `<a href="/picture?day=${r.day}">Picture</a>`,
    `<a href="/report.csv?day=${r.day}">Download CSV</a>`,
  ];
  const table =
    rows.length === 0
      ? `<p class="muted">${filter === null || all.length === 0 ? 'No trucks weighed this day.' : filter.none}</p>`
      : `<table><tr><th>Time</th><th>Side</th><th>Plate</th><th>Result</th><th>Why</th><th>Expected number</th><th>Expected code</th><th>Scanned code</th><th>Weight</th><th>Flags</th></tr>${rows.map((x) => row(x, r.timeZone)).join('')}</table>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.weighbridgeId)} ${r.day}</title><style>${STYLE}</style></head><body><h1>${esc(r.weighbridgeId)} weighings, ${r.day}</h1><p class="muted">Site time (${esc(r.timeZone)}). Read only.</p><nav>${links.join('')}</nav>${summary(r)}${table}</body></html>`;
}
