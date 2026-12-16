import { describe, expect, it } from 'vitest';
import {
  LEVEL_OF,
  PROBLEM_KINDS,
  wordsFor,
  type ProblemKind,
} from '../../src/application/watchman-messages.js';
import { createHarness, type Harness } from '../fakes/harness.js';

const sec = (n: number): number => n * 1000;

/** Moves time on, reading the sensors every 5 s and ticking the watchman every 30 s. */
async function run(
  h: Harness,
  w: ReturnType<Harness['watchman']>,
  seconds: number,
  each?: () => void,
  read = true,
): Promise<void> {
  for (let t = 0; t < seconds; t += 5) {
    if (read) await h.quarantine.read();
    each?.();
    if (t % 30 === 0) w.tick();
    h.clock.now += sec(5);
  }
  w.tick();
  await w.flush();
}

const fail = (h: Harness, key: Parameters<Harness['metrics']['device']>[0]): void =>
  h.metrics.device(key, false, 10, 'offline');
const ok = (h: Harness, key: Parameters<Harness['metrics']['device']>[0]): void =>
  h.metrics.device(key, true, 10);

describe('watchman: messages', () => {
  const contexts = [{ side: 'LEFT' as const }, { side: null }];
  it('keeps every message short, plain and complete', () => {
    for (const kind of PROBLEM_KINDS) {
      for (const base of contexts) {
        for (const ignored of [false, true]) {
          const w = wordsFor(kind, { ...base, ignored, minutes: 15, hours: 3 });
          expect(w.where).toMatch(/^[A-Z0-9 ()]+$/);
          for (const text of [w.what, w.means, w.todo, w.fixed]) {
            expect(text.length).toBeGreaterThan(0);
            expect(text.split(/\s+/).length).toBeLessThanOrEqual(40);
            expect(text).not.toMatch(/\b(TCP|telnet|sensor_|timeout|relay|HTTP|DI\d)\b/);
          }
          for (const text of [w.what, w.means]) {
            expect(text.split(/(?<=[.?!])\s+/).length).toBeLessThanOrEqual(3);
          }
        }
      }
    }
  });

  it('gives every problem a level', () => {
    for (const kind of PROBLEM_KINDS) expect(['stop', 'check']).toContain(LEVEL_OF[kind]);
  });

  it('names the side the problem is on', () => {
    expect(wordsFor('boom', { side: 'RIGHT' }).todo).toContain('right boom');
    expect(wordsFor('led', { side: 'LEFT' }).what).toContain('left sign');
  });

  it('tells the operator to keep the booms down when an eye is ignored', () => {
    expect(wordsFor('end_stuck', { side: 'LEFT', ignored: true }).todo).toContain('booms down');
  });
});

describe('watchman: devices', () => {
  it('stays quiet for a failure shorter than deviceDownAfterS', async () => {
    const h = createHarness();
    const w = h.watchman();
    fail(h, 'led.LEFT');
    await run(h, w, 40);
    expect(w.problems()).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('raises a sign problem after 60 s, once, and pushes it', async () => {
    const h = createHarness();
    const w = h.watchman();
    fail(h, 'led.RIGHT');
    await run(h, w, 120, () => fail(h, 'led.RIGHT'));
    const problems = w.problems();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ kind: 'led', side: 'RIGHT', level: 'check' });
    expect(problems[0]?.header).toBe('WB-TEST · RIGHT · LED SIGN');
    expect(problems[0]?.where).toBe('LED SIGN');
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatch(
      /^CHECK: WB-TEST · RIGHT · LED SIGN \| WHAT: .*right sign \(10\.0\.0\.27\).* \| WHY: .* \| HOW: 1\) /,
    );
    expect(h.logger.find('watchman_raised')).toBeDefined();
  });

  it('clears after the device has been fine for clearAfterS and says so', async () => {
    const h = createHarness();
    const w = h.watchman();
    fail(h, 'audio.LEFT');
    await run(h, w, 120, () => fail(h, 'audio.LEFT'));
    expect(w.problems()).toHaveLength(1);
    await run(h, w, 15, () => ok(h, 'audio.LEFT'));
    expect(w.problems()).toHaveLength(1);
    await run(h, w, 60, () => ok(h, 'audio.LEFT'));
    expect(w.problems()).toEqual([]);
    expect(h.sent.at(-1)).toMatch(/^FIXED: WB-TEST · LEFT · SPEAKER \| /);
    expect(h.logger.find('watchman_cleared')).toBeDefined();
  });

  it('reminds every reminderEveryS', async () => {
    const h = createHarness();
    const w = h.watchman();
    const f = (): void => fail(h, 'kiosk');
    await run(h, w, 120, f);
    expect(h.sent).toHaveLength(1);
    await run(h, w, 1800, f);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]).toMatch(/^STILL OPEN 30 min\. STOP: WB-TEST · BOTH · KIOSK \| WHAT: /);
  });

  it('a kiosk problem stops trucks, a boom problem too', async () => {
    const h = createHarness();
    const w = h.watchman();
    const f = (): void => {
      fail(h, 'kiosk');
      fail(h, 'boom.LEFT');
    };
    await run(h, w, 120, f);
    expect(w.problems().map((p) => [p.kind, p.level])).toEqual([
      ['kiosk', 'stop'],
      ['boom', 'stop'],
    ]);
  });

  it('shows only the gate box when it is down, then the rest after it recovers', async () => {
    const h = createHarness();
    const w = h.watchman();
    const f = (): void => {
      fail(h, 'adam.read');
      fail(h, 'boom.LEFT');
    };
    await run(h, w, 120, f, false);
    expect(w.problems().map((p) => p.kind)).toEqual(['adam']);
    expect(h.sent).toHaveLength(1);
    await run(h, w, 120, () => {
      ok(h, 'adam.read');
      fail(h, 'boom.LEFT');
    });
    expect(w.problems().map((p) => p.kind)).toEqual(['boom']);
  });

  it('never sends more than the hourly limit', async () => {
    const h = createHarness();
    const w = h.watchman({ reminderEveryS: 60, clearAfterS: 0 });
    for (let i = 0; i < 30; i++) {
      fail(h, 'kiosk');
      await run(h, w, 70, () => fail(h, 'kiosk'));
    }
    expect(h.sent.length).toBeLessThanOrEqual(20);
    expect(h.logger.find('watchman_push_dropped')).toBeDefined();
  });

  it('a failing notifier never breaks the watchman', async () => {
    const h = createHarness();
    const w = h.watchman({}, false);
    fail(h, 'kiosk');
    await run(h, w, 120, () => fail(h, 'kiosk'));
    expect(w.problems()).toHaveLength(1);
  });
});

describe('watchman: sensors', () => {
  it('reports a stuck end eye, then one that is being ignored', async () => {
    const h = createHarness({}, 900);
    const w = h.watchman({ sensorStuckS: 300 });
    h.sensors.set('low', 'high', 'low');
    await run(h, w, 400);
    expect(w.problems()[0]).toMatchObject({ kind: 'end_stuck', side: 'LEFT' });
    expect(w.problems()[0]?.todo).not.toContain('booms down');
    await run(h, w, 600);
    expect(w.problems()[0]?.todo).toContain('booms down');
  });

  it('maps S3 to the right side', async () => {
    const h = createHarness();
    const w = h.watchman({ sensorStuckS: 300 });
    h.sensors.set('low', 'low', 'high');
    await run(h, w, 400);
    expect(w.problems()[0]).toMatchObject({ kind: 'end_stuck', side: 'RIGHT' });
  });

  it('reports a middle eye that never lets go', async () => {
    const h = createHarness();
    const w = h.watchman({ sensorStuckS: 300 });
    h.sensors.set('high', 'low', 'low');
    await run(h, w, 400);
    expect(w.problems().map((p) => p.kind)).toContain('middle_stuck');
    expect(w.problems()[0]?.level).toBe('stop');
  });

  it('ignores readings taken while a truck is being weighed', async () => {
    const h = createHarness();
    const w = h.watchman({ sensorStuckS: 60 });
    h.truckOn();
    expect((await h.submit('A1', 'LEFT')).status).toBe('rejected');
    h.sensors.empty();
    expect((await h.submit('A1', 'LEFT')).status).toBe('accepted');
    h.truckOn();
    await run(h, w, 300);
    expect(w.problems().filter((p) => p.kind.endsWith('stuck'))).toEqual([]);
  });

  it('reports three position timeouts in a row as a dead middle eye', async () => {
    const h = createHarness();
    const w = h.watchman();
    for (let i = 0; i < 3; i++) {
      h.sensors.empty();
      await h.clock.advance(sec(15));
      expect((await h.submit(`A${i}`, 'LEFT')).status).toBe('accepted');
      await h.idle(sec(400));
      await h.clock.advance(sec(15));
    }
    w.tick();
    expect(w.problems().map((p) => p.kind)).toContain('middle_dead');
  });

  it('does not call it a stuck eye when it is only trucks turned away briefly', async () => {
    const h = createHarness();
    const w = h.watchman();
    h.sensors.set('low', 'high', 'low');
    expect((await h.submit('A1', 'LEFT')).status).toBe('rejected');
    await run(h, w, 120);
    expect(w.problems().map((p) => p.kind)).not.toContain('turned_away');
  });

  it('says trucks are being turned away when it goes on for refusedAfterS', async () => {
    const h = createHarness();
    const w = h.watchman({ refusedAfterS: 100, sensorStuckS: 5000 });
    h.sensors.set('low', 'high', 'low');
    await run(h, w, 200, () => void h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT'));
    expect(w.problems().map((p) => p.kind)).toContain('turned_away');
  });

  it('hides turned_away when an eye problem is already shown', async () => {
    const h = createHarness();
    const w = h.watchman({ refusedAfterS: 100, sensorStuckS: 150 });
    h.sensors.set('low', 'high', 'low');
    await run(h, w, 300, () => void h.coordinator.submitVehicle(h.vehicle('A1'), 'LEFT'));
    expect(w.problems().map((p) => p.kind)).toEqual(['end_stuck']);
  });
});

describe('watchman: no vehicle', () => {
  const kinds = (w: ReturnType<Harness['watchman']>): ProblemKind[] =>
    w.problems().map((p) => p.kind);

  it('is raised after noVehicleAfterS with nothing seen', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 600 });
    await run(h, w, 700);
    expect(kinds(w)).toEqual(['no_vehicle']);
    expect(w.problems()[0]?.what).toContain('since the controller started');
  });

  it('is off when noVehicleAfterS is 0', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 0 });
    await run(h, w, 20_000);
    expect(kinds(w)).toEqual([]);
  });

  it('is restarted by an ANPR request', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 600 });
    await run(h, w, 500);
    await h.submit('A1', 'LEFT');
    await h.idle(sec(400));
    await run(h, w, 400);
    expect(kinds(w)).toEqual([]);
  });

  it('is restarted by a truck on the middle eye', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 600, sensorStuckS: 5000 });
    await run(h, w, 500);
    h.sensors.set('high', 'low', 'low');
    await run(h, w, 5);
    h.sensors.empty();
    await run(h, w, 500);
    expect(kinds(w)).toEqual([]);
  });

  it('does not count quiet hours', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 600 });
    h.setQuiet(true);
    await run(h, w, 2000);
    expect(kinds(w)).toEqual([]);
    h.setQuiet(false);
    await run(h, w, 500);
    expect(kinds(w)).toEqual([]);
    await run(h, w, 300);
    expect(kinds(w)).toEqual(['no_vehicle']);
  });

  it('is not shown while the gate box is down', async () => {
    const h = createHarness();
    const w = h.watchman({ noVehicleAfterS: 600 });
    await run(h, w, 700, () => fail(h, 'adam.read'), false);
    expect(kinds(w)).toEqual(['adam']);
  });
});

describe('watchman: run loop', () => {
  it('ticks on its own and stops when told', async () => {
    const h = createHarness();
    const w = h.watchman();
    const stop = new AbortController();
    const done = w.run(stop.signal);
    fail(h, 'kiosk');
    for (let t = 0; t < 120; t += 30) {
      fail(h, 'kiosk');
      await h.clock.advance(sec(30));
    }
    await w.flush();
    expect(w.problems()).toHaveLength(1);
    stop.abort();
    await h.clock.settle(done);
  });

  it('logs an error and keeps going when a tick throws', async () => {
    const h = createHarness();
    const w = h.watchman();
    let calls = 0;
    h.metrics.deviceStats = () => {
      calls += 1;
      throw new Error('boom');
    };
    const stop = new AbortController();
    const done = w.run(stop.signal);
    await h.clock.advance(sec(100));
    expect(calls).toBeGreaterThan(1);
    expect(h.logger.find('watchman_error')).toBeDefined();
    stop.abort();
    await h.clock.settle(done);
  });
});

describe('watchman: where, what, why, how', () => {
  it('names the truck that came while the sign was failing', async () => {
    const h = createHarness();
    const w = h.watchman();
    fail(h, 'led.LEFT');
    await run(h, w, 40, () => fail(h, 'led.LEFT'));
    h.metrics.admission('accepted', { plate: '4132', side: 'RIGHT' });
    await run(h, w, 120, () => fail(h, 'led.LEFT'));
    const text = w.problems()[0]?.message ?? '';
    expect(text).toMatch(
      /WHY: Truck 4132 \(RIGHT\) came \d+ min ago, but we could not show it on the left sign\./,
    );
    expect(text).toContain('wb-controller bench led left TEST');
  });

  it('does not blame a truck that came before the sign failed', async () => {
    const h = createHarness();
    const w = h.watchman();
    h.metrics.admission('accepted', { plate: '4132', side: 'RIGHT' });
    h.clock.now += sec(600);
    fail(h, 'led.RIGHT');
    await run(h, w, 120, () => fail(h, 'led.RIGHT'));
    expect(w.problems()[0]?.means).toBe('Drivers cannot read the words on this sign.');
  });

  it('says which sensor, which input and which side', async () => {
    const h = createHarness();
    const w = h.watchman();
    const kinds = ['end_stuck'];
    h.sensors.snapshot = { middle: 'low', ends: ['high', 'low'] };
    await run(h, w, 960);
    const p = w.problems().find((x) => kinds.includes(x.kind));
    expect(p?.header).toBe('WB-TEST · LEFT · POSITION SENSOR S1');
    expect(p?.what).toContain('S1 (ADAM input 2)');
    expect(p?.message).toMatch(/^CHECK: .* \| WHAT: .* \| WHY: .* \| HOW: 1\) /);
  });
});
