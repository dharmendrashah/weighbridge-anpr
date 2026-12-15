import { describe, expect, it } from 'vitest';
import { OperatorService } from '../../src/application/operator-service.js';
import { createHarness, type Harness } from '../fakes/harness.js';

function setup(h: Harness) {
  return new OperatorService({
    coordinator: h.coordinator,
    barrier: h.barrier,
    led: h.led,
    audio: h.audio,
    logger: h.logger,
  });
}

async function weighing(h: Harness) {
  const r = await h.submit('MH12AB1234', 'LEFT');
  if (r.status !== 'accepted') throw new Error('not accepted');
  h.truckOn();
  await h.reach('AWAITING_WEIGHMENT');
  return r.cycleId;
}

describe('OperatorService', () => {
  it('open barrier works without a cycle and is logged with the operator', async () => {
    const h = createHarness();
    const op = setup(h);
    expect(await op.openBarrier('ravi', 'RIGHT')).toEqual({ result: 'ok' });
    expect(h.barrier.opens).toEqual(['RIGHT']);
    expect(h.logger.find('operator_action')?.fields).toMatchObject({
      action: 'open_barrier',
      operator: 'ravi',
    });
  });

  it('open both reports each side', async () => {
    const h = createHarness();
    h.barrier.result = 'fault';
    expect(await setup(h).openBoth('ravi')).toEqual({ left: 'fault', right: 'fault' });
  });

  it('reset ends the cycle, opens nothing, writes neither cooldown nor late window', async () => {
    const h = createHarness();
    const op = setup(h);
    const id = await weighing(h);
    h.barrier.opens.length = 0;
    expect(await h.clock.settle(op.resetCycle('ravi', id))).toEqual({ ok: true });
    expect(h.coordinator.hasActiveCycle()).toBe(false);
    expect(h.barrier.opens).toEqual([]);
    expect(h.logger.find('cycle_aborted')?.fields).toMatchObject({ reason: 'operator_reset' });
    expect(h.coordinator.guardsInfo().cooldownRemainingMs).toBe(0);
    expect(h.coordinator.guardsInfo().lateWindow).toBeNull();
  });

  it('reset and force refuse a stale cycle id and a missing cycle', async () => {
    const h = createHarness();
    const op = setup(h);
    expect(op.forceFinish('r', 'x')).toEqual({ ok: false, error: 'no_active_cycle' });
    await weighing(h);
    expect(await op.resetCycle('r', 'old')).toEqual({ ok: false, error: 'stale_cycle' });
    expect(op.forceFinish('r', 'old')).toEqual({ ok: false, error: 'stale_cycle' });
  });

  it('force finish skips the empty-platform check and runs the exit steps', async () => {
    const h = createHarness();
    const op = setup(h);
    const id = await weighing(h);
    h.sensors.empty();
    expect(op.forceFinish('ravi', id)).toEqual({ ok: true });
    await h.reach('AWAITING_CLEAR');
    expect(h.barrier.opens).toEqual(['LEFT', 'RIGHT']);
    await h.idle();
    expect(h.logger.events()).toContain('operator_forced');
    expect(h.metrics.stats().cycles.forced).toBe(1);
  });

  it('force finish is refused outside the allowed states', async () => {
    const h = createHarness();
    const op = setup(h);
    const id = await weighing(h);
    await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle('MH12AB1234').key });
    await h.reach('AWAITING_CLEAR');
    expect(op.forceFinish('r', id)).toEqual({ ok: false, error: 'not_allowed_in_state' });
  });

  it('hold refuses new vehicles but not the active one', async () => {
    const h = createHarness();
    const op = setup(h);
    expect(op.setHeld('r', true)).toEqual({ mode: 'HELD' });
    expect(await h.submit('A1', 'LEFT')).toEqual({ status: 'rejected', reason: 'held' });
    op.setHeld('r', false);
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
  });

  it('emergency holds, resets the cycle and opens both barriers', async () => {
    const h = createHarness();
    await weighing(h);
    h.barrier.opens.length = 0;
    const result = await h.clock.settle(setup(h).emergency('ravi'));
    expect(result).toEqual({ held: true, cycleReset: true, left: 'ok', right: 'ok' });
    expect(h.coordinator.mode()).toBe('HELD');
    expect([...h.barrier.opens].sort()).toEqual(['LEFT', 'RIGHT']);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
  });

  it('emergency with no cycle still opens both', async () => {
    const h = createHarness();
    const result = await setup(h).emergency('ravi');
    expect(result).toMatchObject({ held: true, cycleReset: false, left: 'ok', right: 'ok' });
  });

  it('clear guards forgets cooldown, recent and late window', async () => {
    const h = createHarness();
    const op = setup(h);
    await weighing(h);
    await h.coordinator.reportWeighment({ kind: 'pass', key: h.vehicle('MH12AB1234').key });
    await h.reach('AWAITING_CLEAR');
    h.sensors.empty();
    await h.idle();
    op.clearGuards('r', { cooldown: true, recent: true, lateWindow: true });
    expect((await h.submit('MH12AB1234', 'LEFT')).status).toBe('accepted');
  });

  it('LED text is trimmed and cut to 20 characters; empty text clears', async () => {
    const h = createHarness();
    const op = setup(h);
    await op.writeLed('r', 'LEFT', `  ${'X'.repeat(40)}  `);
    expect(h.led.shown[0]?.text).toHaveLength(20);
    await op.writeLed('r', 'RIGHT', '   ');
    expect(h.led.cleared).toEqual(['RIGHT']);
  });

  it('audio and relays-off delegate', async () => {
    const h = createHarness();
    const op = setup(h);
    expect(await op.playAudio('r', 'RIGHT')).toEqual({ ok: true });
    op.forceRelaysOff('r');
    expect(h.barrier.forceOffCalls).toBe(1);
  });
});
