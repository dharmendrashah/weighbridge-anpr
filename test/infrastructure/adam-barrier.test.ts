import { describe, expect, it } from 'vitest';
import { AdamBarrier } from '../../src/infrastructure/adam/adam-barrier.js';
import type { AdamLink } from '../../src/infrastructure/adam/adam-link.js';
import { FakeClock } from '../fakes/fake-clock.js';
import { RecordingLogger } from '../fakes/fakes.js';

class FakeLink implements AdamLink {
  writes: { address: number; on: boolean }[] = [];
  failWrites = (_address: number, _on: boolean): boolean => false;
  destroyed = 0;
  readDiscreteInputs(): Promise<boolean[]> {
    return Promise.resolve([]);
  }
  writeCoil(address: number, on: boolean): Promise<void> {
    if (this.failWrites(address, on)) return Promise.reject(new Error('io'));
    this.writes.push({ address, on });
    return Promise.resolve();
  }
  destroy(): void {
    this.destroyed += 1;
  }
  states(address: number): boolean[] {
    return this.writes.filter((w) => w.address === address).map((w) => w.on);
  }
}

function setup(overrides: Partial<ConstructorParameters<typeof AdamBarrier>[3]> = {}) {
  const link = new FakeLink();
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  const barrier = new AdamBarrier(link, clock, logger, {
    leftCoil: 16,
    rightCoil: 17,
    pulseMs: 2000,
    retryAttempts: 3,
    retryBackoffMs: 200,
    timeoutMs: 2000,
    ...overrides,
  });
  return { link, clock, logger, barrier, signal: new AbortController().signal };
}

async function booted(overrides?: Parameters<typeof setup>[0]) {
  const s = setup(overrides);
  await s.barrier.boot();
  s.link.writes.length = 0;
  return s;
}

describe('AdamBarrier', () => {
  it('is unsafe until the boot reset worked, then safe', async () => {
    const s = setup();
    expect(s.barrier.isSafe()).toBe(false);
    await s.barrier.boot();
    expect(s.barrier.isSafe()).toBe(true);
    expect(s.link.writes).toEqual([
      { address: 16, on: false },
      { address: 17, on: false },
    ]);
  });

  it('boot with ADAM offline: stays unsafe, the guard keeps trying and clears it later', async () => {
    const s = setup();
    s.link.failWrites = () => true;
    await s.clock.settle(s.barrier.boot());
    expect(s.barrier.isSafe()).toBe(false);
    s.link.failWrites = () => false;
    await s.clock.until(() => s.barrier.isSafe(), 5000);
    expect(s.logger.events()).toContain('relay_guard_cleared');
  });

  it('pulses ON, waits pulseMs, then OFF', async () => {
    const s = await booted();
    const done = s.barrier.open('LEFT', s.signal);
    await s.clock.advance(1);
    expect(s.link.states(16)).toEqual([true]);
    expect(s.barrier.isSafe()).toBe(false);
    expect(s.barrier.status().pulsing.LEFT).toBe(true);
    await s.clock.advance(1999);
    expect(await done).toBe('ok');
    expect(s.link.states(16)).toEqual([true, false]);
    expect(s.barrier.isSafe()).toBe(true);
    expect(s.barrier.status().pulsing.LEFT).toBe(false);
  });

  it('RIGHT uses the right coil', async () => {
    const s = await booted();
    await s.clock.settle(s.barrier.open('RIGHT', s.signal));
    expect(s.link.states(17)).toEqual([true, false]);
    expect(s.link.states(16)).toEqual([]);
  });

  it('retries the ON write, with the configured total attempts', async () => {
    const s = await booted();
    let failures = 2;
    s.link.failWrites = (_a, on) => on && failures-- > 0;
    expect(await s.clock.settle(s.barrier.open('LEFT', s.signal))).toBe('ok');
    expect(s.link.states(16)).toEqual([true, false]);
  });

  it('ON never works: fault, coil stays pending and the guard forces OFF until acknowledged', async () => {
    const s = await booted();
    s.link.failWrites = () => true;
    expect(await s.clock.settle(s.barrier.open('LEFT', s.signal))).toBe('fault');
    expect(s.barrier.isSafe()).toBe(false);
    expect(s.barrier.status().pendingOff).toEqual([16]);
    s.link.failWrites = () => false;
    await s.clock.until(() => s.barrier.isSafe(), 5000);
    expect(s.link.states(16)).toEqual([false]);
  });

  it('OFF fails after a good ON: the open still succeeded, but the relay guard holds admissions', async () => {
    const s = await booted();
    s.link.failWrites = (_a, on) => !on;
    expect(await s.clock.settle(s.barrier.open('LEFT', s.signal))).toBe('ok');
    expect(s.barrier.isSafe()).toBe(false);
    s.link.failWrites = () => false;
    await s.clock.until(() => s.barrier.isSafe(), 5000);
  });

  it('the guard does not cut a healthy pulse short', async () => {
    const s = await booted();
    s.link.failWrites = (_a, on) => !on && s.link.writes.length < 2;
    s.barrier.forceOff();
    const done = s.barrier.open('LEFT', s.signal);
    await s.clock.advance(1);
    s.barrier.forceOff();
    await s.clock.advance(1000);
    expect(s.link.states(16).filter((x) => !x)).toEqual([]);
    await s.clock.advance(1100);
    expect(await done).toBe('fault');
  });

  it('an aborted pulse writes OFF at once and reports a fault', async () => {
    const s = await booted();
    const abort = new AbortController();
    const done = s.barrier.open('LEFT', abort.signal);
    await s.clock.advance(100);
    abort.abort();
    expect(await s.clock.settle(done, 100)).toBe('fault');
    expect(s.link.states(16)).toEqual([true, false]);
    expect(s.barrier.isSafe()).toBe(true);
  });

  it('forceOff cuts a running pulse and puts both coils in the guard', async () => {
    const s = await booted();
    const done = s.barrier.open('LEFT', s.signal);
    await s.clock.advance(100);
    s.barrier.forceOff();
    expect(s.barrier.isSafe()).toBe(false);
    expect(await s.clock.settle(done, 2000)).toBe('fault');
    await s.clock.until(() => s.barrier.isSafe(), 5000);
    expect(s.link.states(17)).toEqual([false]);
  });

  it('two opens of the same barrier never overlap', async () => {
    const s = await booted();
    const first = s.barrier.open('LEFT', s.signal);
    const second = s.barrier.open('LEFT', s.signal);
    await s.clock.settle(Promise.all([first, second]));
    expect(s.link.states(16)).toEqual([true, false, true, false]);
  });

  it('shutdown writes OFF to every coil with the budget and destroys the connection', async () => {
    const s = await booted();
    const done = s.barrier.open('LEFT', s.signal);
    await s.clock.advance(100);
    await s.clock.settle(s.barrier.shutdown(6000), 7000);
    expect(s.link.destroyed).toBe(1);
    expect(s.link.states(16).at(-1)).toBe(false);
    expect(s.link.states(17)).toEqual([false]);
    expect(s.barrier.isSafe()).toBe(true);
    await s.clock.settle(done, 3000);
  });

  it('shutdown gives up at the budget when ADAM is gone', async () => {
    const s = await booted();
    s.link.writeCoil = () => new Promise(() => undefined);
    await s.clock.settle(s.barrier.shutdown(6000), 7000);
    expect(s.clock.now).toBeLessThan(1_000 + 6_500);
  });

  it('refuses to open after shutdown', async () => {
    const s = await booted();
    await s.clock.settle(s.barrier.shutdown(1000), 2000);
    expect(await s.barrier.open('LEFT', s.signal)).toBe('fault');
  });
});
