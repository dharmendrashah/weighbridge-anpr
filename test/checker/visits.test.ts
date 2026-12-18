import { describe, expect, it } from 'vitest';
import { buildDay, parseEvents } from '../../src/checker/visits.js';

let n = 0;
const line = (
  ev: string,
  fields: Record<string, unknown> = {},
  ts = '2026-12-16T10:00:00.000Z',
  boot = 'b1',
) => JSON.stringify({ v: 1, seq: ++n, boot, ts, ev, wb: 'WB-T', ...fields });
const start = (cycleId: string, fields: Record<string, unknown> = {}, ts?: string) =>
  line(
    'cycle_started',
    {
      cycleId,
      vehicleNumber: '3422',
      side: 'LEFT',
      expectedBackendId: 'ab24',
      expectedVehicleNumber: '3422YB',
      plateCheck: 'digits',
      ...fields,
    },
    ts,
  );
const build = (...lines: string[]) => buildDay(parseEvents(lines.join('\n') + '\n').events);

describe('reading the event file', () => {
  it('skips a damaged line, an unknown version and an unknown shape, and counts them', () => {
    const text = [
      'not json',
      JSON.stringify({ v: 2, ev: 'x', ts: '2026-12-16T10:00:00Z' }),
      JSON.stringify({ v: 1, ev: 5 }),
      line('service_started', { version: '0.9.0' }),
      '',
    ].join('\n');
    const parsed = parseEvents(text);
    expect(parsed.events.map((e) => e.ev)).toEqual(['service_started']);
    expect(parsed.skipped).toBe(3);
  });
});

describe('one visit per cycle', () => {
  it('a pass the controller checked is SAME', () => {
    const { visits } = build(
      start('c1'),
      line('weighment_reported', {
        cycleId: 'c1',
        outcome: 'pass',
        scan: 'SAME',
        backendId: 'ab24',
        weight: '19820',
      }),
      line('cycle_completed', { cycleId: 'c1' }),
    );
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({
      cycleId: 'c1',
      plate: '3422',
      side: 'LEFT',
      verdict: 'SAME',
      weight: '19820',
      scannedBackendId: 'ab24',
      expectedBackendId: 'ab24',
      expectedVehicleNumber: '3422YB',
      flags: [],
    });
  });

  it.each(['DIFFERENT', 'NO_EXPECTED_ID', 'NO_SCANNED_ID'])(
    'a pass with scan %s keeps it',
    (scan) => {
      const { visits } = build(
        start('c1'),
        line('weighment_reported', { cycleId: 'c1', outcome: 'pass', scan, backendId: 'zz' }),
        line('cycle_completed', { cycleId: 'c1' }),
      );
      expect(visits[0]?.verdict).toBe(scan);
    },
  );

  it('a DIFFERENT scan of the same plate on another record is SAME, flagged duplicate_record', () => {
    const { visits } = build(
      start('c1', { vehicleNumber: '3550', expectedVehicleNumber: '3550ML' }),
      line('weighment_reported', {
        cycleId: 'c1',
        outcome: 'pass',
        scan: 'DIFFERENT',
        vehicleNo: '3550',
        backendId: '20c8361d',
        weight: '18760',
      }),
      line('cycle_completed', { cycleId: 'c1' }),
    );
    expect(visits[0]).toMatchObject({
      verdict: 'SAME',
      scannedBackendId: '20c8361d',
      flags: ['duplicate_record'],
    });
  });

  it('a DIFFERENT scan with the full number of the same truck is also a duplicate record', () => {
    const { visits } = build(
      start('c1', { vehicleNumber: '3550' }),
      line('weighment_reported', {
        cycleId: 'c1',
        outcome: 'pass',
        scan: 'DIFFERENT',
        vehicleNo: '3550ml',
        backendId: 'x1',
      }),
    );
    expect(visits[0]).toMatchObject({ verdict: 'SAME', flags: ['duplicate_record'] });
  });

  it('a DIFFERENT scan of another number stays DIFFERENT', () => {
    const { visits } = build(
      start('c1', { vehicleNumber: '3550' }),
      line('weighment_reported', {
        cycleId: 'c1',
        outcome: 'pass',
        scan: 'DIFFERENT',
        vehicleNo: '3551',
        backendId: 'x1',
      }),
    );
    expect(visits[0]).toMatchObject({ verdict: 'DIFFERENT', flags: [] });
  });

  it('a late DIFFERENT pass of the same plate is SAME with both flags', () => {
    const { visits } = build(
      start('c1', { vehicleNumber: '3550' }),
      line('cycle_aborted', { cycleId: 'c1', reason: 'weighment_timeout' }),
      line('late_pass_accepted', {
        cycleId: 'c2',
        lateOf: 'c1',
        scan: 'DIFFERENT',
        vehicleNo: '3550',
        backendId: 'x1',
      }),
    );
    expect(visits[0]).toMatchObject({
      verdict: 'SAME',
      flags: ['late_pass', 'duplicate_record'],
    });
  });

  it('a failed weighment is WEIGH_FAILED', () => {
    const { visits } = build(
      start('c1'),
      line('weighment_reported', { cycleId: 'c1', outcome: 'failed' }),
      line('cycle_aborted', { cycleId: 'c1', reason: 'kiosk_failed' }),
    );
    expect(visits[0]).toMatchObject({ verdict: 'WEIGH_FAILED' });
  });

  it('a cycle that ended with no pass is NOT_WEIGHED, with the reason', () => {
    const { visits } = build(
      start('c1'),
      line('cycle_aborted', { cycleId: 'c1', reason: 'position_timeout' }),
    );
    expect(visits[0]).toMatchObject({ verdict: 'NOT_WEIGHED', why: 'position_timeout' });
  });

  it('a cycle that is still running is OPEN', () => {
    expect(build(start('c1')).visits[0]?.verdict).toBe('OPEN');
  });

  it('a cycle cut short by a restart is NOT_WEIGHED (restart)', () => {
    const { visits } = build(
      start('c1'),
      line('service_started', { version: '0.9.0' }, undefined, 'b2'),
    );
    expect(visits[0]).toMatchObject({ verdict: 'NOT_WEIGHED', why: 'restart' });
  });

  it('a late pass settles the visit it belongs to and is flagged', () => {
    const { visits } = build(
      start('c1'),
      line('cycle_aborted', { cycleId: 'c1', reason: 'weighment_timeout' }),
      line('late_pass_accepted', {
        cycleId: 'c2',
        lateOf: 'c1',
        scan: 'SAME',
        backendId: 'ab24',
        weight: '5',
      }),
      line('cycle_completed', { cycleId: 'c2', kind: 'exit_only' }),
    );
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ verdict: 'SAME', why: null, flags: ['late_pass'] });
  });

  it('an operator action is flagged', () => {
    const { visits } = build(
      start('c1'),
      line('operator_forced', { cycleId: 'c1', operator: 'sam' }),
      line('cycle_aborted', { cycleId: 'c1', reason: 'operator_force' }),
    );
    expect(visits[0]?.flags).toContain('operator_action');
    expect(visits[0]?.verdict).toBe('NOT_WEIGHED');
  });

  it('flags a camera plate that disagrees with the backend number, and a changed record', () => {
    const { visits } = build(
      start('c1', { plateCheck: 'disagree' }),
      line('anpr_record_changed', { cycleId: 'c1' }),
      line('cycle_aborted', { cycleId: 'c1', reason: 'x' }),
    );
    expect(visits[0]?.flags).toEqual(['plate_disagrees', 'anpr_record_changed']);
  });

  it('a second pass in the same visit is a duplicate, or a second id when the id differs', () => {
    const { visits, orphans } = build(
      start('c1'),
      line('weighment_reported', {
        cycleId: 'c1',
        outcome: 'pass',
        scan: 'SAME',
        backendId: 'ab24',
      }),
      line('weighment_refused', {
        why: 'already_resolved',
        activeCycleId: 'c1',
        outcome: 'pass',
        backendId: 'ab24',
      }),
      line('weighment_refused', {
        why: 'already_resolved',
        activeCycleId: 'c1',
        outcome: 'pass',
        backendId: 'zz',
      }),
      line('cycle_completed', { cycleId: 'c1' }),
    );
    expect(visits[0]?.flags).toEqual(['duplicate_callback', 'multi_backend_id']);
    expect(visits[0]?.verdict).toBe('SAME');
    expect(orphans).toEqual([]);
  });
});

const T = (hhmmss: string) => `2026-12-16T${hhmmss}.000Z`;
const booted = (version = '0.14.0', ts = T('05:00:00')) => line('service_started', { version }, ts);
const refusedPass = (fields: Record<string, unknown> = {}, ts = T('10:00:00')) =>
  line(
    'weighment_refused',
    {
      why: 'no_active_cycle',
      outcome: 'pass',
      vehicleNo: '8570MR',
      weight: '20220',
      backendId: '731e',
      ...fields,
    },
    ts,
  );
const rejection = (plate: string, reason: string, ts: string) =>
  line('admission_rejected', { vehicleNumber: plate, side: 'LEFT', reason }, ts);

describe('a weighing with no cycle', () => {
  it('is missed when ANPR sent no plate for that truck', () => {
    const { orphans } = build(booted(), refusedPass());
    expect(orphans[0]).toMatchObject({ kind: 'MISSED', cause: 'not_detected' });
  });

  it('is not admitted when ANPR sent the plate and the controller refused it', () => {
    const { orphans } = build(
      booted(),
      rejection('8570', 'exit_end_high', T('09:58:00')),
      refusedPass(),
    );
    expect(orphans[0]).toMatchObject({
      kind: 'NOT_ADMITTED',
      cause: 'position_sensor_fault (exit_end_high)',
    });
  });

  it.each([
    'exit_end_high',
    'middle_high',
    'pad_occupied',
    'sensors_unknown',
    'sensors_unreadable',
  ])('says position sensor fault when the refusal was a sensor reading: %s', (reason) => {
    const { orphans } = build(booted(), rejection('8570', reason, T('09:58:00')), refusedPass());
    expect(orphans[0]).toMatchObject({
      kind: 'NOT_ADMITTED',
      cause: `position_sensor_fault (${reason})`,
    });
  });

  it('keeps the plain reason for a queue or bridge refusal', () => {
    const { orphans } = build(
      booted(),
      rejection('8570', 'waiting_turn', T('09:58:00')),
      refusedPass(),
    );
    expect(orphans[0]?.cause).toBe('waiting_turn');
  });

  it('matches the kiosk number to the camera digits, and a later sighting counts too', () => {
    const later = build(booted(), refusedPass(), rejection('8570', 'bridge_busy', T('10:04:59')));
    expect(later.orphans[0]).toMatchObject({ kind: 'NOT_ADMITTED', cause: 'bridge_busy' });
    const exact = build(
      booted(),
      rejection('8570MR', 'waiting_turn', T('09:56:00')),
      refusedPass(),
    );
    expect(exact.orphans[0]?.kind).toBe('NOT_ADMITTED');
  });

  it('ignores a sighting more than five minutes away, and one for another truck', () => {
    const far = build(booted(), rejection('8570', 'bridge_busy', T('09:54:00')), refusedPass());
    expect(far.orphans[0]?.kind).toBe('MISSED');
    const late = build(booted(), refusedPass(), rejection('8570', 'bridge_busy', T('10:05:01')));
    expect(late.orphans[0]?.kind).toBe('MISSED');
    const other = build(booted(), rejection('8571', 'bridge_busy', T('09:59:00')), refusedPass());
    expect(other.orphans[0]?.kind).toBe('MISSED');
  });

  it('is not admitted when a cycle for that plate started and ended just before', () => {
    const { orphans } = build(
      booted(),
      start('c1', { vehicleNumber: '8570' }, T('09:57:00')),
      line('cycle_aborted', { cycleId: 'c1', reason: 'position_timeout' }, T('09:59:00')),
      refusedPass(),
    );
    expect(orphans[0]).toMatchObject({ kind: 'NOT_ADMITTED', cause: 'no_active_cycle' });
  });

  it('cannot be told apart before the controller recorded ANPR sightings (0.14.0)', () => {
    expect(build(refusedPass()).orphans[0]?.kind).toBe('NO_CYCLE');
    expect(build(booted('0.13.0'), refusedPass()).orphans[0]?.kind).toBe('NO_CYCLE');
    expect(build(booted('0.14.0', T('11:00:00')), refusedPass()).orphans[0]?.kind).toBe('NO_CYCLE');
    expect(build(booted('0.15.2'), refusedPass()).orphans[0]?.kind).toBe('MISSED');
  });

  it.each([
    ['a failed weighing', { outcome: 'failed' }],
    ['a late pass after the window', { why: 'late_window_expired' }],
    ['a callback that carried another cycle id', { why: 'cycle_id_differs' }],
    ['a second callback after the cycle ended', { why: 'already_resolved' }],
  ])('is only refused, not a missed truck: %s', (_name, fields) => {
    expect(build(booted(), refusedPass(fields)).orphans[0]?.kind).toBe('REFUSED');
  });

  it('flags the same weighing sent again within 30 minutes, and counts it', () => {
    const { orphans } = build(
      booted(),
      refusedPass({}, T('10:00:00')),
      refusedPass({}, T('10:20:00')),
      refusedPass({}, T('11:00:00')),
    );
    expect(orphans.map((o) => o.flags)).toEqual([[], ['duplicate'], []]);
    expect(orphans.map((o) => o.kind)).toEqual(['MISSED', 'MISSED', 'MISSED']);
  });
});

describe('callbacks that belong to no visit', () => {
  it('are listed with the reason', () => {
    const { orphans } = build(
      line('weighment_refused', {
        why: 'no_active_cycle',
        vehicleNo: '1543YB',
        weight: '19840',
        backendId: 'db8c',
      }),
    );
    expect(orphans).toEqual([
      expect.objectContaining({
        why: 'no_active_cycle',
        vehicleNo: '1543YB',
        weight: '19840',
        backendId: 'db8c',
      }),
    ]);
  });
});

const unconfirmed = (plate: string, result: string, ts: string) =>
  line('anpr_unconfirmed', { vehicleNumber: plate, side: 'LEFT', result }, ts);

describe('a weighing with no cycle that the backend did not confirm', () => {
  it('is its own group when ANPR read the plate and the backend did not find it', () => {
    const { orphans } = build(
      booted(),
      unconfirmed('8570', 'not_found', T('09:58:00')),
      refusedPass(),
    );
    expect(orphans[0]).toMatchObject({ kind: 'NOT_FOUND', cause: 'backend_not_found' });
  });

  it('is another group when the backend gave no answer', () => {
    const { orphans } = build(booted(), unconfirmed('8570', 'error', T('09:58:00')), refusedPass());
    expect(orphans[0]).toMatchObject({ kind: 'BACKEND_ERROR', cause: 'backend_error' });
  });

  it('is still not admitted when the controller also refused a read of that truck', () => {
    const { orphans } = build(
      booted(),
      unconfirmed('8570', 'not_found', T('09:57:00')),
      rejection('8570', 'bridge_busy', T('09:58:00')),
      refusedPass(),
    );
    expect(orphans[0]?.kind).toBe('NOT_ADMITTED');
  });

  it('ignores a read more than five minutes away or for another truck', () => {
    const far = build(booted(), unconfirmed('8570', 'not_found', T('09:54:00')), refusedPass());
    expect(far.orphans[0]?.kind).toBe('MISSED');
    const other = build(booted(), unconfirmed('8571', 'not_found', T('09:59:00')), refusedPass());
    expect(other.orphans[0]?.kind).toBe('MISSED');
  });

  it('a second weighing of the same truck is flagged as a repeat', () => {
    const { orphans } = build(
      booted(),
      unconfirmed('8570', 'not_found', T('09:58:00')),
      refusedPass(),
      refusedPass({}, T('10:02:00')),
    );
    expect(orphans.map((o) => o.kind)).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    expect(orphans[1]?.flags).toEqual(['duplicate']);
  });
});

describe('backend outages', () => {
  it('runs from the first failed check to the recovery', () => {
    const { outages } = build(
      line(
        'backend_unreachable',
        { since: '2026-12-17T18:50:00.000Z' },
        '2026-12-17T18:51:00.000Z',
      ),
      line('backend_reachable', { since: '2026-12-17T18:50:00.000Z' }, '2026-12-18T03:00:00.000Z'),
    );
    expect(outages).toEqual([{ from: '2026-12-17T18:50:00.000Z', to: '2026-12-18T03:00:00.000Z' }]);
  });

  it('is still going when the file ends without a recovery', () => {
    const { outages } = build(line('backend_unreachable', { since: '2026-12-17T18:50:00.000Z' }));
    expect(outages).toEqual([{ from: '2026-12-17T18:50:00.000Z', to: null }]);
  });

  it('a restart ends it, and a repeat while it is open adds nothing', () => {
    const { outages } = build(
      line(
        'backend_unreachable',
        { since: '2026-12-17T18:50:00.000Z' },
        '2026-12-17T18:51:00.000Z',
      ),
      line(
        'backend_unreachable',
        { since: '2026-12-17T18:55:00.000Z' },
        '2026-12-17T18:56:00.000Z',
      ),
      line('service_started', { version: '0.22.0' }, '2026-12-17T19:30:00.000Z', 'b2'),
    );
    expect(outages).toEqual([{ from: '2026-12-17T18:50:00.000Z', to: '2026-12-17T19:30:00.000Z' }]);
  });

  it('uses the time of the event when it carries no start', () => {
    const { outages } = build(line('backend_unreachable', {}, '2026-12-17T18:51:00.000Z'));
    expect(outages[0]?.from).toBe('2026-12-17T18:51:00.000Z');
  });
});
