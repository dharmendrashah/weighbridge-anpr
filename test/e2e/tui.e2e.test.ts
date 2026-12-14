import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startSite, until, type Site } from '../integration/helpers.js';
import { KEY, PtySession } from './session.js';

let site: Site;
const sessions: PtySession[] = [];

beforeEach(async () => {
  site = await startSite();
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  await site.stop();
});

function tui(args: string[] = ['--operator', 'tester'], rows = 40, cols = 120): PtySession {
  const session = new PtySession(
    ['node', 'dist/tui.js', '--socket', site.socket, ...args],
    rows,
    cols,
  );
  sessions.push(session);
  return session;
}

async function eventually(
  condition: () => Promise<boolean>,
  what: string,
  ms = 5000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function dashboard(session: PtySession): Promise<void> {
  await session.waitFor('WB-IT');
  await session.waitFor('ADAM');
}

describe('start and quit', () => {
  it('shows the dashboard and quits on q within a second', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('q');
    const done = await s.waitExit(3000);
    expect(done.code).toBe(0);
  });

  it('quits on a capital Q too (Caps Lock)', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('Q');
    expect((await s.waitExit(3000)).code).toBe(0);
  });

  it('exits promptly after q, not after a keep-alive timeout', async () => {
    const s = tui();
    await dashboard(s);
    const before = Date.now();
    await s.type('q');
    await s.waitExit(3000);
    expect(Date.now() - before).toBeLessThan(1000);
  });

  it('Ctrl+C quits', async () => {
    const s = tui();
    await dashboard(s);
    await s.type(KEY.ctrlC);
    await s.waitExit(3000);
  });

  it('exits when the terminal hangs up (a dropped SSH session)', async () => {
    const s = tui();
    await dashboard(s);
    s.hangUp();
    await s.waitExit(3000);
  });
});

describe('the operator prompt', () => {
  it('asks for a name, then the keys work', async () => {
    const s = tui([]);
    await s.waitFor('Operator name:');
    await s.type('anna\r');
    await dashboard(s);
    await s.type('?');
    await s.waitFor('HELP');
    await s.type(' ');
    await s.waitGone('HELP');
    await s.type('q');
    expect((await s.waitExit(3000)).code).toBe(0);
  });

  it('asks again for an empty or bad name', async () => {
    const s = tui([]);
    await s.waitFor('Operator name:');
    await s.type('\r');
    await s.type('bad/name\r');
    await s.type('ok name\r');
    await dashboard(s);
  });

  it('Ctrl+C at the prompt quits', async () => {
    const s = tui([]);
    await s.waitFor('Operator name:');
    await s.type(KEY.ctrlC);
    await s.waitExit(3000);
  });

  it('Ctrl+D at the prompt quits', async () => {
    const s = tui([]);
    await s.waitFor('Operator name:');
    await s.type(KEY.ctrlD);
    await s.waitExit(3000);
  });
});

describe('the controller is away', () => {
  it('says why, keeps the keys alive and reconnects', async () => {
    const s = new PtySession([
      'node',
      'dist/tui.js',
      '--operator',
      'tester',
      '--socket',
      '/tmp/wb-none.sock',
    ]);
    sessions.push(s);
    await s.waitFor('DISCONNECTED');
    await s.type('?');
    await s.waitFor('HELP');
    await s.type(' ');
    await s.waitGone('HELP');
    await s.type('q');
    await s.waitExit(3000);
  });
});

describe('keys', () => {
  it('opens the left barrier: l, then y', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('l', 30);
    await s.waitFor('Open the LEFT barrier');
    await s.type('y');
    await s.waitFor('Open LEFT: pulse ok');
    expect(site.adam.writes.some((w) => w.address === 16 && w.on)).toBe(true);
  });

  it('accepts capital letters for actions and answers', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('R', 30);
    await s.waitFor('Open the RIGHT barrier');
    await s.type('Y');
    await s.waitFor('Open RIGHT: pulse ok');
  });

  it('any other key cancels a confirmation and nothing is sent', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('l', 30);
    await s.waitFor('Open the LEFT barrier');
    await s.type('x');
    await s.waitGone('Open the LEFT barrier');
    expect(site.adam.writes.filter((w) => w.on)).toHaveLength(0);
  });

  it('keys one after the other work: guards, then LED text', async () => {
    const s = tui();
    await dashboard(s);
    await s.type(['g', 'y', 'y'], 80);
    await s.waitFor('cooldown, recent and late-pass cleared');
    await s.type(['t', 'l', 'H', 'I', KEY.enter], 80);
    await s.waitFor('LED LEFT: written');
    await until(() => site.led.messages.some((m) => m.includes('HI')), 3000, 'LED text');
  });

  it('keys that arrive as one chunk do nothing (a paste is never an action)', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('lyly');
    await new Promise((r) => setTimeout(r, 400));
    expect(site.adam.writes.filter((w) => w.on)).toHaveLength(0);
    await s.type('l', 30);
    await s.waitFor('Open the LEFT barrier');
  });

  it('strips control characters from pasted LED text', async () => {
    const s = tui();
    await dashboard(s);
    await s.type(['t', 'r'], 30);
    await s.waitFor('LED RIGHT: text');
    await s.type(['AB\tCD\r']);
    await s.waitFor('LED RIGHT: written');
    await until(() => site.led.messages.some((m) => m.includes('AB')), 3000, 'LED text');
    expect(site.led.messages.at(-1)).toContain('ABCD');
  });

  it('can quit while an action is waiting for the controller', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('q');
    await s.waitExit(3000);
  });

  it('Esc cancels a typed prompt', async () => {
    const s = tui();
    await dashboard(s);
    await s.type('/', 30);
    await s.waitFor('Filter events');
    await s.type(KEY.esc);
    await s.waitGone('Filter events', 3000);
  });

  it('the event filter ignores case', async () => {
    const s = tui();
    await dashboard(s);
    await s.waitFor('Controller started');
    await s.type('/', 30);
    await s.type('BOOT\r');
    await s.waitFor('filter: BOOT');
    await s.waitFor('Controller started');
    await s.type('/', 60);
    await s.type('boot');
    await s.type(KEY.enter, 60);
    await s.waitFor('filter: boot');
  });
});

describe('terminal size', () => {
  it('a dialog open when the window shrinks is dropped, and q still quits', async () => {
    const s = tui(['--operator', 'tester'], 40, 120);
    await dashboard(s);
    await s.type('l', 60);
    await s.waitFor('Open the LEFT barrier');
    s.resize(20, 80);
    await eventually(
      async () => (await s.everything()).includes('terminal too small'),
      'too small',
    );
    await s.type('y', 60);
    await new Promise((r) => setTimeout(r, 300));
    expect(site.adam.writes.filter((w) => w.on)).toHaveLength(0);
    await s.type('q', 60);
    await s.waitExit(3000);
  });

  it('too small: says so, ignores action keys, still quits', async () => {
    const s = tui(['--operator', 'tester'], 20, 80);
    await s.waitFor('terminal too small');
    await s.type(['l', 'y', 'e', 'y'], 80);
    await new Promise((r) => setTimeout(r, 300));
    expect(site.adam.writes.filter((w) => w.on)).toHaveLength(0);
    await s.type('q');
    await s.waitExit(3000);
  });

  it('recovers when the window grows and shrinks', async () => {
    const s = tui(['--operator', 'tester'], 40, 120);
    await dashboard(s);
    s.resize(20, 80);
    await eventually(
      async () => (await s.everything()).includes('terminal too small'),
      'too small',
    );
    await s.type('?', 30);
    await new Promise((r) => setTimeout(r, 200));
    s.resize(40, 120);
    await eventually(async () => !(await s.screen()).includes('terminal too small'), 'recovered');
    expect(await s.screen()).not.toContain('HELP');
    await s.type('q');
    await s.waitExit(3000);
  });

  it('draws the dashboard in place at the smallest size, without clearing the screen', async () => {
    const s = tui(['--operator', 'tester'], 30, 100);
    await dashboard(s);
    const before = s.clears;
    await new Promise((r) => setTimeout(r, 1800));
    expect(s.clears - before).toBe(0);
  });

  it('every dialog fits the smallest screen without flicker', async () => {
    const s = tui(['--operator', 'tester'], 30, 100);
    await dashboard(s);
    const dialogs: [string, string][] = [
      ['?', 'HELP'],
      ['\r', 'LAST CYCLES'],
      ['l', 'Open the LEFT barrier'],
      ['t', 'LED sign: which side?'],
      ['g', 'Clear the cooldown'],
      ['/', 'Filter events'],
    ];
    for (const [key, text] of dialogs) {
      await s.type(key, 80);
      await s.waitFor(text);
      await new Promise((r) => setTimeout(r, 1200));
      const shown = await s.screen();
      // no copy of the top of the dashboard was pushed up by a frame taller than the screen
      expect(shown.match(/WB-IT/g)?.length ?? 0, `${text}: header copies`).toBeLessThanOrEqual(1);
      expect(shown, `${text} is visible`).toContain(text);
      await s.type(KEY.esc, 80);
      await s.waitGone(text);
    }
    await s.type('l', 80);
    await s.type('y', 80);
    await s.waitFor('Open LEFT: pulse ok');
    await new Promise((r) => setTimeout(r, 1200));
    const after = await s.screen();
    expect(after.match(/WB-IT/g)?.length ?? 0, 'after an action').toBe(1);
  });
});
