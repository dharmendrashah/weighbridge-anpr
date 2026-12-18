import { describe, expect, it } from 'vitest';
import {
  digestLine,
  dayReport,
  emailMessage,
  localDay,
  reportCsv,
  success,
} from '../../src/checker/report.js';
import type { Orphan, Outage, Visit, Verdict } from '../../src/checker/visits.js';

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
  outcome: 'pass',
  kind: 'REFUSED',
  cause: 'no_active_cycle',
  flags: [],
  ...over,
});
const missed = (over: Partial<Orphan> = {}): Orphan =>
  orphan({ kind: 'MISSED', cause: 'not_detected', vehicleNo: '8570MR', weight: '20220', ...over });
const notAdmitted = (over: Partial<Orphan> = {}): Orphan =>
  orphan({
    kind: 'NOT_ADMITTED',
    cause: 'position_sensor_fault (exit_end_high)',
    vehicleNo: '8474BA',
    ...over,
  });
const report = (
  visits: Visit[],
  orphans: Orphan[] = [],
  day = '2026-12-16',
  outages: Outage[] = [],
) => dayReport({ visits, orphans, outages, day, timeZone: TZ, weighbridgeId: 'WB02' });
const notFound = (over: Partial<Orphan> = {}): Orphan =>
  orphan({ kind: 'NOT_FOUND', cause: 'backend_not_found', vehicleNo: '4411AB', ...over });
const backendError = (over: Partial<Orphan> = {}): Orphan =>
  orphan({ kind: 'BACKEND_ERROR', cause: 'backend_error', vehicleNo: '5522CD', ...over });

describe('the day a visit belongs to', () => {
  it('is the site day, which starts at 06:00 local and ends at 06:00 the next morning', () => {
    expect(localDay('2026-12-16T01:59:59Z', TZ)).toBe('2026-12-15');
    expect(localDay('2026-12-16T02:00:00Z', TZ)).toBe('2026-12-16');
    expect(localDay('2026-12-16T19:59:59Z', TZ)).toBe('2026-12-16');
    expect(localDay('2026-12-17T01:59:59Z', TZ)).toBe('2026-12-16');
    expect(localDay('2026-12-17T02:00:00Z', TZ)).toBe('2026-12-17');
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

  it('counts missed and not admitted trucks, and totals everything the kiosk weighed', () => {
    const r = report(
      [
        visit({ verdict: 'SAME' }),
        visit({ verdict: 'DIFFERENT' }),
        visit({ verdict: 'NOT_WEIGHED' }),
      ],
      [
        missed(),
        notAdmitted(),
        notAdmitted(),
        orphan({ kind: 'NO_CYCLE' }),
        orphan({ outcome: 'failed' }),
      ],
    );
    expect(r.weighed).toBe(2);
    expect(r.missed).toHaveLength(1);
    expect(r.notAdmitted).toHaveLength(2);
    expect(r.unclassified).toHaveLength(1);
    expect(r.refused).toBe(1);
    expect(r.total).toBe(6);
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
      'WB02 2026-12-16: 3 trucks weighed. Different: 1 of 3 handled (33.3%). Same: 1. Missed: 0 of 3 (0.0%). Not admitted: 0 of 3 (0.0%).',
    );
    expect(line).toContain('1 had no expected code.');
    expect(line).toContain('1 not weighed.');
    expect(line).toContain('2 weighings were not matched to a truck.');
    expect(line).toContain('5840 at 10:30 weighed code 91cf0000, expected ab24acd3.');
  });

  it('shows the percentage even for one truck, and 0% when none differ', () => {
    expect(digestLine(report([visit({ verdict: 'SAME' })]))).toContain(
      'Different: 0 of 1 handled (0.0%).',
    );
  });

  it('counts the missed and not admitted trucks in the total, as a share of it', () => {
    const line = digestLine(
      report(
        [visit({ verdict: 'SAME' }), visit({ verdict: 'DIFFERENT' })],
        [missed(), notAdmitted()],
      ),
    );
    expect(line).toContain(
      '4 trucks weighed. Different: 1 of 2 handled (50.0%). Same: 1. Missed: 1 of 4 (25.0%). Not admitted: 1 of 4 (25.0%).',
    );
    expect(line).toContain('8570MR missed at 11:00, weight 20220.');
  });

  it('reports a day with only missed trucks', () => {
    const line = digestLine(report([], [missed()]));
    expect(line).toContain('1 truck weighed.');
    expect(line).toContain('Missed: 1 of 1 (100.0%).');
    expect(line).not.toContain('Different');
  });

  it('says the cause is not known for weighings from before it was recorded', () => {
    expect(digestLine(report([], [orphan({ kind: 'NO_CYCLE' })]))).toContain(
      '1 had no cycle and the cause was not recorded.',
    );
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
      'WB02 2026-12-16: 1 of 6 handled trucks differ (16.7%)',
    );
    const more = report(
      [visit({ verdict: 'SAME' }), visit({ verdict: 'DIFFERENT' })],
      [missed(), missed(), notAdmitted()],
    );
    expect(emailMessage(more, 'x').subject).toBe(
      'WB02 2026-12-16: 1 of 2 handled trucks differ (50.0%), 2 missed, 1 not admitted',
    );
    expect(emailMessage(report([], [missed()]), 'x').subject).toBe(
      'WB02 2026-12-16: 1 truck weighed, 1 missed',
    );
    expect(emailMessage(report([]), 'x').subject).toBe('WB02 2026-12-16: no trucks weighed');
  });

  it('lists the totals one per line, then each scan that differs', () => {
    const { text } = emailMessage(day(), 'x');
    expect(text.split('\n')).toEqual(
      expect.arrayContaining([
        'Trucks weighed: 6',
        'Handled by the controller: 6',
        'Different scan: 1 of 6 handled (16.7%)',
        'Same scan: 3 of 6 handled (50.0%)',
        'Missed (ANPR did not detect the truck): 0 of 6 (0.0%)',
        'Not admitted (ANPR saw the truck, no cycle was started): 0 of 6 (0.0%)',
        'Could not check: 2 (no expected code 1, no scanned code 1)',
        'Not weighed: 1',
        'Other weighings not matched to a truck: 1',
        '- 5840 at 10:30 weighed code 91cf0000, expected ab24acd3',
      ]),
    );
  });

  it('says how many not admitted trucks were a position sensor fault', () => {
    const r = report([], [notAdmitted(), notAdmitted({ cause: 'waiting_turn' })]);
    expect(r.sensorFaults).toHaveLength(1);
    const { text } = emailMessage(r, 'x');
    expect(text).toContain('of which position sensor fault: 1');
    expect(digestLine(r)).toContain('1 not admitted because of a position sensor fault.');
    expect(
      emailMessage(report([], [notAdmitted({ cause: 'waiting_turn' })]), 'x').text,
    ).not.toContain('position sensor fault');
  });

  it('lists each missed and not admitted truck with the weight and the cause', () => {
    const { text } = emailMessage(
      report([visit({ verdict: 'SAME' })], [missed(), notAdmitted()]),
      'x',
    );
    expect(text).toContain('Trucks weighed: 3');
    expect(text).toContain('Missed (ANPR did not detect the truck): 1 of 3 (33.3%)');
    expect(text).toContain('- 8570MR at 11:00, weight 20220');
    expect(text).toContain(
      '- 8474BA at 11:00, weight 19840, ANPR saw it, refused: position_sensor_fault (exit_end_high)',
    );
  });

  it('attaches the CSV under a name with the weighbridge and the day', () => {
    expect(emailMessage(day(), 'a,b\n1,2')).toMatchObject({
      attachment: { name: 'WB02-2026-12-16.csv', content: 'a,b\n1,2' },
    });
  });
});

describe('the CSV', () => {
  const csv = (visits: Visit[], orphans: Orphan[] = []) =>
    reportCsv(report(visits, orphans)).split('\n');

  it('has a header and one row per visit in local time', () => {
    const rows = csv([visit({ verdict: 'SAME', flags: ['late_pass'] })]);
    expect(rows[0]).toBe(
      'day,time,side,plate,result,why,expected_number,expected_code,scanned_code,weight,flags',
    );
    expect(rows[1]).toBe(
      '2026-12-16,10:30,LEFT,3422,SAME,,3422YB,ab24acd3-451b,ab24acd3-451b,19820,late_pass',
    );
  });

  it('adds a row for each weighing with no cycle, in time order with the visits', () => {
    const rows = csv(
      [visit({ verdict: 'SAME' })],
      [
        missed({ ts: '2026-12-16T05:00:00.000Z', backendId: '731e' }),
        notAdmitted({ ts: '2026-12-16T07:00:00.000Z', flags: ['duplicate'] }),
        orphan({ ts: '2026-12-16T08:00:00.000Z' }),
      ],
    );
    expect(rows).toHaveLength(5);
    expect(rows[1]).toBe('2026-12-16,09:00,,8570MR,MISSED,not_detected,,,731e,20220,');
    expect(rows[2]).toBe(
      '2026-12-16,10:30,LEFT,3422,SAME,,3422YB,ab24acd3-451b,ab24acd3-451b,19820,',
    );
    expect(rows[3]).toBe(
      '2026-12-16,11:00,,8474BA,NOT_ADMITTED,position_sensor_fault (exit_end_high),,,db8c,19840,duplicate',
    );
    expect(rows[4]).toContain(',REFUSED,no_active_cycle,');
  });

  it('writes NO_CYCLE for a weighing from before sightings were recorded', () => {
    expect(csv([], [orphan({ kind: 'NO_CYCLE' })])[1]).toContain(',NO_CYCLE,no_active_cycle,');
  });

  it('quotes a comma and defuses a spreadsheet formula', () => {
    const rows = csv([visit({ verdict: 'NOT_WEIGHED', why: 'a,b', plate: '=1+1' })]);
    expect(rows[1]).toContain(",'=1+1,");
    expect(rows[1]).toContain('"a,b"');
  });
});

describe('trucks the backend did not confirm', () => {
  it('are their own groups, and count in the total', () => {
    const r = report(
      [visit({ verdict: 'SAME' })],
      [missed(), notFound(), notFound(), backendError()],
    );
    expect(r.notFound).toHaveLength(2);
    expect(r.backendErrors).toHaveLength(1);
    expect(r.missed).toHaveLength(1);
    expect(r.total).toBe(5);
  });

  it('are named in the digest, the email and the CSV', () => {
    const r = report([visit({ verdict: 'SAME' })], [notFound(), backendError()]);
    expect(digestLine(r)).toContain('Backend did not find: 1 of 3 (33.3%).');
    expect(digestLine(r)).toContain('Backend gave no answer: 1 of 3 (33.3%).');
    const mail = emailMessage(r, 'x');
    expect(mail.text).toContain('Backend did not find the truck: 1 of 3 (33.3%)');
    expect(mail.text).toContain('Backend gave no answer: 1 of 3 (33.3%)');
    expect(mail.text).toContain('Backend did not find:\n- 4411AB at 11:00');
    expect(reportCsv(r)).toContain('NOT_FOUND,backend_not_found');
    expect(reportCsv(r)).toContain('BACKEND_ERROR,backend_error');
  });
});

describe('backend outage hours', () => {
  const outage: Outage = { from: '2026-12-16T07:00:00Z', to: '2026-12-16T09:00:00Z' };
  const at = (hhmm: string) => `2026-12-16T${hhmm}:00Z`;

  it('keeps the outages that touch the day, and leaves the others out', () => {
    const before: Outage = { from: '2026-12-14T07:00:00Z', to: '2026-12-14T09:00:00Z' };
    const overnight: Outage = { from: '2026-12-15T21:00:00Z', to: '2026-12-16T03:00:00Z' };
    expect(report([], [], '2026-12-16', [before, outage, overnight]).outages).toEqual([
      outage,
      overnight,
    ]);
  });

  it('gives the success score twice: for every truck, and without the outage hours', () => {
    const r = report(
      [
        visit({ verdict: 'SAME', startedAt: at('06:00') }),
        visit({ verdict: 'SAME', startedAt: at('06:30') }),
        visit({ verdict: 'NOT_WEIGHED', startedAt: at('07:30') }),
      ],
      [missed({ ts: at('07:45') }), missed({ ts: at('10:00') }), orphan({ outcome: 'failed' })],
      '2026-12-16',
      [outage],
    );
    expect(success(r)).toEqual({
      good: 2,
      total: 5,
      outageTrucks: 2,
      goodOutside: 2,
      totalOutside: 3,
    });
  });

  it('counts a truck weighed up to five minutes after the outage ended', () => {
    const r = report([], [missed({ ts: at('09:05') }), missed({ ts: at('09:06') })], '2026-12-16', [
      outage,
    ]);
    expect(success(r).outageTrucks).toBe(1);
  });

  it('an outage still going covers everything after it began', () => {
    const r = report([], [missed({ ts: at('15:00') })], '2026-12-16', [
      { from: at('07:00'), to: null },
    ]);
    expect(success(r).outageTrucks).toBe(1);
  });

  it('is said in the email with the hours, and in the digest', () => {
    const r = report(
      [visit({ verdict: 'SAME', startedAt: at('06:00') })],
      [missed({ ts: at('08:00') })],
      '2026-12-16',
      [outage],
    );
    const mail = emailMessage(r, 'x');
    expect(mail.text).toContain('Success: 1 of 2 trucks (50%)');
    expect(mail.text).toContain(
      'Without the hours the backend could not be reached: 1 of 1 (100%)',
    );
    expect(mail.text).toContain('Backend could not be reached: 11:00 to 13:00');
    expect(digestLine(r)).toContain('Backend could not be reached 11:00 to 13:00.');
  });

  it('says nothing about outages when there were none', () => {
    const r = report([visit({ verdict: 'SAME' })]);
    expect(emailMessage(r, 'x').text).not.toContain('reached');
    expect(digestLine(r)).not.toContain('reached');
  });
});
