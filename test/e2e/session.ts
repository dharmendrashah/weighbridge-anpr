import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';

const PTY = join(import.meta.dirname, 'term-runner.py');

export const KEY = {
  enter: '\r',
  esc: '\x1b',
  ctrlC: '\x03',
  ctrlD: '\x04',
  backspace: '\x7f',
  up: '\x1b[A',
} as const;

/** A command running in a real pseudo-terminal, read through a terminal emulator. */
export class PtySession {
  private readonly term: Terminal;
  private readonly child: ChildProcessWithoutNullStreams;
  private buffer = '';
  private pendingWrites = Promise.resolve();
  /** Number of "clear the whole screen" sequences seen (a repaint that flickers). */
  clears = 0;
  exit: { code: number; atMs: number } | null = null;
  readonly startedAt = Date.now();

  constructor(
    command: string[],
    readonly rows = 40,
    readonly cols = 120,
  ) {
    this.term = new Terminal({ rows, cols, allowProposedApi: true });
    this.child = spawn('python3', [PTY, String(rows), String(cols), ...command], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let index: number;
      while ((index = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        this.onLine(line);
      }
    });
    this.child.stderr.on('data', (c: Buffer) => process.stderr.write(c));
  }

  private onLine(line: string): void {
    const kind = line[0];
    const arg = line.slice(2);
    if (kind === 'O') {
      const bytes = Buffer.from(arg, 'base64');
      const text = bytes.toString('latin1');
      this.clears += text.split('\x1b[2J').length - 1 + (text.split('\x1b[3J').length - 1);
      this.pendingWrites = this.pendingWrites.then(
        () =>
          new Promise<void>((resolve) => {
            this.term.write(new Uint8Array(bytes), resolve);
          }),
      );
    } else if (kind === 'E') {
      this.exit = { code: Number(arg), atMs: Date.now() - this.startedAt };
    }
  }

  /** What is on the screen now, one string per row, trailing blanks removed. */
  async screen(): Promise<string> {
    await this.pendingWrites;
    const lines: string[] = [];
    const buffer = this.term.buffer.active;
    for (let y = 0; y < this.rows; y += 1)
      lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
    return lines.join('\n');
  }

  /** Everything the terminal holds, scrollback included. A resize reflows old lines, so a test of the resize looks here. */
  async everything(): Promise<string> {
    await this.pendingWrites;
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < buffer.length; y += 1)
      lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
    return lines.join('\n');
  }

  async waitFor(text: string, ms = 5000): Promise<string> {
    const end = Date.now() + ms;
    for (;;) {
      const screen = await this.screen();
      if (screen.includes(text)) return screen;
      if (Date.now() > end) throw new Error(`timed out waiting for "${text}". Screen:\n${screen}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  async waitGone(text: string, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while ((await this.screen()).includes(text)) {
      if (Date.now() > end) throw new Error(`"${text}" never left the screen`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /** Types keys. `gapMs` is the pause between them (0 = all at once, as a paste or a fast hand). */
  async type(keys: string | readonly string[], gapMs = 0): Promise<void> {
    const list = typeof keys === 'string' ? Array.from(keys) : keys;
    for (const key of list) {
      this.child.stdin.write(`W ${Buffer.from(key).toString('base64')}\n`);
      if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
    }
  }

  resize(rows: number, cols: number): void {
    this.child.stdin.write(`R ${String(rows)} ${String(cols)}\n`);
    this.pendingWrites = this.pendingWrites.then(() => {
      this.term.resize(cols, rows);
    });
  }

  hangUp(): void {
    this.child.stdin.write('C\n');
  }

  async waitExit(ms = 5000): Promise<{ code: number; atMs: number }> {
    const end = Date.now() + ms;
    while (this.exit === null) {
      if (Date.now() > end)
        throw new Error(`did not exit within ${String(ms)} ms. Screen:\n${await this.screen()}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    return this.exit;
  }

  async close(): Promise<void> {
    if (this.exit === null) {
      this.hangUp();
      await this.waitExit(3000).catch(() => undefined);
    }
    this.child.kill();
    this.term.dispose();
  }
}
