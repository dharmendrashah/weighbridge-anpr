import { request } from 'node:http';
import type { ZodType } from 'zod';
import {
  ADMIN_SOCKET_PATH,
  API_VERSION,
  emergencyResultSchema,
  eventsSchema,
  holdResultSchema,
  okSchema,
  openBothResultSchema,
  openResultSchema,
  relaysOffResultSchema,
  statsSchema,
  statusSchema,
  type AdminEvents,
  type AdminSide,
  type AdminStats,
  type AdminStatus,
} from '../admin-contract/index.js';

/** The controller answered with `{error}`, or could not be understood. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly httpStatus: number,
  ) {
    super(code);
  }
}

/** The socket is missing or the controller is not answering. */
export class Disconnected extends Error {}

export interface AdminApi {
  status(): Promise<AdminStatus>;
  stats(): Promise<AdminStats>;
  events(after: number, limit: number): Promise<AdminEvents>;
  openBarrier(side: AdminSide): Promise<'ok' | 'fault'>;
  openBoth(): Promise<{ left: 'ok' | 'fault'; right: 'ok' | 'fault' }>;
  relaysOff(): Promise<string[]>;
  resetCycle(cycleId: string): Promise<void>;
  forceFinish(cycleId: string): Promise<void>;
  hold(held: boolean): Promise<'RUNNING' | 'HELD' | 'SHUTTING_DOWN'>;
  resetGuards(guards: { cooldown: boolean; recent: boolean; lateWindow: boolean }): Promise<void>;
  skip(plate: string, side: AdminSide): Promise<void>;
  callNext(force: boolean): Promise<void>;
  led(side: AdminSide, text: string): Promise<void>;
  audio(side: AdminSide): Promise<void>;
  emergency(): Promise<{
    held: boolean;
    cycleReset: boolean;
    left: 'ok' | 'fault';
    right: 'ok' | 'fault';
  }>;
}

/** An action may wait for a barrier pulse or the speaker. */
const ACTION_TIMEOUT_MS = 20_000;
/** A poll that takes longer means the controller is not answering. */
const READ_TIMEOUT_MS = 3000;

/** The admin API over a Unix socket (13-operator-tui §4). */
export class AdminClient implements AdminApi {
  constructor(
    private readonly operator: string,
    private readonly socketPath: string = ADMIN_SOCKET_PATH,
    private readonly readTimeoutMs: number = READ_TIMEOUT_MS,
  ) {}

  private send(method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          method,
          path,
          timeout: method === 'GET' ? this.readTimeoutMs : ACTION_TIMEOUT_MS,
          headers: { 'x-operator': this.operator, 'content-type': 'application/json' },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            let json: unknown;
            try {
              json = JSON.parse(Buffer.concat(chunks).toString());
            } catch {
              reject(new ApiError('bad_response', status));
              return;
            }
            if (status >= 400) {
              const code = (json as { error?: unknown }).error;
              reject(new ApiError(typeof code === 'string' ? code : 'internal', status));
              return;
            }
            resolve(json);
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('timeout'));
      });
      req.on('error', (error) => {
        reject(new Disconnected(error.message));
      });
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  private async call<T>(
    schema: ZodType<T>,
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ): Promise<T> {
    const json = await this.send(method, path, body);
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ApiError('bad_response', 200);
    return parsed.data;
  }

  async status(): Promise<AdminStatus> {
    const json = (await this.send('GET', '/admin/status')) as { apiVersion?: unknown };
    if (json.apiVersion !== API_VERSION) throw new ApiError('version_mismatch', 200);
    const parsed = statusSchema.safeParse(json);
    if (!parsed.success) throw new ApiError('bad_response', 200);
    return parsed.data;
  }

  stats(): Promise<AdminStats> {
    return this.call(statsSchema, 'GET', '/admin/stats');
  }

  events(after: number, limit: number): Promise<AdminEvents> {
    return this.call(eventsSchema, 'GET', `/admin/events?after=${after}&limit=${limit}`);
  }

  async openBarrier(side: AdminSide): Promise<'ok' | 'fault'> {
    return (await this.call(openResultSchema, 'POST', '/admin/barrier/open', { side })).result;
  }

  openBoth(): Promise<{ left: 'ok' | 'fault'; right: 'ok' | 'fault' }> {
    return this.call(openBothResultSchema, 'POST', '/admin/barrier/open-both');
  }

  async relaysOff(): Promise<string[]> {
    return (await this.call(relaysOffResultSchema, 'POST', '/admin/relays/off')).pending;
  }

  async resetCycle(cycleId: string): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/cycle/reset', { cycleId });
  }

  async forceFinish(cycleId: string): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/cycle/force-finish', { cycleId });
  }

  async hold(held: boolean): Promise<'RUNNING' | 'HELD' | 'SHUTTING_DOWN'> {
    return (await this.call(holdResultSchema, 'POST', '/admin/admission/hold', { held })).mode;
  }

  async resetGuards(guards: {
    cooldown: boolean;
    recent: boolean;
    lateWindow: boolean;
  }): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/guards/reset', guards);
  }

  async skip(plate: string, side: AdminSide): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/queue/skip', { plate, side });
  }

  async callNext(force: boolean): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/queue/call-next', { force });
  }

  async led(side: AdminSide, text: string): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/led', { side, text });
  }

  async audio(side: AdminSide): Promise<void> {
    await this.call(okSchema, 'POST', '/admin/audio', { side });
  }

  emergency() {
    return this.call(emergencyResultSchema, 'POST', '/admin/emergency');
  }
}
