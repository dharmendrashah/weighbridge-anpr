import { describe, expect, it } from 'vitest';
import { DeviceProbe } from '../../src/application/device-probe.js';
import { Metrics } from '../../src/application/metrics.js';
import { FakeClock } from '../fakes/fake-clock.js';

function setup(reachable: { kiosk: boolean; led: boolean }, active = { value: false }) {
  const clock = new FakeClock();
  const metrics = new Metrics(clock);
  const probe = new DeviceProbe({
    targets: [
      { key: 'kiosk', reachable: () => Promise.resolve(reachable.kiosk) },
      { key: 'led.RIGHT', reachable: () => Promise.resolve(reachable.led) },
    ],
    isCycleActive: () => active.value,
    metrics,
    clock,
    intervalMs: 30_000,
    firstDelayMs: 5_000,
  });
  return { clock, metrics, probe };
}

describe('DeviceProbe', () => {
  it('records a success and a failure per device', async () => {
    const { metrics, probe } = setup({ kiosk: true, led: false });
    await probe.tick();
    expect(metrics.deviceStats('kiosk')?.lastOk).toBe(true);
    expect(metrics.deviceStats('led.RIGHT')).toMatchObject({
      lastOk: false,
      lastError: 'unreachable',
    });
  });

  it('does nothing while a cycle is active', async () => {
    const { metrics, probe } = setup({ kiosk: true, led: true }, { value: true });
    await probe.tick();
    expect(metrics.deviceStats('kiosk')).toBeNull();
  });

  it('waits before the first check, then repeats on the interval', async () => {
    const { clock, metrics, probe } = setup({ kiosk: true, led: true });
    const stop = new AbortController();
    const running = probe.run(stop.signal);
    await clock.advance(4_000);
    expect(metrics.deviceStats('kiosk')).toBeNull();
    await clock.advance(1_500);
    expect(metrics.deviceStats('kiosk')?.successes).toBe(1);
    await clock.advance(30_000);
    expect(metrics.deviceStats('kiosk')?.successes).toBe(2);
    stop.abort();
    await running;
  });
});
