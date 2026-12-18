import { describe, expect, it } from 'vitest';
import { BackendProbe } from '../../src/application/backend-probe.js';
import { FakeClock } from '../fakes/fake-clock.js';
import { RecordingLogger } from '../fakes/fakes.js';

function setup() {
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  const state = { up: true };
  const probe = new BackendProbe({
    reachable: () => Promise.resolve(state.up),
    clock,
    logger,
    intervalMs: 60_000,
    firstDelayMs: 10_000,
  });
  return { clock, logger, state, probe };
}

describe('BackendProbe', () => {
  it('says nothing while the backend answers', async () => {
    const { logger, probe } = setup();
    await probe.tick();
    await probe.tick();
    expect(logger.events()).toEqual([]);
  });

  it('one failed check is not an outage', async () => {
    const { logger, state, probe } = setup();
    state.up = false;
    await probe.tick();
    state.up = true;
    await probe.tick();
    expect(logger.events()).toEqual([]);
  });

  it('two failed checks in a row are an outage that began at the first one', async () => {
    const { clock, logger, state, probe } = setup();
    state.up = false;
    await probe.tick();
    const first = clock.wallIso();
    await clock.advance(60_000);
    await probe.tick();
    expect(logger.find('backend_unreachable')).toMatchObject({
      level: 'warn',
      fields: { since: first },
    });
  });

  it('logs the outage once, then the recovery', async () => {
    const { logger, state, probe } = setup();
    state.up = false;
    await probe.tick();
    await probe.tick();
    await probe.tick();
    expect(logger.events()).toEqual(['backend_unreachable']);
    state.up = true;
    await probe.tick();
    await probe.tick();
    expect(logger.events()).toEqual(['backend_unreachable', 'backend_reachable']);
    expect(logger.find('backend_reachable')?.fields).toHaveProperty('since');
  });

  it('checks after the first delay, then on the interval', async () => {
    const { clock, state, probe } = setup();
    let checks = 0;
    state.up = true;
    const counting = new BackendProbe({
      reachable: () => {
        checks += 1;
        return Promise.resolve(true);
      },
      clock,
      logger: new RecordingLogger(),
      intervalMs: 60_000,
      firstDelayMs: 10_000,
    });
    expect(probe).toBeDefined();
    const stop = new AbortController();
    const running = counting.run(stop.signal);
    await clock.advance(9_000);
    expect(checks).toBe(0);
    await clock.advance(2_000);
    expect(checks).toBe(1);
    await clock.advance(60_000);
    expect(checks).toBe(2);
    stop.abort();
    await running;
  });
});
