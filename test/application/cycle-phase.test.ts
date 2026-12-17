import { describe, expect, it } from 'vitest';
import type { AnprRecord } from '../../src/domain/anpr-record.js';
import { LEDGER_EVENTS } from '../../src/ledger-contract/index.js';
import { createHarness, testQueueConfig, type Harness } from '../fakes/harness.js';

const ANPR: AnprRecord = { backendId: 'ab24', vehicleNumber: '3422YB' };

const phases = (h: Harness) =>
  h.logger.entries.filter((e) => e.event === 'cycle_phase').map((e) => e.fields);
const names = (h: Harness) => phases(h).map((f) => f.phase);
const pass = (h: Harness, plate = '3422') =>
  h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle(plate).key });

async function weighing(h: Harness, side: 'LEFT' | 'RIGHT' = 'LEFT', record = ANPR) {
  const result = await h.submit('3422', side, record);
  if (result.status !== 'accepted') throw new Error(JSON.stringify(result));
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  return result.cycleId;
}

describe('cycle_phase', () => {
  it('is one of the events the ledger keeps', () => {
    expect(LEDGER_EVENTS.has('cycle_phase')).toBe(true);
  });

  it.each(['LEFT', 'RIGHT'] as const)(
    'classic mode, from %s: six phases in order, once each, with the id',
    async (side) => {
      const h = createHarness();
      const id = await weighing(h, side);
      expect(await pass(h)).toBe('matched');
      await h.reach('AWAITING_CLEAR');
      h.sensors.empty();
      await h.idle();
      expect(names(h)).toEqual([
        'detected',
        'entering',
        'positioned',
        'weighed',
        'exiting',
        'exited',
      ]);
      for (const f of phases(h)) {
        expect(f).toMatchObject({ cycleId: id, side, backendId: 'ab24' });
        expect(f).not.toHaveProperty('lateOf');
      }
    },
  );

  it('carries a null backendId when ANPR gave none', async () => {
    const h = createHarness();
    await weighing(h, 'LEFT', { backendId: null, vehicleNumber: null });
    expect(phases(h).every((f) => f.backendId === null)).toBe(true);
    expect(names(h)).toEqual(['detected', 'entering', 'positioned']);
  });

  it('a failed weighment has no weighed phase', async () => {
    const h = createHarness();
    await weighing(h);
    await h.coordinator.reportWeighment({ kind: 'failed', key: null });
    await h.idle();
    expect(names(h)).toEqual(['detected', 'entering', 'positioned']);
  });

  it('a forced cycle has no positioned phase', async () => {
    const h = createHarness();
    const result = await h.submit('3422', 'LEFT', ANPR);
    if (result.status !== 'accepted') throw new Error(JSON.stringify(result));
    await h.reach('AWAITING_POSITION');
    expect(h.coordinator.forceFinish(result.cycleId)).toEqual({ ok: true });
    await h.reach('AWAITING_CLEAR');
    h.sensors.empty();
    await h.idle();
    expect(names(h)).toEqual(['detected', 'entering', 'exiting', 'exited']);
  });

  it('a cycle that times out in clear has no exited phase', async () => {
    const h = createHarness();
    await weighing(h);
    await pass(h);
    await h.reach('AWAITING_CLEAR');
    await h.clock.advance(600_000);
    await h.idle();
    expect(names(h)).not.toContain('exited');
    expect(names(h)).toContain('exiting');
  });

  it('a late pass is its own cycle: it names the first one and keeps its backendId', async () => {
    const h = createHarness();
    const first = await weighing(h);
    await h.clock.advance(300_000);
    await h.idle();
    h.truckOn();
    expect(await pass(h)).toBe('late_pass');
    await h.reach('AWAITING_CLEAR');
    h.sensors.empty();
    await h.idle();
    const late = phases(h).filter((f) => f.cycleId !== first);
    expect(late.map((f) => f.phase)).toEqual(['weighed', 'exiting', 'exited']);
    for (const f of late) expect(f).toMatchObject({ lateOf: first, backendId: 'ab24' });
  });

  it('with ordered waiting, exited comes when the truck has left the platform', async () => {
    const h = createHarness({ queue: testQueueConfig });
    const id = await weighing(h);
    await pass(h);
    await h.clock.until(() => h.coordinator.activeInfo() === null);
    expect(names(h)).toEqual(['detected', 'entering', 'positioned', 'weighed', 'exiting']);
    h.sensors.set('high', 'low', 'high');
    await h.clock.advance(6000);
    expect(names(h)).not.toContain('exited');
    h.sensors.empty();
    await h.clock.until(() => !h.coordinator.hasActiveCycle());
    expect(names(h).filter((n) => n === 'exited')).toHaveLength(1);
    expect(phases(h).at(-1)).toMatchObject({
      phase: 'exited',
      cycleId: id,
      side: 'LEFT',
      backendId: 'ab24',
    });
  });

  it('with ordered waiting, a cycle that was aborted has no exited phase', async () => {
    const h = createHarness({ queue: testQueueConfig });
    await weighing(h);
    await h.clock.advance(300_000);
    expect(h.logger.find('cycle_aborted')).toBeDefined();
    h.sensors.empty();
    await h.clock.advance(20_000);
    expect(names(h)).not.toContain('exited');
  });
});
