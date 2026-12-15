import { describe, expect, it } from 'vitest';
import { ArrivalLog } from '../../src/application/arrival-log.js';
import { FakeClock } from '../fakes/fake-clock.js';
import { RecordingLogger } from '../fakes/fakes.js';
import { createHarness } from '../fakes/harness.js';

function setup() {
  const clock = new FakeClock();
  const logger = new RecordingLogger();
  const log = new ArrivalLog({ clock, logger, goneAfterS: 10, repeatWithinS: 120 });
  return { clock, logger, log };
}

describe('ArrivalLog', () => {
  it('logs the first sight of a plate with how many are ahead of it', () => {
    const { log, logger } = setup();
    log.seen('A1', 'LEFT', 'busy');
    log.seen('B2', 'RIGHT', 'busy');
    const firsts = logger.entries.filter((e) => e.event === 'arrival_first');
    expect(firsts.map((e) => e.fields)).toMatchObject([
      { plate: 'A1', ahead: 0 },
      { plate: 'B2', ahead: 1 },
    ]);
  });

  it('measures the retry gap and how long a truck waited, once it is gone', () => {
    const { log, logger, clock } = setup();
    for (let i = 0; i < 4; i++) {
      log.seen('A1', 'LEFT', 'busy');
      clock.now += 2000;
    }
    clock.now += 11_000;
    log.seen('B2', 'LEFT', 'busy');
    const ended = logger.entries.find((e) => e.event === 'arrival_ended');
    expect(ended?.fields).toMatchObject({
      plate: 'A1',
      posts: 4,
      waitedS: 6,
      gapMinMs: 2000,
      gapMaxMs: 2000,
      gapAvgMs: 2000,
      lastResult: 'busy',
    });
  });

  it('notices a plate posted again soon after its own pass', () => {
    const { log, logger, clock } = setup();
    log.seen('A1', 'LEFT', 'accepted');
    log.passed('A1');
    clock.now += 30_000;
    log.seen('A1', 'LEFT', 'recent');
    expect(logger.find('arrival_repeat_after_pass')?.fields).toMatchObject({
      plate: 'A1',
      sincePassS: 30,
    });
  });

  it('does not flag a plate that comes back much later', () => {
    const { log, logger, clock } = setup();
    log.passed('A1');
    clock.now += 600_000;
    log.seen('A1', 'LEFT', 'accepted');
    expect(logger.find('arrival_repeat_after_pass')).toBeUndefined();
  });
});

describe('arrival log in the coordinator', () => {
  it('records every request without changing the answer', async () => {
    const h = createHarness();
    const first = await h.submit('A1', 'LEFT');
    const second = await h.submit('B2', 'RIGHT');
    expect(first.status).toBe('accepted');
    expect(second).toEqual({ status: 'rejected', reason: 'busy' });
    const arrivals = h.logger.entries.filter((e) => e.event === 'arrival_first');
    expect(arrivals.map((e) => e.fields.result)).toEqual(['accepted', 'busy']);
  });
});
