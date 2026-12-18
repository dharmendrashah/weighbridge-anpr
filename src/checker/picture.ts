import {
  DAY_STARTS_AT_HOUR,
  dayRows,
  localDay,
  localTime,
  outageHours,
  success,
  type DayReport,
  type RowResult,
} from './report.js';

/** Plain words, a colour and a face for each kind of truck. */
const KINDS: readonly { result: RowResult; label: string; colour: string }[] = [
  { result: 'SAME', label: 'Great', colour: '#2eaa57' },
  { result: 'DIFFERENT', label: 'Mixed up', colour: '#e5484d' },
  { result: 'MISSED', label: 'Missed', colour: '#f08a24' },
  { result: 'NOT_FOUND', label: 'Backend did not find', colour: '#d9534f' },
  { result: 'BACKEND_ERROR', label: 'Backend gave no answer', colour: '#8e6bbf' },
  { result: 'NOT_ADMITTED', label: 'Told to wait', colour: '#e8b923' },
  { result: 'NOT_WEIGHED', label: 'Left early', colour: '#9aa7b2' },
  { result: 'WEIGH_FAILED', label: 'Scale failed', colour: '#b05fd0' },
  { result: 'NO_EXPECTED_ID', label: 'Could not check', colour: '#4f8fd6' },
  { result: 'NO_SCANNED_ID', label: 'Could not check', colour: '#4f8fd6' },
  { result: 'NO_CYCLE', label: "Don't know", colour: '#6b7a89' },
  { result: 'OPEN', label: 'Still going', colour: '#9aa7b2' },
];

export interface PictureView {
  readonly prev: string;
  /** Null for today: there is no later day to show. */
  readonly next: string | null;
}

/**
 * The site day in the order it happens, from 06:00 to 06:00. `from` and `to` are hours since the
 * day started. Night is the evening and the early morning of the next calendar day.
 */
const WINDOWS = [
  { name: '☀️ Daytime (6 am to 6 pm)', from: 0, to: 12, night: false },
  { name: '🌙 Evening (6 pm to 12 am)', from: 12, to: 18, night: true },
  { name: '🌙 Early morning (12 am to 6 am)', from: 18, to: 24, night: true },
] as const;
/** Fewer trucks than this in a part of the day is too little to compare it with the other. */
const ENOUGH_TO_COMPARE = 10;
/** The gap, in percentage points, that is worth saying out loud. */
const BIG_GAP = 15;

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const esc = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;
const rate = (good: number, total: number): number => Math.round((100 * good) / total);
const face = (p: number): string => (p >= 80 ? '😀' : p >= 60 ? '🙂' : p >= 40 ? '😐' : '😟');
const stars = (p: number): string => {
  const n = Math.round(p / 20);
  return '⭐'.repeat(n) + '☆'.repeat(5 - n);
};

const FONT = "font-family:'Trebuchet MS','Comic Sans MS',Arial,sans-serif;";
const card = (inner: string): string =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:20px;margin:0 0 16px;border-bottom:5px solid #c9e3f5"><tr><td style="padding:18px 22px;${FONT}color:#243;font-size:17px">${inner}</td></tr></table>`;
const heading = (text: string): string =>
  `<div style="font-size:24px;font-weight:bold;margin:0 0 6px">${text}</div>`;
const note = (text: string): string =>
  `<div style="background:#fff8d6;border-radius:14px;padding:10px 14px;margin-top:12px;font-size:16px">${text}</div>`;

/** Whole hours since the site day started, 0 to 23. */
const hoursIntoDay = (ts: string, timeZone: string): number =>
  (Number.parseInt(localTime(ts, timeZone).slice(0, 2), 10) - DAY_STARTS_AT_HOUR + 24) % 24;

/** One weighbridge, one site day, as a picture a child could read. Email-safe: tables and inline styles only. */
export function dayPicture(r: DayReport, now: Date | null = null): string {
  const rows = dayRows(r).filter((x) => x.result !== 'REFUSED');
  const wrap = (inner: string): string =>
    `<div style="background:#eaf6ff;padding:20px;${FONT}"><div style="max-width:640px;margin:0 auto"><div style="text-align:center;font-size:30px;font-weight:bold;color:#243;margin:4px 0">⚖️ ${esc(r.weighbridgeId)}: how did our truck helper do? ⚖️</div><div style="text-align:center;font-size:18px;color:#243;margin-bottom:18px">${esc(r.day)}, 6 am to 6 am the next morning, every truck that drove onto the big scale</div>${inner}</div></div>`;
  if (rows.length === 0) return wrap(card(`${heading('😴 Quiet day')}No trucks were weighed.`));

  const total = rows.length;
  const byLabel = new Map<string, number>();
  for (const x of rows) {
    const label = KINDS.find((k) => k.result === x.result)?.label ?? x.result;
    byLabel.set(label, (byLabel.get(label) ?? 0) + 1);
  }
  const good = byLabel.get('Great') ?? 0;
  const p = rate(good, total);
  const s = success(r);
  const outside =
    r.outages.length === 0 || s.totalOutside === 0
      ? ''
      : `<div style="margin-top:10px;font-size:18px">Without the hours the backend could not be reached (${esc(outageHours(r).join(', '))}): <b>${String(rate(s.goodOutside, s.totalOutside))}%</b> (${String(s.goodOutside)} of ${plural(s.totalOutside, 'truck', 'trucks')})</div>`;
  const wellTrucks = Math.round((10 * good) / total);

  const score = card(
    `${heading('⭐ Success score')}Out of every 10 trucks, how many went perfectly?<div style="text-align:center"><div style="font-size:70px;line-height:1.1">${face(p)}</div><div style="font-size:52px;font-weight:bold;color:${p >= 60 ? '#2eaa57' : '#e5884d'}">${String(p)}%</div><div style="font-size:22px">${stars(p)}</div><div style="font-size:28px;margin:6px 0">${'🚛'.repeat(wellTrucks)}${'🚧'.repeat(10 - wellTrucks)}</div><div><b>${String(good)} of ${plural(total, 'truck', 'trucks')} went great</b></div>${outside}</div>${note('🚛 = went well &nbsp; 🚧 = had a problem. Each little picture is 1 out of 10 trucks.')}`,
  );

  const labels = [...new Map(KINDS.map((k) => [k.label, k])).values()].filter((k) =>
    byLabel.has(k.label),
  );
  const cells = labels
    .map((k) => {
      const n = byLabel.get(k.label) ?? 0;
      return `<td width="${((100 * n) / total).toFixed(2)}%" align="center" style="background:${k.colour};color:#ffffff;font-weight:bold;font-size:16px;padding:9px 0">${String(n)}</td>`;
    })
    .join('');
  const legend = labels
    .map(
      (k) =>
        `<span style="white-space:nowrap;margin-right:14px"><span style="color:${k.colour}">●</span> ${esc(k.label)}: <b>${String(byLabel.get(k.label) ?? 0)}</b></span>`,
    )
    .join(' ');
  const groups = card(
    `${heading('🎨 What happened to every truck?')}Each colour is a group of trucks. The bigger the colour, the more trucks.<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:10px 0"><tr>${cells}</tr></table><div style="line-height:1.9">${legend}</div>`,
  );

  const hourNow = now === null ? null : hoursIntoDay(now.toISOString(), r.timeZone);
  const isToday = now !== null && localDay(now.toISOString(), r.timeZone) === r.day;
  const started = (from: number): boolean =>
    now === null ||
    r.day < localDay(now.toISOString(), r.timeZone) ||
    (isToday && (hourNow ?? 0) >= from);
  const over = (to: number): boolean =>
    now === null ||
    r.day < localDay(now.toISOString(), r.timeZone) ||
    (isToday && (hourNow ?? 0) >= to);
  const parts = WINDOWS.map((w) => {
    const inside = rows.filter((x) => {
      const h = hoursIntoDay(x.ts, r.timeZone);
      return h >= w.from && h < w.to;
    });
    return {
      ...w,
      rows: inside,
      good: inside.filter((x) => x.result === 'SAME').length,
      started: started(w.from),
      over: over(w.to),
    };
  });
  const sideRows = parts
    .map((s) => {
      const label = `<td style="padding:6px 0;width:42%">${s.name}</td>`;
      if (!s.started) return `<tr>${label}<td style="color:#6b7a89">not started yet</td></tr>`;
      if (s.rows.length === 0) return `<tr>${label}<td style="color:#6b7a89">no trucks</td></tr>`;
      const sp = rate(s.good, s.rows.length);
      return `<tr>${label}<td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="background:#eef3f7;border-radius:14px"><table role="presentation" width="${String(Math.max(sp, 12))}%" cellpadding="0" cellspacing="0"><tr><td align="center" style="background:${sp >= 60 ? '#2eaa57' : '#f08a24'};color:#ffffff;font-weight:bold;border-radius:14px;padding:6px 0">${String(sp)}%</td></tr></table></td></tr></table><div style="font-size:14px;color:#456">${String(s.good)} of ${String(s.rows.length)} great${s.over ? '' : ' so far'}</div></td></tr>`;
    })
    .join('');
  const dayOver = parts.every((s) => s.over);
  const sum = (night: boolean) => {
    const own = parts.filter((s) => s.night === night);
    return {
      total: own.reduce((n, s) => n + s.rows.length, 0),
      good: own.reduce((n, s) => n + s.good, 0),
    };
  };
  const night = sum(true);
  const day = sum(false);
  const comparable = dayOver && night.total >= ENOUGH_TO_COMPARE && day.total >= ENOUGH_TO_COMPARE;
  let verdict = dayOver
    ? 'There were too few trucks in one part of the day to say if night and day are different. We need more days.'
    : 'Today is not over yet, so night and day cannot be compared fairly. Look again tomorrow.';
  if (comparable) {
    const gap = rate(day.good, day.total) - rate(night.good, night.total);
    verdict =
      gap >= BIG_GAP
        ? 'The helper did worse at night.'
        : -gap >= BIG_GAP
          ? 'The helper did worse in the day.'
          : 'Night and day were about the same.';
  }
  const nightDay = card(
    `${heading('🌙 Night or ☀️ day?')}Does the helper do worse in the dark? Night is the early morning and the evening.<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px">${sideRows}</table>${note(esc(comparable ? verdict : `⚠️ ${verdict}`))}`,
  );

  const problems = labels.filter((k) => k.label !== 'Great');
  const top = Math.max(0, ...problems.map((k) => byLabel.get(k.label) ?? 0));
  const worst = problems.filter((k) => (byLabel.get(k.label) ?? 0) === top);
  const sensor = r.sensorFaults.length;
  const story: string[] = [
    `✅ ${String(good)} of ${plural(total, 'truck', 'trucks')} went perfectly (${String(p)}%).`,
  ];
  if (top === 0) story.push('🎉 No problems today.');
  else {
    story.push(
      worst.length === 1
        ? `🔎 The most common problem was ${worst[0]?.label ?? ''} (${plural(top, 'truck', 'trucks')}).`
        : `🔎 The most common problems were ${worst.map((k) => k.label).join(' and ')} (${String(top)} each).`,
    );
  }
  if (sensor > 0) {
    story.push(
      `🔧 ${plural(sensor, 'truck was', 'trucks were')} told to wait because of a position sensor fault.`,
    );
  }
  if (comparable) story.push(`🌙☀️ ${verdict}`);
  const short = card(`${heading('🎓 The short story')}${story.map(esc).join('<br>')}`);

  const meaning = card(
    `${heading('📖 What do the colours mean?')}🟢 <b>Great.</b> The right truck was weighed.<br>🔴 <b>Mixed up.</b> The scale weighed a different truck than the camera thought.<br>🟠 <b>Missed.</b> The camera never saw the truck, but it drove on anyway.<br>🟥 <b>Backend did not find.</b> The camera read the plate, but the backend knew no such truck.<br>🟣 <b>Backend gave no answer.</b> The camera read the plate, but the backend did not reply.<br>🟡 <b>Told to wait.</b> The camera saw it, but the helper said not yet (a broken sensor, or the bridge was busy).<br>⚪ <b>Left early.</b> The truck drove away before it was weighed.<br>🔘 <b>Don't know.</b> From before we started keeping notes.`,
  );
  return wrap([score, groups, nightDay, short, meaning].join(''));
}

const PAGE_STYLE =
  'body{margin:0;background:#eaf6ff}nav{padding:12px 20px;font:15px system-ui,sans-serif}nav a{margin-right:16px}';

/** The picture as a page of its own, with the links the table page has. */
export function renderPicturePage(
  r: DayReport,
  view: PictureView,
  now: Date | null = null,
): string {
  const links = [
    `<a href="/picture?day=${view.prev}">Previous day</a>`,
    ...(view.next === null ? [] : [`<a href="/picture?day=${view.next}">Next day</a>`]),
    `<a href="/?day=${r.day}">Table of trucks</a>`,
    `<a href="/report.csv?day=${r.day}">Download CSV</a>`,
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(r.weighbridgeId)} ${r.day}</title><style>${PAGE_STYLE}</style></head><body><nav>${links.join('')}</nav>${dayPicture(r, now)}</body></html>`;
}
