import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/tui/app.js';
import { ApiError } from '../../src/tui/api-client.js';
import { FakeApi, STATUS } from './fakes.js';

const FAST = { status: 15, stats: 15, events: 15 };
const BIG = { columns: 100, rows: 40 };

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 2000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function mount(api = new FakeApi(), options: { readonly?: boolean; size?: typeof BIG } = {}) {
  const view = render(
    <App api={api} readonly={options.readonly ?? false} size={options.size ?? BIG} pollMs={FAST} />,
  );
  unmount = view.unmount;
  const frame = () => view.lastFrame() ?? '';
  const seen = (text: string) => waitFor(() => frame().includes(text), text);
  const press = async (keys: string) => {
    for (const key of keys) {
      view.stdin.write(key);
      await new Promise((r) => setTimeout(r, 60));
    }
  };
  return { api, frame, seen, press, view };
}

describe('panes', () => {
  it('shows every pane for a cycle in progress', async () => {
    const { frame, seen } = mount();
    await seen('EVENTS');
    await seen('Kiosk answered');
    const text = frame();
    expect(text).toContain('WB-01');
    expect(text).toContain('RUNNING');
    expect(text).toContain('ADAM ● online');
    expect(text).toContain('relays safe');
    expect(text).toContain('uptime 3d 00:52');
    expect(text).toContain('AWAITING_WEIGHMENT');
    expect(text).toContain('MH12AB1234');
    expect(text).toContain('3:18 left to weigh');
    expect(text).toContain('Waiting for the weighment');
    expect(text).toContain('steps ▓▓▓▓▓░░ 5 of 7');
    expect(text).toContain('S2 ● HIGH');
    expect(text).toContain('S1 ○ low');
    expect(text).toContain('Kiosk ✓ 1s');
    expect(text).toContain('recent: MH12CD5678 (4:12 left)');
    expect(text).toContain('late-pass: none');

    expect(text).toContain('cycles 41 ✓ 38 ✗ 3 (weighment_timeout 2, vehicle_left 1)');
    expect(text).toContain('avg total 6:41');
    expect(text).toContain('led_failed side=RIGHT');
  });

  it('shows idle, HELD, pending OFF and unknown sensors', async () => {
    const api = new FakeApi();
    api.status_ = {
      ...STATUS,
      mode: 'HELD',
      cycle: null,
      adam: { online: false, lastOkAgeMs: null, relaySafe: false, pendingOff: [16, 17] },
      sensors: { ...STATUS.sensors, values: { S1: 'unknown', S2: 'unknown', S3: 'unknown' } },
    };
    const { frame, seen } = mount(api);
    await seen('HELD');
    const text = frame();
    expect(text).toContain('No cycle running');
    expect(text).toContain('ADAM ○ offline');
    expect(text).toContain('PENDING OFF 16,17');
    expect(text).toContain('S1 ? unknown');
  });

  it('shows DISCONNECTED when the controller goes away and recovers by itself', async () => {
    const api = new FakeApi();
    const { frame, seen } = mount(api);
    await seen('WB-01');
    api.down = true;
    await seen('DISCONNECTED');
    expect(frame()).toContain('AWAITING_WEIGHMENT');
    api.down = false;
    await waitFor(() => !frame().includes('DISCONNECTED'), 'reconnect');
  });

  it('says so when the controller was never reachable', async () => {
    const api = new FakeApi();
    api.down = true;
    const { seen } = mount(api);
    await seen('not reachable');
  });

  it('asks for a bigger terminal', async () => {
    const { frame, seen } = mount(new FakeApi(), { size: { columns: 80, rows: 24 } });
    await seen('terminal too small');
    expect(frame()).toContain('need 100x30');
  });
});

describe('actions', () => {
  it('opens a barrier only after y', async () => {
    const { api, press, seen, frame } = mount();
    await seen('WB-01');
    await press('l');
    await seen('Open the LEFT barrier');
    await press('n');
    expect(api.calls).toEqual([]);
    expect(frame()).not.toContain('[y] confirm');
    await press('r');
    await press('y');
    await seen('pulse ok');
    expect(api.calls).toEqual([['open', 'RIGHT']]);
  });

  it('open both reports each side', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('by');
    await seen('left ok, right fault');
    expect(api.calls).toEqual([['openBoth']]);
  });

  it('reset sends the cycle id that was on screen', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('xy');
    await seen('Reset cycle: done');
    expect(api.calls).toEqual([['reset', '8f3a1111-2222']]);
  });

  it('a stale cycle error is explained', async () => {
    const api = new FakeApi();
    api.failWith = new ApiError('stale_cycle', 409);
    const { press, seen } = mount(api);
    await seen('WB-01');
    await press('xy');
    await seen('the cycle has changed, look again');
  });

  it('a lost controller during an action is reported', async () => {
    const api = new FakeApi();
    api.failWith = new ApiError('shutting_down', 503);
    const { press, seen } = mount(api);
    await seen('WB-01');
    await press('ly');
    await seen('shutting down');
  });

  it('force finish needs the typed word FORCE', async () => {
    const { api, press, seen, frame } = mount();
    await seen('WB-01');
    await press('f');
    await seen('Type FORCE');
    await press('y\r');
    expect(api.calls).toEqual([]);
    expect(frame()).not.toContain('Type FORCE');

    await press('f');
    await seen('Type FORCE');
    await press('FORCE\r');
    await seen('Force finish');
    expect(api.calls).toEqual([['force', '8f3a1111-2222']]);
  });

  it('force finish is greyed and refused when no cycle allows it', async () => {
    const api = new FakeApi();
    api.status_ = { ...STATUS, cycle: { ...STATUS.cycle!, state: 'OPENING_ENTRY' } };
    const { press, seen, api: a } = mount(api);
    await seen('OPENING_ENTRY');
    await press('f');
    await seen('force finish: not available now');
    expect(a.calls).toEqual([]);
  });

  it('emergency is one confirmed call', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('e');
    await seen('open BOTH barriers');
    await press('y');
    await seen('held, cycle reset, left ok, right ok');
    expect(api.calls).toEqual([['emergency']]);
  });

  describe('ordered waiting', () => {
    interface Q {
      waiting: { plate: string; side: 'LEFT' | 'RIGHT'; position: number; waitingS: number }[];
      blocked: { reason: string } | null;
      stalled: { cause: string } | null;
      alerts: string[];
    }
    const waiting = (blocked: string | null = 'bridge_busy'): Q => ({
      waiting: [
        { plate: 'MH12ZZ9999', side: 'RIGHT', position: 1, waitingS: 12 },
        { plate: 'MH14YY0000', side: 'LEFT', position: 2, waitingS: 4 },
      ],
      blocked: blocked === null ? null : { reason: blocked },
      stalled: null,
      alerts: [],
    });
    const idleWith = (queue: Q, s2: 'low' | 'high' = 'low') => {
      const api = new FakeApi();
      api.status_ = {
        ...STATUS,
        cycle: null,
        queue,
        sensors: { ...STATUS.sensors, values: { S1: 'low', S2: s2, S3: 'low' } },
      };
      return api;
    };

    it('shows who is waiting and why', async () => {
      const { seen } = mount(idleWith(waiting()));
      await seen('waiting: 2 (next MH12ZZ9999)');
      await seen('MH12ZZ9999 is waiting: the bridge is still in use');
    });

    it('Call next is one confirmed call', async () => {
      const { api, press, seen } = mount(idleWith(waiting()));
      await seen('waiting: 2');
      await press('n');
      await seen('Call MH12ZZ9999 (RIGHT) now');
      await press('y');
      await seen('Call next: MH12ZZ9999 called');
      expect(api.calls).toEqual([['callNext', false]]);
    });

    it('Call next with S2 high needs the typed word FORCE', async () => {
      const { api, press, seen } = mount(idleWith(waiting(), 'high'));
      await seen('waiting: 2');
      await press('n');
      await seen('Type FORCE');
      await press('FORCE\r');
      await seen('Call next');
      expect(api.calls).toEqual([['callNext', true]]);
    });

    it('Skip names the plate being served, else the first in line', async () => {
      const { api, press, seen } = mount(idleWith(waiting()));
      await seen('waiting: 2');
      await press('o');
      await seen('Skip MH12ZZ9999 (RIGHT)');
      await press('y');
      await seen('Skip: done');
      expect(api.calls).toEqual([['skip', 'MH12ZZ9999', 'RIGHT']]);

      const served = mount(new FakeApi());
      await served.seen('WB-01');
      served.api.status_ = { ...STATUS, queue: waiting() };
      await served.seen('waiting: 2');
      await served.press('o');
      await served.seen(`Skip ${STATUS.cycle!.number}`);
    });

    it('Call next and Skip are greyed with nobody waiting, and without the queue', async () => {
      const { api, press, seen } = mount();
      await seen('WB-01');
      await press('n');
      await seen('call next: not available now');
      await press('o');
      await seen('skip: not available now');
      expect(api.calls).toEqual([]);
    });

    it('warns about a stuck line and a weight to check', async () => {
      const api = idleWith({
        ...waiting('exit_end_high'),
        stalled: { cause: 'exit_end_high' },
        alerts: ['check_weight', 'bridge_not_clearing'],
      });
      const { seen } = mount(api);
      await seen('The line is stuck (a truck is on the exit end)');
      await seen('CHECK THE WEIGHT');
      await seen('The bridge is not clearing');
    });
  });

  it('hold toggles by the mode on screen', async () => {
    const api = new FakeApi();
    const { press, seen } = mount(api);
    await seen('WB-01');
    await press('hy');
    await seen('Hold: mode HELD');
    api.status_ = { ...STATUS, mode: 'HELD' };
    await seen('HELD  ADAM');
    await press('h');
    await seen('Resume admissions');
    await press('y');
    await seen('Resume: mode RUNNING');
    expect(api.calls).toEqual([
      ['hold', true],
      ['hold', false],
    ]);
  });

  it('relays off', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('ky');
    await seen('pending 16,17');
    expect(api.calls).toEqual([['relaysOff']]);
  });

  it('guards: confirm, then a separate answer for the late-pass memory', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('gy');
    await seen('late-pass memory');
    await press('n');
    await seen('cooldown and recent cleared');
    await press('gyy');
    await seen('cooldown, recent and late-pass cleared');
    expect(api.calls).toEqual([
      ['guards', { cooldown: true, recent: true, lateWindow: false }],
      ['guards', { cooldown: true, recent: true, lateWindow: true }],
    ]);
  });

  it('guards: cancelling at the first prompt sends nothing', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('gx');
    expect(api.calls).toEqual([]);
  });

  it('LED: pick a side, type the text, trimmed to 20 characters; empty clears', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('tr');
    await seen('LED RIGHT: text');
    await press(`  ${'A'.repeat(40)}  \r`);
    await seen('LED RIGHT: written');
    await press('tl');
    await seen('LED LEFT: text');
    await press('\r');
    await seen('LED LEFT: cleared');
    expect(api.calls).toEqual([
      ['led', 'RIGHT', 'A'.repeat(20)],
      ['led', 'LEFT', ''],
    ]);
  });

  it('speaker plays on the chosen side', async () => {
    const { api, press, seen } = mount();
    await seen('WB-01');
    await press('sr');
    await seen('Speaker RIGHT: played');
    expect(api.calls).toEqual([['audio', 'RIGHT']]);
  });

  it('read-only mode refuses every action', async () => {
    const { api, press, seen } = mount(new FakeApi(), { readonly: true });
    await seen('READ-ONLY');
    for (const key of 'lrbxfehkgts') await press(key);
    await seen('read-only mode');
    expect(api.calls).toEqual([]);
  });

  it('actions are refused while disconnected and nothing was ever loaded', async () => {
    const api = new FakeApi();
    api.down = true;
    const { press, seen } = mount(api);
    await seen('not reachable');
    await press('l');
    await seen('not available now');
    expect(api.calls).toEqual([]);
  });
});

describe('read-only keys', () => {
  it('help and last cycles open an overlay that any key closes', async () => {
    const { press, seen, frame } = mount();
    await seen('WB-01');
    await press('?');
    await seen('EMERGENCY: hold admissions');
    await press('x');
    expect(frame()).not.toContain('any key closes');
    await press('\r');
    await seen('LAST CYCLES');
    await seen('MH12AB1234 LEFT 6:12 ✓');
    await press('x');
    expect(frame()).not.toContain('LAST CYCLES');
  });

  it('filters events by level and pauses', async () => {
    const { press, seen, frame } = mount();
    await seen('led_failed');
    await press('/warn\r');
    await waitFor(() => !frame().includes('Kiosk answered'), 'filter applied');
    expect(frame()).toContain('filter: warn');
    expect(frame()).toContain('led_failed');
    await press('p');
    await seen('(paused)');
  });
});
