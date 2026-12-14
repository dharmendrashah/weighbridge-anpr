import { Agent, request } from 'node:http';
import type { LedDisplay } from '../../application/ports/led-display.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';
import { Mutex } from '../mutex.js';

export interface LedUnit {
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly password: string;
}

const MAX_TEXT = 30;
const TOKEN = /token=\s*([0-9A-Za-z]+)/;
const noPool = new Agent({ keepAlive: false });

interface Reply {
  readonly status: number;
  readonly body: string;
}

function post(
  unit: LedUnit,
  path: string,
  body: string,
  timeoutMs: number,
  extra: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: unit.host,
        port: unit.port,
        path,
        method: 'POST',
        agent: noPool,
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          Connection: 'close',
          ...extra,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('latin1') });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** Huidu sign over its own HTTP form protocol: a fresh login before every write, both rows always sent. */
export class HuiduLed implements LedDisplay {
  private readonly locks: Record<Side, Mutex> = { LEFT: new Mutex(), RIGHT: new Mutex() };

  constructor(
    private readonly units: Readonly<Record<Side, LedUnit>>,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
  ) {}

  show(side: Side, text: string): Promise<'ok' | 'failed'> {
    return this.write(side, text, '');
  }

  clear(side: Side): Promise<'ok' | 'failed'> {
    return this.write(side, '', '');
  }

  private write(side: Side, row1: string, row2: string): Promise<'ok' | 'failed'> {
    return this.locks[side].run(async () => {
      const unit = this.units[side];
      try {
        const login = await post(
          unit,
          '/',
          new URLSearchParams([
            ['SBM', '0'],
            ['user1', unit.username],
            ['pass1', unit.password],
          ]).toString(),
          this.timeoutMs,
        );
        const token = TOKEN.exec(login.body)?.[1];
        if (token === undefined) {
          this.logger.warn('led_login_failed', { side, status: login.status });
          return 'failed';
        }
        const path = `/?p=s&token=${token}`;
        const body = new URLSearchParams([
          ['SBM', '2'],
          ['DT1', row1.trim().slice(0, MAX_TEXT)],
          ['DT2', '1'],
          ['DT3', '2'],
          ['DT4', '1'],
          ['SBM', '2'],
          ['DT5', row2.trim().slice(0, MAX_TEXT)],
          ['DT6', '1'],
          ['DT7', '2'],
          ['DT8', '1'],
        ]).toString();
        const reply = await post(unit, path, body, this.timeoutMs, {
          Referer: `http://${unit.host}:${unit.port}${path}`,
          Origin: `http://${unit.host}:${unit.port}`,
        });
        if (reply.status !== 200) {
          this.logger.warn('led_write_rejected', { side, status: reply.status });
          return 'failed';
        }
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
