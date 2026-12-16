import { localTime, type DayReport } from './report.js';
import type { Verdict, Visit } from './visits.js';

export interface PageView {
  /** Show only the scans that differ. */
  readonly only: boolean;
  readonly prev: string;
  /** Null for today: there is no later day to show. */
  readonly next: string | null;
}

const LABEL: Readonly<Record<Verdict, string>> = {
  SAME: 'Same',
  DIFFERENT: 'Different',
  NO_EXPECTED_ID: 'No expected code',
  NO_SCANNED_ID: 'No scanned code',
  WEIGH_FAILED: 'Failed to weigh',
  NOT_WEIGHED: 'Not weighed',
  OPEN: 'In progress',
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

const STYLE = `body{font:15px system-ui,sans-serif;margin:24px;color:#1a1a1a}
h1{font-size:20px;margin:0 0 4px}nav{margin:12px 0}nav a{margin-right:16px}
table{border-collapse:collapse;margin:12px 0}th,td{padding:5px 10px;border-bottom:1px solid #ddd;text-align:left}
th{background:#f3f3f3}.differ td{background:#fff0f0;font-weight:600}
.sum td{border:0;padding:2px 14px 2px 0}.muted{color:#666}`;

const row = (v: Visit, timeZone: string): string =>
  `<tr class="row${v.verdict === 'DIFFERENT' ? ' differ' : ''}"><td>${esc(localTime(v.startedAt, timeZone))}</td><td>${esc(v.side)}</td><td>${esc(v.plate)}</td><td>${LABEL[v.verdict]}</td><td>${esc(v.why)}</td><td>${esc(v.expectedVehicleNumber)}</td><td>${esc(v.expectedBackendId)}</td><td>${esc(v.scannedBackendId)}</td><td>${esc(v.weight)}</td><td>${esc(v.flags.join(' '))}</td></tr>`;

const summary = (r: DayReport): string => {
  const n = (verdict: Verdict): number => r.counts[verdict] ?? 0;
  const different = n('DIFFERENT');
  const lines: [string, string][] = [['Trucks weighed', String(r.weighed)]];
  if (r.weighed > 0) {
    lines.push(
      [
        'Different',
        `${String(different)} of ${String(r.weighed)} (${percent(different, r.weighed)})`,
      ],
      ['Same', `${String(n('SAME'))} of ${String(r.weighed)} (${percent(n('SAME'), r.weighed)})`],
    );
  }
  const unchecked = n('NO_EXPECTED_ID') + n('NO_SCANNED_ID');
  if (unchecked > 0) lines.push(['Could not check', String(unchecked)]);
  if (n('WEIGH_FAILED') > 0) lines.push(['Failed to weigh', String(n('WEIGH_FAILED'))]);
  if (n('NOT_WEIGHED') > 0) lines.push(['Not weighed', String(n('NOT_WEIGHED'))]);
  if (r.refused > 0) lines.push(['Weighings matched to no truck', String(r.refused)]);
  return `<table class="sum">${lines.map(([k, v]) => `<tr><td>${k}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`;
};

/** One site day as a page. Everything a camera or kiosk sent is escaped. */
export function renderDayPage(r: DayReport, view: PageView): string {
  const visits = view.only ? r.visits.filter((v) => v.verdict === 'DIFFERENT') : r.visits;
  const links = [
    `<a href="/?day=${view.prev}">Previous day</a>`,
    ...(view.next === null ? [] : [`<a href="/?day=${view.next}">Next day</a>`]),
    view.only
      ? `<a href="/?day=${r.day}">All trucks</a>`
      : `<a href="/?day=${r.day}&amp;only=different">Differences only</a>`,
    `<a href="/report.csv?day=${r.day}">Download CSV</a>`,
  ];
  const table =
    visits.length === 0
      ? `<p class="muted">${r.visits.length === 0 ? 'No trucks weighed this day.' : 'No scans differ this day.'}</p>`
      : `<table><tr><th>Time</th><th>Side</th><th>Plate</th><th>Result</th><th>Why</th><th>Expected number</th><th>Expected code</th><th>Scanned code</th><th>Weight</th><th>Flags</th></tr>${visits.map((v) => row(v, r.timeZone)).join('')}</table>`;
  const unmatched =
    r.unmatched.length === 0
      ? ''
      : `<h2>Weighings matched to no truck</h2><table><tr><th>Time</th><th>Plate</th><th>Weight</th><th>Scanned code</th><th>Why</th></tr>${r.unmatched
          .map(
            (o) =>
              `<tr><td>${esc(localTime(o.ts, r.timeZone))}</td><td>${esc(o.vehicleNo)}</td><td>${esc(o.weight)}</td><td>${esc(o.backendId)}</td><td>${esc(o.why)}</td></tr>`,
          )
          .join('')}</table>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.weighbridgeId)} ${r.day}</title><style>${STYLE}</style></head><body><h1>${esc(r.weighbridgeId)} weighings, ${r.day}</h1><p class="muted">Site time (${esc(r.timeZone)}). Read only.</p><nav>${links.join('')}</nav>${summary(r)}${table}${unmatched}</body></html>`;
}
