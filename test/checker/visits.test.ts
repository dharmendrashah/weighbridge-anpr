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
