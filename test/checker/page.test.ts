import { describe, expect, it } from 'vitest';
import { dayReport } from '../../src/checker/report.js';
import { renderDayPage } from '../../src/checker/page.js';
import type { Orphan, Verdict, Visit } from '../../src/checker/visits.js';

const visit = (over: Partial<Visit> & { verdict: Verdict }): Visit => ({
  cycleId: 'c',
  startedAt: '2026-12-16T06:30:00.000Z',
  side: 'LEFT',
  plate: '3422',
  expectedBackendId: 'ab24acd3-451b',
  expectedVehicleNumber: '3422YB',
  why: null,
  scannedBackendId: 'ab24acd3-451b',
  weight: '19820',
  flags: [],
  ...over,
});
const orphan: Orphan = {
  ts: '2026-12-16T07:00:00.000Z',
  why: 'no_active_cycle',
  vehicleNo: '1543YB',
  weight: '19840',
  backendId: 'db8c',
  outcome: 'pass',
  kind: 'REFUSED',
  cause: 'no_active_cycle',
  flags: [],
};
const page = (
  visits: Visit[],
  over: { only?: 'different' | 'missed' | null; next?: string | null } = {},
  orphans = [orphan],
) =>
  renderDayPage(
    dayReport({
      visits,
      orphans,
      day: '2026-12-16',
      timeZone: 'Asia/Muscat',
      weighbridgeId: 'WB02',
    }),
    {
      only: over.only ?? null,
      prev: '2026-12-15',
      next: over.next === undefined ? null : over.next,
    },
  );

const mixed = () => [
  visit({ verdict: 'SAME' }),
  visit({ verdict: 'SAME', plate: '1111' }),
  visit({ verdict: 'SAME', plate: '2222' }),
  visit({ verdict: 'DIFFERENT', plate: '5840', scannedBackendId: '91cf0000-1111' }),
];

describe('the day page', () => {
  it('shows the weighbridge, the day, and the difference count and percentage', () => {
    const html = page(mixed());
    expect(html).toContain('WB02');
    expect(html).toContain('2026-12-16');
    expect(html).toContain('Different');
    expect(html).toContain('1 of 4');
    expect(html).toContain('25.0%');
  });

  it('has one row per truck with the codes, in local time', () => {
    const html = page(mixed());
    expect(html.match(/<tr class="row/g)).toHaveLength(5);
    expect(html).toContain('10:30');
    expect(html).toContain('3422YB');
    expect(html).toContain('91cf0000-1111');
  });

  it('only=different keeps just the scans that differ', () => {
    const html = page(mixed(), { only: 'different' });
    expect(html.match(/<tr class="row/g)).toHaveLength(1);
    expect(html).toContain('5840');
    expect(html).not.toContain('>1111<');
  });

  const gone = () => [
    { ...orphan, kind: 'MISSED' as const, cause: 'not_detected', vehicleNo: '8570MR' },
    {
      ...orphan,
      kind: 'NOT_ADMITTED' as const,
      cause: 'position_sensor_fault (exit_end_high)',
      vehicleNo: '8474BA',
    },
  ];

  it('shows missed and not admitted trucks as rows, and as metrics of the total', () => {
    const html = page(mixed(), {}, gone());
    expect(html).toContain('Missed');
    expect(html).toContain('1 of 6');
    expect(html).toContain('16.7%');
    expect(html).toContain('Not admitted');
    expect(html).toContain('8570MR');
    expect(html).toContain('not_detected');
    expect(html).toContain('8474BA');
    expect(html).toContain('position_sensor_fault (exit_end_high)');
    expect(html).toContain('of which position sensor fault');
    expect(html.match(/<tr class="row miss/g)).toHaveLength(1);
  });

  it('keeps Different as a share of the handled trucks', () => {
    const html = page(mixed(), {}, gone());
    expect(html).toContain('1 of 4');
    expect(html).toContain('25.0%');
  });

  it('only=missed keeps just the missed trucks', () => {
    const html = page(mixed(), { only: 'missed' }, gone());
    expect(html.match(/<tr class="row/g)).toHaveLength(1);
    expect(html).toContain('8570MR');
    expect(html).not.toContain('8474BA');
    expect(html).toContain('href="/?day=2026-12-16"');
  });

  it('links to the picture of the same day', () => {
    expect(page(mixed())).toContain('href="/picture?day=2026-12-16"');
  });

  it('links to the missed filter', () => {
    expect(page(mixed())).toContain('href="/?day=2026-12-16&amp;only=missed"');
  });

  it('says when nothing was missed under the missed filter', () => {
    expect(page(mixed(), { only: 'missed' }, [])).toContain('No missed trucks this day.');
  });

  it('lists the weighings that matched no truck', () => {
    const html = page(mixed());
    expect(html).toContain('1543YB');
    expect(html).toContain('no_active_cycle');
  });

  it('says so when there is nothing', () => {
    expect(page([], {}, [])).toContain('No trucks weighed');
  });

  it('links to the day before, to the next day only when there is one, and to the CSV', () => {
    const html = page(mixed());
    expect(html).toContain('href="/?day=2026-12-15"');
    expect(html).not.toContain('Next day');
    expect(page(mixed(), { next: '2026-12-17' })).toContain('href="/?day=2026-12-17"');
    expect(html).toContain('href="/report.csv?day=2026-12-16"');
  });

  it('escapes anything the camera or kiosk sent', () => {
    const html = page([visit({ verdict: 'SAME', plate: '<script>alert(1)</script>' })]);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('the day page, backend groups and outage hours', () => {
  const backendOrphan = (kind: Orphan['kind'], cause: string): Orphan => ({
    ...orphan,
    kind,
    cause,
    vehicleNo: '4411AB',
  });
  const render = (orphans: Orphan[], outages = [] as { from: string; to: string | null }[]) =>
    renderDayPage(
      dayReport({
        visits: [visit({ verdict: 'SAME' })],
        orphans,
        outages,
        day: '2026-12-16',
        timeZone: 'Asia/Muscat',
        weighbridgeId: 'WB02',
      }),
      { only: null, prev: '2026-12-15', next: null },
    );

  it('shows the backend groups as metrics and as rows', () => {
    const html = render([
      backendOrphan('NOT_FOUND', 'backend_not_found'),
      backendOrphan('BACKEND_ERROR', 'backend_error'),
    ]);
    expect(html).toContain('Backend did not find');
    expect(html).toContain('Backend gave no answer');
    expect(html).toContain('1 of 3 (33.3%)');
    expect(html).toContain('<td>backend_not_found</td>');
  });

  it('gives both success numbers and the outage hours', () => {
    const html = render(
      [{ ...orphan, kind: 'MISSED', cause: 'not_detected' }],
      [{ from: '2026-12-16T06:50:00Z', to: '2026-12-16T08:00:00Z' }],
    );
    expect(html).toContain('Success');
    expect(html).toContain('1 of 2 trucks (50%)');
    expect(html).toContain('Without the hours the backend could not be reached');
    expect(html).toContain('1 of 1 (100%)');
    expect(html).toContain('10:50 to 12:00');
  });

  it('shows no outage lines when there was none', () => {
    expect(render([])).not.toContain('could not be reached');
  });
});
