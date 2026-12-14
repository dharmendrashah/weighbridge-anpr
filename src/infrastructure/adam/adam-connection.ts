import modbus from 'modbus-serial';
import type { ModbusRTU } from 'modbus-serial/ModbusRTU.js';
import type { AdamLink } from './adam-link.js';

export interface AdamConnectionOptions {
  readonly host: string;
  readonly port: number;
  readonly unitId: number;
  readonly timeoutMs: number;
}

// The package ships ESM-style typings for a CommonJS module: at run time the default import is the class.
const ModbusClient = modbus as unknown as new () => ModbusRTU;

const KEEPALIVE_MS = 10_000;

/**
 * One shared Modbus TCP connection. A mutex serialises requests. Any timeout or
 * socket error destroys the socket, because modbus-serial keeps a half-open one.
 */
export class AdamConnection implements AdamLink {
  private client: ModbusRTU | null = null;
  private connecting: ModbusRTU | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private cancelInflight: ((error: Error) => void) | null = null;

  constructor(private readonly o: AdamConnectionOptions) {}

  readDiscreteInputs(
    start: number,
    length: number,
    timeoutMs = this.o.timeoutMs,
  ): Promise<boolean[]> {
    return this.run(timeoutMs, async (c) =>
      (await c.readDiscreteInputs(start, length)).data.slice(0, length),
    );
  }

  async writeCoil(address: number, on: boolean, timeoutMs = this.o.timeoutMs): Promise<void> {
    await this.run(timeoutMs, (c) => c.writeCoil(address, on));
  }

  destroy(): void {
    this.cancelInflight?.(new Error('ADAM connection destroyed'));
    for (const c of [this.client, this.connecting]) {
      c?.destroy(() => undefined);
    }
    this.client = null;
    this.connecting = null;
  }

  private run<T>(timeoutMs: number, op: (c: ModbusRTU) => Promise<T>): Promise<T> {
    const result = this.tail.then(() => this.execute(timeoutMs, op));
    this.tail = result.catch(() => undefined);
    return result;
  }

  private async execute<T>(timeoutMs: number, op: (c: ModbusRTU) => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      this.cancelInflight = reject;
      timer = setTimeout(() => {
        reject(new Error(`ADAM request timed out after ${timeoutMs} ms`));
      }, timeoutMs);
    });
    const work = this.attempt(timeoutMs, op);
    work.catch(() => undefined);
    try {
      return await Promise.race([work, timeout]);
    } catch (error) {
      this.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
      this.cancelInflight = null;
    }
  }

  private async attempt<T>(timeoutMs: number, op: (c: ModbusRTU) => Promise<T>): Promise<T> {
    const client = this.client ?? (await this.connect(timeoutMs));
    return op(client);
  }

  private async connect(timeoutMs: number): Promise<ModbusRTU> {
    const c = new ModbusClient();
    c.on('error', () => undefined);
    c.on('close', () => {
      if (this.client === c) this.client = null;
    });
    this.connecting = c;
    try {
      await c.connectTCP(this.o.host, {
        port: this.o.port,
        socketOpts: { keepAlive: true, keepAliveInitialDelay: KEEPALIVE_MS },
      });
    } catch (error) {
      c.destroy(() => undefined);
      throw error;
    }
    if (this.connecting !== c) throw new Error('connection destroyed while connecting');
    this.connecting = null;
    c.setID(this.o.unitId);
    c.setTimeout(timeoutMs);
    this.client = c;
    return c;
  }
}
