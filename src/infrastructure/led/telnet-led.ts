import { createConnection } from 'node:net';
import type { LedDisplay } from '../../application/ports/led-display.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';
import { Mutex } from '../mutex.js';

export interface LedUnit {
  readonly host: string;
  readonly port: number;
}

/** The sign is 20 characters wide. */
const MAX_TEXT = 20;
/** The sign negotiates telnet options on connect. Write once it has been quiet this long... */
const QUIET_MS = 300;
/** ...or this long after connecting, whichever comes first. */
const NEGOTIATION_MAX_MS = 1000;

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;

/** Refuses every telnet option the sign asks for. Returns the reply bytes. */
function refuseOptions(data: Buffer): Buffer {
  const reply: number[] = [];
  for (let i = 0; i + 2 < data.length; i += 1) {
    const verb = data[i + 1];
    const option = data[i + 2];
    if (data[i] !== IAC || option === undefined) continue;
    if (verb === DO) reply.push(IAC, WONT, option);
    else if (verb === WILL) reply.push(IAC, DONT, option);
    else continue;
    i += 2;
  }
  return Buffer.from(reply);
}

/** `!row1@row2` in ASCII. The two separators cannot appear inside a row. */
export function ledMessage(row1: string, row2: string): Buffer {
  const clean = (text: string): string =>
    text
      .replace(/[!@]/g, ' ')
      .replace(/[^\x20-\x7e]/g, '?')
      .trim()
      .slice(0, MAX_TEXT);
  return Buffer.from(`!${clean(row1)}@${clean(row2)}`, 'ascii');
}

/** After our FIN, how long to wait for the sign to hang up before dropping the connection. */
const HANGUP_GRACE_MS = 300;

function send(unit: LedUnit, message: Buffer, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: unit.host, port: unit.port });
    const timers: NodeJS.Timeout[] = [];
    let quiet: NodeJS.Timeout | undefined;
    let written = false;
    let done = false;

    const finish = (error?: Error): void => {
      if (done) return;
      done = true;
      clearTimeout(quiet);
      timers.forEach(clearTimeout);
      socket.destroy();
      if (error === undefined) resolve();
      else reject(error);
    };
    timers.push(
      setTimeout(() => {
        finish(written ? undefined : new Error(`timed out after ${String(timeoutMs)} ms`));
      }, timeoutMs),
    );

    const write = (): void => {
      clearTimeout(quiet);
      if (written || done) return;
      written = true;
      socket.end(message, () => {
        timers.push(setTimeout(finish, HANGUP_GRACE_MS));
      });
    };

    socket.on('error', finish);
    socket.on('close', () => {
      if (written) finish();
      else finish(new Error('connection closed before the text was written'));
    });
    socket.on('connect', () => {
      timers.push(setTimeout(write, NEGOTIATION_MAX_MS));
      quiet = setTimeout(write, QUIET_MS);
    });
    socket.on('data', (data: Buffer) => {
      if (written) return;
      const reply = refuseOptions(data);
      if (reply.length > 0) socket.write(reply);
      clearTimeout(quiet);
      quiet = setTimeout(write, QUIET_MS);
    });
  });
}

/**
 * LED sign over telnet: connect, let the sign finish its option negotiation, write
 * `!row1@row2`, close. Same wire behaviour as the reference's telnet driver
 * (hardware/led_display.py). One write at a time per sign.
 */
export class TelnetLed implements LedDisplay {
  private readonly locks: Record<Side, Mutex> = { LEFT: new Mutex(), RIGHT: new Mutex() };

  constructor(
    private readonly units: Readonly<Record<Side, LedUnit>>,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
  ) {}

  show(side: Side, row1: string, row2 = ''): Promise<'ok' | 'failed'> {
    return this.write(side, row1, row2);
  }

  clear(side: Side): Promise<'ok' | 'failed'> {
    return this.write(side, '', '');
  }

  private write(side: Side, row1: string, row2: string): Promise<'ok' | 'failed'> {
    return this.locks[side].run(async () => {
      try {
        await send(this.units[side], ledMessage(row1, row2), this.timeoutMs);
        return 'ok';
      } catch (error) {
        this.logger.warn('led_error', { side, error: String(error) });
        return 'failed';
      }
    });
  }
}

export class DisabledLed implements LedDisplay {
  show(): Promise<'ok'> {
    return Promise.resolve('ok');
  }
  clear(): Promise<'ok'> {
    return Promise.resolve('ok');
  }
}
