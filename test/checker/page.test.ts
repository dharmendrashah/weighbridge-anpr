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
};
const page = (
  visits: Visit[],
  over: { only?: boolean; next?: string | null } = {},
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
      only: over.only ?? false,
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
    expect(html.match(/<tr class="row/g)).toHaveLength(4);
    expect(html).toContain('10:30');
    expect(html).toContain('3422YB');
    expect(html).toContain('91cf0000-1111');
  });

  it('only=different keeps just the scans that differ', () => {
    const html = page(mixed(), { only: true });
    expect(html.match(/<tr class="row/g)).toHaveLength(1);
    expect(html).toContain('5840');
    expect(html).not.toContain('>1111<');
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
