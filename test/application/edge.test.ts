import { describe, expect, it } from 'vitest';
import { OperatorService } from '../../src/application/operator-service.js';
import { createHarness } from '../fakes/harness.js';

describe('shutdown and emergency during ADMITTING', () => {
  it('shutdown during ADMITTING releases the reservation and answers shutting_down', async () => {
    const h = createHarness();
    const pending = h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT');
    await h.clock.advance(200);
    await h.clock.settle(h.coordinator.shutdown());
    expect(await h.clock.settle(pending)).toEqual({ status: 'shutting_down' });
    expect(h.coordinator.hasActiveCycle()).toBe(false);
    expect(h.barrier.opens).toEqual([]);
    expect(await h.submit('B2', 'LEFT')).toEqual({ status: 'shutting_down' });
  });

  it('emergency during ADMITTING waits for the cycle, then resets it and opens both', async () => {
    const h = createHarness();
    const ops = new OperatorService({
      coordinator: h.coordinator,
      barrier: h.barrier,
      led: h.led,
      audio: h.audio,
      logger: h.logger,
    });
    const pending = h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT');
    await h.clock.advance(200);
    const result = await h.clock.settle(ops.emergency('ravi'));
    expect(result).toMatchObject({ held: true, cycleReset: true });
    await h.clock.settle(pending);
    expect(h.coordinator.hasActiveCycle()).toBe(false);
    expect(h.coordinator.mode()).toBe('HELD');
    expect(h.barrier.opens).toEqual(expect.arrayContaining(['LEFT', 'RIGHT']));
  });
});

describe('a single end sensor (a damaged one removed from the config)', () => {
  it('runs a full cycle on S2 plus the remaining end sensor', async () => {
    const h = createHarness();
    h.sensors.snapshot = { middle: 'low', ends: ['low'] };
    const r = await h.submit('MH12AB1234', 'LEFT');
    expect(r.status).toBe('accepted');
    h.sensors.snapshot = { middle: 'high', ends: ['high'] };
    await h.reach('AWAITING_WEIGHMENT');
    expect(h.logger.events()).toContain('kiosk_sent');
  });
});
