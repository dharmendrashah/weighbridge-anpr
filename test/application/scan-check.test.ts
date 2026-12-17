import { describe, expect, it } from 'vitest';
import type { AnprRecord } from '../../src/domain/anpr-record.js';
import type { QueueConfig } from '../../src/application/cycle-config.js';
import { createHarness, testQueueConfig, type Harness } from '../fakes/harness.js';

const record = (backendId: string | null, vehicleNumber: string | null = null): AnprRecord => ({
  backendId,
  vehicleNumber,
});

async function toWeighment(h: Harness, plate: string, anpr: AnprRecord, side = 'LEFT' as const) {
  const result = await h.submit(plate, side, anpr);
  if (result.status !== 'accepted') throw new Error(`expected 202, got ${JSON.stringify(result)}`);
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  return result.cycleId;
}

const pass = (h: Harness, plate: string, backendId?: unknown) =>
  h.coordinator.reportWeighment({
    kind: 'pass',
    key: h.vehicle(plate).key,
    details: backendId === undefined ? {} : { backendId: backendId },
  });

const logged = (h: Harness, event: string) => h.logger.find(event)?.fields;

describe('scan check on the kiosk callback', () => {
  it('SAME when the kiosk reports the id ANPR expected', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24', '3422YB'));
    expect(await pass(h, '3422', 'AB24')).toBe('matched');
    expect(logged(h, 'weighment_reported')).toMatchObject({
      scan: 'SAME',
      expectedBackendId: 'ab24',
      backendId: 'AB24',
    });
    expect(h.metrics.checks()).toMatchObject({ 'scan.SAME': 1, 'callback.accepted': 1 });
  });

  it('DIFFERENT is counted and logged, and the truck is released as before', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24', '3422YB'));
    expect(await pass(h, '3422', 'zz99')).toBe('matched');
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual(['LEFT', 'RIGHT']);
    expect(logged(h, 'weighment_reported')).toMatchObject({
      scan: 'DIFFERENT',
      expectedBackendId: 'ab24',
      expectedVehicleNumber: '3422YB',
    });
    expect(h.metrics.checks()['scan.DIFFERENT']).toBe(1);
  });

  it('NO_EXPECTED_ID when ANPR sent none', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record(null));
    await pass(h, '3422', 'ab24');
    expect(h.metrics.checks()['scan.NO_EXPECTED_ID']).toBe(1);
  });

  it('NO_SCANNED_ID when the kiosk sent no id', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await pass(h, '3422');
    expect(h.metrics.checks()['scan.NO_SCANNED_ID']).toBe(1);
  });

  it('a failed weighment is not scan checked', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await h.coordinator.reportWeighment({ kind: 'failed', key: null });
    expect(Object.keys(h.metrics.checks()).filter((k) => k.startsWith('scan.'))).toEqual([]);
  });

  it('a late pass is checked against the id of the visit it belongs to', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await h.clock.advance(300_000);
    await h.idle();
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'weighment_timeout' });
    h.truckOn();
    expect(await pass(h, '3422', 'ab24')).toBe('late_pass');
    const aborted = h.logger.find('cycle_aborted')?.fields.cycleId;
    expect(logged(h, 'late_pass_accepted')).toMatchObject({ scan: 'SAME', lateOf: aborted });
    expect(h.metrics.checks()).toMatchObject({ 'scan.SAME': 1, 'callback.late_pass': 1 });
  });
});

describe('plate check at admission', () => {
  it.each([
    ['3422', '3422YB', 'digits'],
    ['3422', '5058YB', 'disagree'],
    ['MH12AB1234', 'MH12 AB 1234', 'exact'],
  ] as const)('camera %s, backend %s: %s', async (plate, full, result) => {
    const h = createHarness();
    await toWeighment(h, plate, record('ab24', full));
    expect(logged(h, 'cycle_started')).toMatchObject({
      plateCheck: result,
      expectedBackendId: 'ab24',
      expectedVehicleNumber: full,
    });
    expect(h.metrics.checks()[`plate.${result}`]).toBe(1);
  });

  it('is none when ANPR sent no full number', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    expect(logged(h, 'cycle_started')).toMatchObject({ plateCheck: 'none' });
    expect(h.metrics.checks()['plate.none']).toBe(1);
  });
});

describe('the record on a retry', () => {
  it('keeps the first id and logs a different one', async () => {
    const h = createHarness();
    const id = await toWeighment(h, '3422', record('ab24', '3422YB'));
    const again = await h.submit('3422', 'LEFT', record('zz99', '3422YB'));
    expect(again).toEqual({ status: 'accepted', cycleId: id });
    expect(logged(h, 'anpr_record_changed')).toMatchObject({ kept: 'ab24', ignored: 'zz99' });
    await pass(h, '3422', 'ab24');
    expect(h.metrics.checks()['scan.SAME']).toBe(1);
  });

  it('does not log when the retry repeats the same record', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24', '3422YB'));
    await h.submit('3422', 'LEFT', record('ab24', '3422YB'));
    expect(h.logger.events()).not.toContain('anpr_record_changed');
  });
});

describe('refused callbacks say why', () => {
  it('no cycle at all', async () => {
    const h = createHarness();
    expect(await pass(h, '3422', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({
      why: 'no_active_cycle',
      backendId: 'ab24',
    });
    expect(h.metrics.checks()['callback.refused.no_active_cycle']).toBe(1);
  });

  it('a second callback after the first was taken', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await pass(h, '3422', 'ab24');
    expect(await pass(h, '3422', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'already_resolved' });
  });

  it('a different plate', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    expect(await pass(h, '9999', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'plate_differs' });
  });

  it('the kiosk sends the full number, the cycle holds the camera digits: accepted', async () => {
    const h = createHarness();
    await toWeighment(h, '4739', record('ab24', '4739MK'));
    expect(await pass(h, '4739MK', 'ab24')).toBe('matched');
    expect(h.logger.find('weighment_refused')).toBeUndefined();
    expect(logged(h, 'weighment_reported')).toMatchObject({ scan: 'SAME' });
  });

  it('the same full number on a late pass is accepted too', async () => {
    const h = createHarness();
    await toWeighment(h, '4739', record('ab24', '4739MK'));
    await h.clock.advance(300_000);
    await h.idle();
    h.truckOn();
    expect(await pass(h, '4739MK', 'ab24')).toBe('late_pass');
  });

  it('other digits with the same letters are still refused', async () => {
    const h = createHarness();
    await toWeighment(h, '4739', record('ab24', '4739MK'));
    expect(await pass(h, '4738MK', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'plate_differs' });
  });

  it('a different cycle id', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await h.coordinator.reportWeighment({ kind: 'pass', key: null, cycleId: 'older' });
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'cycle_id_differs' });
  });

  it('before the push to the kiosk', async () => {
    const h = createHarness();
    await h.submit('3422', 'LEFT', record('ab24'));
    expect(await pass(h, '3422', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'push_not_started' });
  });

  it('a late pass after the window', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24'));
    await h.clock.advance(300_000);
    await h.idle();
    await h.clock.advance(901_000);
    expect(await pass(h, '3422', 'ab24')).toBe('unmatched');
    expect(logged(h, 'weighment_refused')).toMatchObject({ why: 'late_window_expired' });
  });
});

describe('ordered waiting carries the record to the cycle', () => {
  const queued = (over: Partial<QueueConfig> = {}): Harness =>
    createHarness({ queue: { ...testQueueConfig, ...over } });

  it('a plate that waited its turn still has its id', async () => {
    const h = queued();
    await h.submit('A1', 'LEFT', record('id-a'));
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    const waiting = await h.submit('B2', 'LEFT', record('id-b', 'B2XX'));
    expect(waiting).toMatchObject({ status: 'rejected' });
    await pass(h, 'A1', 'id-a');
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    h.sensors.empty();
    await h.clock.advance(20_000);
    const result = await h.submit('B2', 'LEFT', record('id-b', 'B2XX'));
    expect(result.status).toBe('accepted');
    const started = h.logger.entries.filter((e) => e.event === 'cycle_started').at(-1);
    expect(started?.fields).toMatchObject({ vehicleNumber: 'B2', expectedBackendId: 'id-b' });
  });
});

describe('counters in /status', () => {
  it('the snapshot carries the check counts', async () => {
    const h = createHarness();
    await toWeighment(h, '3422', record('ab24', '3422YB'));
    await pass(h, '3422', 'zz99');
    const status = await h.clock.settle(h.status.snapshot());
    expect(status.checks).toMatchObject({
      'callback.accepted': 1,
      'scan.DIFFERENT': 1,
      'plate.digits': 1,
    });
  });
});
