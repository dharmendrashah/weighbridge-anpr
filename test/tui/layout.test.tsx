import { render } from 'ink-testing-library';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminStatus } from '../../src/admin-contract/index.js';
import { App } from '../../src/tui/app.js';
import { attention, eventText, platformOf } from '../../src/tui/guidance.js';
import { layoutFor } from '../../src/tui/layout.js';
import { FakeApi, STATUS } from './fakes.js';

const FAST = { status: 15, stats: 15, events: 15 };
const SMALLEST = { columns: 100, rows: 30 };

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mount(api: FakeApi, size = SMALLEST) {
  const view = render(<App api={api} readonly={false} size={size} pollMs={FAST} />);
  unmount = view.unmount;
  const frame = () => view.lastFrame() ?? '';
  const end = Date.now() + 2000;
  while (!frame().includes('EVENTS') || !frame().includes('WB-01')) {
    if (Date.now() > end) throw new Error(`no dashboard:\n${frame()}`);
    await sleep(10);
  }
  const press = async (keys: string) => {
    for (const key of keys) {
      view.stdin.write(key);
      await sleep(60);
    }
  };
  return { frame, press, view };
}

const lines = (text: string): number => text.split('\n').length;

const IDLE_OCCUPIED: AdminStatus = {
  ...STATUS,
  cycle: null,
  sensors: {
    readAgeMs: 100,
    values: { S1: 'low', S2: 'low', S3: 'high' },
    sinceChangeMs: { S1: 120000, S2: 120000, S3: 600000 },
    faulty: [],
    suspect: [],
  },
};

describe('a vehicle on the platform', () => {
  it('is said plainly in the cycle pane and in the messages', async () => {
    const api = new FakeApi();
    api.status_ = IDLE_OCCUPIED;
    const { frame, view } = await mount(api, { columns: 100, rows: 40 });
    await sleep(100);
    const text = frame();
    expect(text).toContain('VEHICLE ON THE PLATFORM (S3 high 10m)');
    expect(text).toContain('S3 has read HIGH for 10m with no cycle');
    view.unmount();
  });

  it('a fresh one is just a refusal notice, not a sensor fault', () => {
    const fresh: AdminStatus = {
      ...IDLE_OCCUPIED,
      sensors: { ...IDLE_OCCUPIED.sensors, sinceChangeMs: { S1: 1000, S2: 1000, S3: 5000 } },
    };
    const notes = attention(fresh, null).map((n) => n.text);
    expect(notes).toContain(
      'Vehicle on the platform (S3): new trucks are refused until it leaves.',
    );
  });

  it('is not claimed while a cycle runs (the truck is expected there)', () => {
    const notes = attention({ ...STATUS, cycle: STATUS.cycle }, null).map((n) => n.text);
    expect(notes.join(' ')).not.toMatch(/platform/i);
  });

  it('an idle platform with all sensors low is clear, mixed unknowns are unknown', () => {
    expect(
      platformOf({
        ...IDLE_OCCUPIED,
        sensors: { ...IDLE_OCCUPIED.sensors, values: { S1: 'low', S2: 'low' } },
      }).state,
    ).toBe('clear');
    expect(
      platformOf({
        ...IDLE_OCCUPIED,
        sensors: { ...IDLE_OCCUPIED.sensors, values: { S1: 'low', S2: 'unknown' } },
      }).state,
    ).toBe('unknown');
  });
});

describe('plain messages', () => {
  it('say what is wrong and what to do for each fault', () => {
    const broken: AdminStatus = {
      ...STATUS,
      cycle: null,
      mode: 'HELD',
      adam: { online: false, lastOkAgeMs: null, relaySafe: false, pendingOff: [16] },
      devices: {
        barrier: STATUS.devices.barrier,
        led: { LEFT: STATUS.devices.led.LEFT, RIGHT: { ok: false, ageMs: 4000 } },
        audio: { LEFT: { ok: false, ageMs: 4000 }, RIGHT: null },
        kiosk: { ok: false, ageMs: 4000 },
      },
    };
    const text = attention(broken, 'the controller is not reachable')
      .map((n) => n.text)
      .join('\n');
    expect(text).toContain('Lost contact with the controller');
    expect(text).toContain('ADAM unreachable: check its power and network cable');
    expect(text).toContain('Press K to force it OFF');
    expect(text).toContain('Press H to resume');
    expect(text).toContain('RIGHT LED sign did not answer (4s ago)');
    expect(text).toContain('LEFT speaker could not play');
    expect(text).toContain('Kiosk refused or did not answer');
  });

  it('are in order: errors before warnings before info', () => {
    const levels = attention(
      {
        ...STATUS,
        cycle: null,
        guards: { ...STATUS.guards, cooldownRemainingMs: 5000 },
        adam: { online: false, lastOkAgeMs: null, relaySafe: true, pendingOff: [] },
      },
      null,
    ).map((n) => n.level);
    expect(levels).toEqual(
      [...levels].sort((a, b) => 'error warn info'.indexOf(a) - 'error warn info'.indexOf(b)),
    );
  });

  it('shows the watchman problems in plain words, once', () => {
    const problem = (kind: string, level: 'stop' | 'check', message: string) => ({
      id: kind,
      kind,
      side: null,
      level,
      sinceMs: 1000,
      header: 'WB-01 · BOTH · KIOSK',
      where: 'x',
      what: 'x',
      means: 'x',
      todo: 'x',
      message,
      details: 'x',
    });
    const notes = attention(
      {
        ...STATUS,
        cycle: null,
        watchman: [
          problem('kiosk', 'stop', 'The kiosk computer is not answering.'),
          problem('led', 'check', 'The left sign cannot be reached.'),
          problem('adam', 'stop', 'The gate box is not answering.'),
        ],
      },
      null,
    );
    expect(notes).toContainEqual({ level: 'error', text: 'The kiosk computer is not answering.' });
    expect(notes).toContainEqual({ level: 'warn', text: 'The left sign cannot be reached.' });
    expect(notes.map((n) => n.text)).not.toContain('The gate box is not answering.');
  });

  it('says the booms must stay off while an end sensor is ignored', () => {
    const notes = attention(
      { ...STATUS, cycle: null, sensors: { ...STATUS.sensors, faulty: ['S3'] } },
      null,
    ).map((n) => n.text);
    expect(notes.join('\n')).toContain('S3 is being IGNORED');
    expect(notes.join('\n')).toContain('Booms must stay OFF');
  });

  it('no message at all when everything is fine', () => {
    const allLow: AdminStatus['sensors'] = {
      ...STATUS.sensors,
      values: { S1: 'low', S2: 'low', S3: 'low' },
    };
    expect(attention({ ...STATUS, cycle: null, sensors: allLow }, null)).toEqual([]);
  });

  it('events are told in words, unknown ones stay raw', () => {
    const at = (event: string, fields: Record<string, unknown> = {}) => ({
      seq: 1,
      ts: 'x',
      level: 'info' as const,
      event,
      fields,
    });
    expect(eventText(at('admission_rejected', { reason: 'pad_occupied' }))).toBe(
      'Truck refused: a sensor still reads a vehicle on the platform',
    );
    expect(eventText(at('barrier_pulse', { side: 'LEFT' }))).toBe('LEFT barrier opened');
    expect(eventText(at('something_new'))).toBeNull();
  });

  it('every event of a cycle has a sentence, and an abort says why', () => {
    const at = (event: string, fields: Record<string, unknown>) => ({
      seq: 1,
      ts: 'x',
      level: 'info' as const,
      event,
      fields: { vehicleNumber: 'TEST1234', side: 'LEFT', ...fields },
    });
    expect(eventText(at('cycle_aborted', { reason: 'vehicle_left', totalMs: 161269.2 }))).toBe(
      'Cycle STOPPED for TEST1234 after 161 s: the truck left before weighing',
    );
    expect(eventText(at('cycle_completed', { totalMs: 90000 }))).toBe(
      'Cycle finished for TEST1234 in 90 s',
    );
    expect(eventText(at('positioned', { waitedMs: 52719.2 }))).toBe(
      'TEST1234 is in position (waited 53 s)',
    );
    expect(eventText(at('kiosk_sent', { attempt: 2, result: 'failed' }))).toBe(
      'Kiosk did not acknowledge TEST1234 (try 2)',
    );
    expect(eventText(at('barrier_opened', { which: 'exit' }))).toBe(
      'Exit barrier opened for TEST1234',
    );
    expect(eventText(at('audio_play_failed', {}))).toBe(
      'LEFT speaker could not play: check the sound output',
    );
    for (const name of [
      'barrier_opened',
      'positioned',
      'kiosk_sent',
      'vehicle_pass',
      'led_show_ok',
      'led_show_failed',
      'audio_play_ok',
      'audio_play_failed',
      'cycle_forced',
      'clear_timeout',
    ]) {
      expect(eventText(at(name, {}))).not.toBeNull();
    }
  });
});

describe('the frame is shorter than the terminal', () => {
  it('layoutFor keeps one events row and counts the messages it had to hide', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      level: 'warn' as const,
      text: `note ${String(i)}`,
    }));
    for (const rows of [30, 31, 35, 40, 60]) {
      for (const count of [0, 1, 3, 8]) {
        const l = layoutFor(rows, many.slice(0, count));
        expect(l.eventRows).toBeGreaterThanOrEqual(1);
        expect(l.shown.length + l.hidden, `${String(count)} notes at ${String(rows)} rows`).toBe(
          count,
        );
      }
    }
    expect(layoutFor(30, many).hidden).toBeGreaterThan(0);
    expect(layoutFor(60, many).hidden).toBe(0);
  });

  const faults: [string, AdminStatus][] = [
    ['running', STATUS],
    ['idle', { ...STATUS, cycle: null }],
    ['occupied', IDLE_OCCUPIED],
    [
      'everything broken',
      {
        ...IDLE_OCCUPIED,
        mode: 'HELD',
        adam: { online: false, lastOkAgeMs: null, relaySafe: false, pendingOff: [16, 17] },
        devices: {
          barrier: STATUS.devices.barrier,
          led: { LEFT: { ok: false, ageMs: 1 }, RIGHT: { ok: false, ageMs: 1 } },
          audio: { LEFT: { ok: false, ageMs: 1 }, RIGHT: { ok: false, ageMs: 1 } },
          kiosk: { ok: false, ageMs: 1 },
        },
      },
    ],
  ];

  for (const [name, status] of faults) {
    for (const rows of [30, 34, 40]) {
      it(`${name}, ${String(rows)} rows: dashboard and every dialog stay under the height`, async () => {
        const api = new FakeApi();
        api.status_ = status;
        const { frame, press } = await mount(api, { columns: 100, rows });
        await sleep(150);
        expect(lines(frame()), 'dashboard').toBeLessThan(rows);
        for (const [key, text] of [
          ['l', 'Open the LEFT barrier'],
          ['t', 'LED sign: which side?'],
          ['g', 'Clear the cooldown'],
          ['/', 'Filter events'],
          ['?', 'HELP'],
          ['\r', 'LAST CYCLES'],
        ] as const) {
          if (key === 'l' && status.cycle === null && !status.adam.online) {
            // not allowed while ADAM is down; the key does nothing and the frame is still checked
          }
          await press(key);
          await sleep(60);
          expect(lines(frame()), `${text} (${name})`).toBeLessThan(rows);
          await press('\x1b');
          await sleep(60);
        }
      });
    }
  }

  it('a notice rides on the events title, so it adds no row', async () => {
    const { frame, press } = await mount(new FakeApi());
    const before = lines(frame());
    await press('ly');
    await sleep(200);
    expect(frame()).toContain('Open LEFT: pulse ok');
    expect(lines(frame())).toBe(before);
  });
});

describe('events after the controller restarted', () => {
  it('reads the list again from the start instead of continuing the old numbers', async () => {
    const api = new FakeApi();
    api.events_ = {
      events: [
        {
          seq: 90,
          ts: new Date().toISOString(),
          level: 'info',
          event: 'boot',
          fields: { version: '1' },
        },
      ],
      lastSeq: 90,
    };
    const { frame } = await mount(api, { columns: 100, rows: 40 });
    await sleep(100);
    expect(frame()).toContain('Controller started (version 1)');
    api.down = true;
    await sleep(100);
    api.events_ = {
      events: [
        {
          seq: 1,
          ts: new Date().toISOString(),
          level: 'info',
          event: 'boot',
          fields: { version: '2' },
        },
      ],
      lastSeq: 1,
    };
    api.down = false;
    await sleep(200);
    expect(frame()).toContain('Controller started (version 2)');
    expect(frame()).not.toContain('Controller started (version 1)');
  });
});

describe('keys and prompts', () => {
  it('Caps Lock does not matter for actions and answers', async () => {
    const api = new FakeApi();
    const { press } = await mount(api, { columns: 100, rows: 40 });
    await press('LY');
    await sleep(100);
    expect(api.calls).toContainEqual(['open', 'LEFT']);
  });

  it('keys arriving as one chunk are never taken as an action', async () => {
    const api = new FakeApi();
    const { view, frame } = await mount(api, { columns: 100, rows: 40 });
    view.stdin.write('ly');
    await sleep(200);
    expect(api.calls).toHaveLength(0);
    expect(frame()).not.toContain('Open the LEFT barrier');
  });

  it('a dialog open when the window shrinks is closed and only q works', async () => {
    const api = new FakeApi();
    const view = render(
      <App api={api} readonly={false} size={{ columns: 100, rows: 40 }} pollMs={FAST} />,
    );
    unmount = view.unmount;
    await sleep(100);
    view.stdin.write('l');
    await sleep(100);
    expect(view.lastFrame()).toContain('Open the LEFT barrier');
    view.rerender(
      <App api={api} readonly={false} size={{ columns: 80, rows: 20 }} pollMs={FAST} />,
    );
    await sleep(100);
    expect(view.lastFrame()).toContain('terminal too small');
    view.stdin.write('y');
    await sleep(100);
    expect(api.calls).toHaveLength(0);
  });

  it('a pasted line with a newline is submitted, control characters dropped', async () => {
    const api = new FakeApi();
    const { view } = await mount(api, { columns: 100, rows: 40 });
    await sleep(50);
    view.stdin.write('t');
    await sleep(80);
    view.stdin.write('l');
    await sleep(80);
    view.stdin.write('AB\tCD\r');
    await sleep(200);
    expect(api.calls).toContainEqual(['led', 'LEFT', 'ABCD']);
  });
});
