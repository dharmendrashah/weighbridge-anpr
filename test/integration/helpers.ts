import { mkdtempSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../../src/infrastructure/config/load-config.js';
import type { AppConfig } from '../../src/infrastructure/config/schema.js';
import { createService, type Service } from '../../src/service.js';
import { FakeAdamServer, freePort } from '../fakes/adam-server.js';
import { FakeTelnetSign } from '../fakes/telnet-sign.js';

export interface Recorded {
  method: string | undefined;
  url: string | undefined;
  body: string;
}

export class LocalHttp {
  readonly seen: Recorded[] = [];
  respond: (r: Recorded) => { status: number; body: string } = (r) => ({
    status: 200,
    body: r.url === '/' ? 'token=abc123' : 'ok',
  });
  private constructor(
    private readonly server: Server,
    readonly port: number,
  ) {}

  static async start(): Promise<LocalHttp> {
    let self: LocalHttp | null = null;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const entry = { method: req.method, url: req.url, body: Buffer.concat(chunks).toString() };
        self?.seen.push(entry);
        const reply = self?.respond(entry) ?? { status: 500, body: '' };
        res.statusCode = reply.status;
        res.end(reply.body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    self = new LocalHttp(
      server,
      typeof address === 'object' && address !== null ? address.port : 0,
    );
    return self;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

export interface Site {
  adam: FakeAdamServer;
  led: FakeTelnetSign;
  kiosk: LocalHttp;
  service: Service;
  config: AppConfig;
  httpPort: number;
  pagePort: number;
  socket: string;
  logs: string[];
  stop(): Promise<void>;
}

/** The real service against a real Modbus server and local HTTP servers, with short timings. */
export async function startSite(
  overrides: Record<string, unknown> = {},
  options: { adamDown?: boolean } = {},
): Promise<Site> {
  const adam = await FakeAdamServer.start();
  if (options.adamDown === true) await adam.stop();
  const led = await FakeTelnetSign.start();
  const kiosk = await LocalHttp.start();
  const httpPort = await freePort();
  const pagePort = await freePort();
  const socket = join(mkdtempSync(join(tmpdir(), 'wb-')), 'admin.sock');
  const unit = { host: '127.0.0.1', port: led.port };
  const config = parseConfig(
    JSON.stringify({
      weighbridgeId: 'WB-IT',
      logLevel: 'debug',
      http: { host: '127.0.0.1', port: httpPort, vehiclePassAllowFrom: [] },
      auth: { anprToken: 'tok' },
      adam: { host: '127.0.0.1', port: adam.port, timeoutMs: 500, retryBackoffMs: 20 },
      barrier: { leftCoil: 16, rightCoil: 17, pulseMs: 100 },
      sensors: { middle: 1, ends: [2, 0], pollIntervalMs: 20, idlePollIntervalMs: 1000 },
      led: { left: unit, right: unit, timeoutMs: 500 },
      audio: { enabled: false },
      kiosk: { url: `http://127.0.0.1:${kiosk.port}/`, timeoutMs: 500, retryBackoffMs: 20 },
      cycle: {
        positionStableMs: 100,
        clearStableMs: 100,
        admissionClearMs: 100,
        cooldownAfterReleaseS: 0,
      },
      ...overrides,
    }),
    process.cwd(),
  );
  const logs: string[] = [];
  const service = createService(config, {
    adminSocketPath: socket,
    pagePort,
    logDestination: {
      write: (line: string) => (logs.push(line), true),
    } as unknown as NodeJS.WritableStream,
  });
  await service.start();
  if (options.adamDown !== true) {
    await until(() => logs.some((l) => l.includes('relays_reset')), 3000, 'boot relay reset');
  }
  return {
    adam,
    led,
    kiosk,
    service,
    config,
    httpPort,
    pagePort,
    socket,
    logs,
    async stop() {
      await service.shutdown();
      await Promise.all([adam.stop(), led.stop(), kiosk.stop()]);
    },
  };
}

export async function until(
  condition: () => boolean,
  ms = 5000,
  what = 'condition',
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const pulses = (adam: FakeAdamServer, coil: number): boolean[] =>
  adam.writes.filter((w) => w.address === coil).map((w) => w.on);

export function adminCall(
  socketPath: string,
  method: 'GET' | 'POST',
  path: string,
  body?: object,
  operator = 'it',
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method,
        path,
        headers: { 'x-operator': operator, 'content-type': 'application/json' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            json: JSON.parse(Buffer.concat(chunks).toString()),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
