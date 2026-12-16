import { describe, expect, it } from 'vitest';
import {
  digestLine,
  dayReport,
  emailMessage,
  localDay,
  visitsCsv,
} from '../../src/checker/report.js';
import type { Orphan, Visit, Verdict } from '../../src/checker/visits.js';

const TZ = 'Asia/Muscat';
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
const orphan = (over: Partial<Orphan> = {}): Orphan => ({
  ts: '2026-12-16T07:00:00.000Z',
  why: 'no_active_cycle',
  vehicleNo: '1543YB',
  weight: '19840',
  backendId: 'db8c',
  ...over,
});
const report = (visits: Visit[], orphans: Orphan[] = [], day = '2026-12-16') =>
  dayReport({ visits, orphans, day, timeZone: TZ, weighbridgeId: 'WB02' });

describe('the day a visit belongs to', () => {
  it('is the site-local day, which ends at local midnight', () => {
    expect(localDay('2026-12-16T19:59:59Z', TZ)).toBe('2026-12-16');
    expect(localDay('2026-12-16T20:00:00Z', TZ)).toBe('2026-12-17');
  });
});

describe('the day report', () => {
  it('counts by result, and keeps only the visits and callbacks of that day', () => {
    const r = report(
      [
        visit({ verdict: 'SAME' }),
        visit({ verdict: 'SAME' }),
        visit({ verdict: 'DIFFERENT', scannedBackendId: '91cf0000-1111' }),
        visit({ verdict: 'NO_EXPECTED_ID', expectedBackendId: null }),
        visit({ verdict: 'NOT_WEIGHED', why: 'position_timeout' }),
        visit({ verdict: 'SAME', startedAt: '2026-12-15T06:30:00Z' }),
      ],
      [orphan(), orphan({ ts: '2026-12-15T07:00:00Z' })],
    );
    expect(r).toMatchObject({
      day: '2026-12-16',
      weighed: 4,
      checked: 3,
      counts: { SAME: 2, DIFFERENT: 1, NO_EXPECTED_ID: 1, NOT_WEIGHED: 1 },
      refused: 1,
    });
    expect(r.different.map((v) => v.scannedBackendId)).toEqual(['91cf0000-1111']);
  });
});

describe('the digest', () => {
  it('says so when nothing was weighed', () => {
    expect(digestLine(report([]))).toBe('WB02 2026-12-16: no trucks weighed.');
  });

  it('is one line: how many differ out of all weighed, with the percentage', () => {
    const line = digestLine(
      report(
        [
          visit({ verdict: 'SAME' }),
          visit({
            verdict: 'DIFFERENT',
            plate: '5840',
            scannedBackendId: '91cf0000-1111',
            expectedBackendId: 'ab24acd3-451b',
          }),
          visit({ verdict: 'NO_EXPECTED_ID' }),
          visit({ verdict: 'NOT_WEIGHED', why: 'left' }),
        ],
        [orphan(), orphan()],
      ),
    );
    expect(line).not.toContain('\n');
    expect(line).toContain(
      'WB02 2026-12-16: 3 trucks weighed. Different: 1 of 3 (33.3%). Same: 1.',
    );
    expect(line).toContain('1 had no expected code.');
    expect(line).toContain('1 not weighed.');
    expect(line).toContain('2 weighings were not matched to a truck.');
    expect(line).toContain('5840 at 10:30 weighed code 91cf0000, expected ab24acd3.');
  });

  it('shows the percentage even for one truck, and 0% when none differ', () => {
    expect(digestLine(report([visit({ verdict: 'SAME' })]))).toContain('Different: 0 of 1 (0.0%).');
  });

  it('uses no word that accuses', () => {
    const line = digestLine(report([visit({ verdict: 'DIFFERENT' })]));
    expect(line).not.toMatch(/fraud|cheat|steal|theft|suspic/i);
  });
});

describe('the email', () => {
  const day = () =>
    report(
      [
        visit({ verdict: 'SAME' }),
        visit({ verdict: 'SAME' }),
        visit({ verdict: 'SAME' }),
        visit({
          verdict: 'DIFFERENT',
          plate: '5840',
          scannedBackendId: '91cf0000-1111',
          expectedBackendId: 'ab24acd3-451b',
        }),
        visit({ verdict: 'NO_EXPECTED_ID' }),
        visit({ verdict: 'NO_SCANNED_ID' }),
        visit({ verdict: 'NOT_WEIGHED', why: 'left' }),
      ],
      [orphan()],
    );

  it('puts the difference count and percentage in the subject', () => {
    expect(emailMessage(day(), 'x').subject).toBe(
      'WB02 2026-12-16: 1 of 6 weighed trucks differ (16.7%)',
    );
    expect(emailMessage(report([]), 'x').subject).toBe('WB02 2026-12-16: no trucks weighed');
  });

  it('lists the totals one per line, then each scan that differs', () => {
    const { text } = emailMessage(day(), 'x');
    expect(text.split('\n')).toEqual(
      expect.arrayContaining([
        'Trucks weighed: 6',
        'Different scan: 1 of 6 (16.7%)',
        'Same scan: 3 of 6 (50.0%)',
        'Could not check: 2 (no expected code 1, no scanned code 1)',
        'Not weighed: 1',
        'Weighings not matched to a truck: 1',
        '- 5840 at 10:30 weighed code 91cf0000, expected ab24acd3',
      ]),
    );
  });

  it('attaches the CSV under a name with the weighbridge and the day', () => {
    expect(emailMessage(day(), 'a,b\n1,2')).toMatchObject({
      attachment: { name: 'WB02-2026-12-16.csv', content: 'a,b\n1,2' },
    });
  });
});

describe('the CSV', () => {
  it('has a header and one row per visit in local time', () => {
    const rows = visitsCsv([visit({ verdict: 'SAME', flags: ['late_pass'] })], TZ).split('\n');
    expect(rows[0]).toBe(
      'day,time,side,plate,result,why,expected_number,expected_code,scanned_code,weight,flags',
    );
    expect(rows[1]).toBe(
      '2026-12-16,10:30,LEFT,3422,SAME,,3422YB,ab24acd3-451b,ab24acd3-451b,19820,late_pass',
    );
  });

  it('quotes a comma and defuses a spreadsheet formula', () => {
    const rows = visitsCsv(
      [visit({ verdict: 'NOT_WEIGHED', why: 'a,b', plate: '=1+1' })],
      TZ,
    ).split('\n');
    expect(rows[1]).toContain(",'=1+1,");
    expect(rows[1]).toContain('"a,b"');
  });
});
