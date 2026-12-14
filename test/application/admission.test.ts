import { describe, expect, it } from 'vitest';
import { AdmissionPolicy, type AdmissionSnapshot } from '../../src/application/admission-policy.js';
import type { CycleState } from '../../src/domain/cycle.js';
import { createHarness } from '../fakes/harness.js';

const base: AdmissionSnapshot = {
  shuttingDown: false,
  active: null,
  held: false,
  relaySafe: true,
  nowMs: 100_000,
  lastReleaseAtMs: null,
  cooldownMs: 10_000,
  inRecentWindow: false,
};
const req = { key: 'A1', side: 'LEFT', isPlaceholder: false } as const;
const policy = new AdmissionPolicy();

describe('AdmissionPolicy (pure)', () => {
  it('accepts a clean request', () => {
    expect(policy.decide(base, req)).toEqual({ kind: 'accept' });
  });

  it('checks in the documented order', () => {
    const everythingWrong: AdmissionSnapshot = {
      ...base,
      held: true,
      relaySafe: false,
      lastReleaseAtMs: 99_000,
      inRecentWindow: true,
    };
    expect(policy.decide(everythingWrong, req)).toEqual({ kind: 'reject', reason: 'held' });
    expect(policy.decide({ ...everythingWrong, held: false }, req)).toEqual({
      kind: 'reject',
      reason: 'relay_unsafe',
    });
    expect(policy.decide({ ...everythingWrong, held: false, relaySafe: true }, req)).toEqual({
      kind: 'reject',
      reason: 'cooldown',
    });
    expect(
      policy.decide(
        { ...everythingWrong, held: false, relaySafe: true, lastReleaseAtMs: null },
        req,
      ),
    ).toEqual({
      kind: 'reject',
      reason: 'recent',
    });
  });

  it('shutdown beats everything', () => {
    expect(policy.decide({ ...base, shuttingDown: true, held: true }, req)).toEqual({
      kind: 'shutting_down',
    });
  });

  it('cooldown 0 disables the check', () => {
    expect(policy.decide({ ...base, cooldownMs: 0, lastReleaseAtMs: 100_000 }, req)).toEqual({
      kind: 'accept',
    });
  });

  it('placeholders skip the recent window', () => {
    expect(
      policy.decide({ ...base, inRecentWindow: true }, { ...req, isPlaceholder: true }),
    ).toEqual({
      kind: 'accept',
    });
  });

  describe('with an active cycle', () => {
    const active = (state: CycleState) => ({
      ...base,
      held: true,
      active: { state, key: 'A1', side: 'LEFT' as const },
    });

    it('same number and side after admission: idempotent, even while held', () => {
      expect(policy.decide(active('AWAITING_POSITION'), req)).toEqual({ kind: 'idempotent' });
    });
    it('anything during ADMITTING: admitting', () => {
      expect(policy.decide(active('ADMITTING'), req)).toEqual({
        kind: 'reject',
        reason: 'admitting',
      });
    });
    it('same number, other side: side_mismatch', () => {
      expect(policy.decide(active('AWAITING_WEIGHMENT'), { ...req, side: 'RIGHT' })).toEqual({
        kind: 'reject',
        reason: 'side_mismatch',
      });
    });
    it('different number or a placeholder: busy', () => {
      expect(policy.decide(active('AWAITING_WEIGHMENT'), { ...req, key: 'B2' })).toEqual({
        kind: 'reject',
        reason: 'busy',
      });
      expect(policy.decide(active('AWAITING_WEIGHMENT'), { ...req, isPlaceholder: true })).toEqual({
        kind: 'reject',
        reason: 'busy',
      });
    });
  });
});

describe('admission through the coordinator', () => {
  it('rejects pad_occupied when any sensor is high', async () => {
    const h = createHarness();
    h.sensors.set('low', 'high', 'low');
    expect(await h.submit('MH12AB1234', 'LEFT')).toEqual({
      status: 'rejected',
      reason: 'pad_occupied',
    });
    expect(h.barrier.opens).toEqual([]);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('rejects sensors_unknown when ADAM cannot be read', async () => {
    const h = createHarness();
    h.sensors.unreadable();
    expect(await h.submit('MH12AB1234', 'LEFT')).toEqual({
      status: 'rejected',
      reason: 'sensors_unknown',
    });
  });

  it('rejects when a sensor flickers high during the admission window', async () => {
    const h = createHarness();
    const promise = h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT');
    await h.clock.advance(500);
    h.sensors.set('high');
    expect(await h.clock.settle(promise)).toEqual({ status: 'rejected', reason: 'pad_occupied' });
  });

  it('a rejection does not start the cooldown', async () => {
    const h = createHarness();
    h.sensors.set('high');
    await h.submit('A1', 'LEFT');
    h.sensors.empty();
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
  });

  it('gives up with sensors_unknown if reads are so slow that the stable window never completes', async () => {
    const h = createHarness();
    h.sensors.onRead = () => {
      void h.clock.advance(0);
    };
    const slowRead = h.sensors.read.bind(h.sensors);
    h.sensors.read = async () => {
      await h.clock.sleep(400);
      return slowRead();
    };
    expect(await h.submit('A1', 'LEFT')).toEqual({ status: 'rejected', reason: 'sensors_unknown' });
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('a second request during ADMITTING is refused, never a 202', async () => {
    const h = createHarness();
    const first = h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT');
    await h.clock.advance(200);
    expect(await h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT')).toEqual({
      status: 'rejected',
      reason: 'admitting',
    });
    expect((await h.clock.settle(first)).status).toBe('accepted');
  });

  it('an ANPR retry of the active vehicle gets the same cycleId', async () => {
    const h = createHarness();
    const first = await h.submit('MH12AB1234', 'LEFT');
    const again = await h.submit('mh 12 ab 1234', 'LEFT');
    expect(again).toEqual(first);
    expect(h.barrier.opens).toHaveLength(1);
  });

  it('refuses another vehicle, the same number from the other side and a placeholder', async () => {
    const h = createHarness();
    await h.submit('MH12AB1234', 'LEFT');
    expect(await h.submit('OTHER1', 'LEFT')).toEqual({ status: 'rejected', reason: 'busy' });
    expect(await h.submit('MH12AB1234', 'RIGHT')).toEqual({
      status: 'rejected',
      reason: 'side_mismatch',
    });
    expect(await h.submit('0000', 'LEFT')).toEqual({ status: 'rejected', reason: 'busy' });
  });

  it('refuses while a relay may still be energised', async () => {
    const h = createHarness();
    h.barrier.safe = false;
    expect(await h.submit('A1', 'LEFT')).toEqual({ status: 'rejected', reason: 'relay_unsafe' });
  });

  async function completeCycle(h: ReturnType<typeof createHarness>, number: string) {
    await h.submit(number, 'LEFT');
    h.truckOn();
    await h.reach('AWAITING_WEIGHMENT');
    await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle(number).key });
    await h.reach('AWAITING_CLEAR');
    h.sensors.empty();
    await h.idle();
  }

  it('cooldown, then the recent window, then free again', async () => {
    const h = createHarness();
    await completeCycle(h, 'A1');
    expect(await h.submit('B2', 'LEFT')).toEqual({ status: 'rejected', reason: 'cooldown' });
    await h.clock.advance(10_000);
    expect(await h.submit('A1', 'LEFT')).toEqual({ status: 'rejected', reason: 'recent' });
    await h.clock.advance(300_000);
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
  });

  it('the recent window uses the monotonic clock: a wall-clock jump changes nothing', async () => {
    const h = createHarness();
    await completeCycle(h, 'A1');
    const wallBefore = h.clock.wallIso();
    h.clock.wallIso = () => new Date(Date.parse(wallBefore) + 10 * 24 * 3600 * 1000).toISOString();
    await h.clock.advance(10_000);
    expect(await h.submit('A1', 'LEFT')).toEqual({ status: 'rejected', reason: 'recent' });
  });

  it('placeholder numbers are never "recent"', async () => {
    const h = createHarness();
    await completeCycle(h, '0000');
    await h.clock.advance(10_000);
    expect((await h.submit('0000', 'LEFT')).status).toBe('accepted');
  });

  it('an aborted cycle does not block a retry of the same number (after the cooldown)', async () => {
    const h = createHarness();
    await h.submit('A1', 'LEFT');
    await h.idle();
    await h.clock.advance(10_000);
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
  });

  it('logs the first rejection per number and reason at info, repeats at debug', async () => {
    const h = createHarness();
    h.sensors.set('high');
    await h.submit('A1', 'LEFT');
    await h.submit('A1', 'LEFT');
    const levels = h.logger.entries
      .filter((e) => e.event === 'admission_rejected')
      .map((e) => e.level);
    expect(levels).toEqual(['info', 'debug']);
  });

  it('counts admissions in the metrics', async () => {
    const h = createHarness();
    h.sensors.set('high');
    await h.submit('A1', 'LEFT');
    h.sensors.empty();
    await h.submit('A1', 'LEFT');
    await h.submit('A1', 'LEFT');
    expect(h.metrics.stats().admission).toEqual({ pad_occupied: 1, accepted: 1, idempotent: 1 });
  });
});
