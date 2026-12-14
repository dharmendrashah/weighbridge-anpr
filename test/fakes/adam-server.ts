import { createServer } from 'node:net';
import { ServerTCP } from 'modbus-serial';

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

/** A real Modbus TCP server standing in for the ADAM module. */
export class FakeAdamServer {
  inputs = new Map<number, boolean>();
  coils = new Map<number, boolean>();
  writes: { address: number; on: boolean }[] = [];
  hang = false;
  private server: ServerTCP | null = null;
  private sockets: { size: number } = { size: 0 };

  private constructor(readonly port: number) {}

  static async start(port?: number): Promise<FakeAdamServer> {
    const fake = new FakeAdamServer(port ?? (await freePort()));
    await fake.listen();
    return fake;
  }

  async listen(): Promise<void> {
    const never = new Promise<never>(() => undefined);
    const server = new ServerTCP(
      {
        getDiscreteInput: (address: number) =>
          this.hang ? never : Promise.resolve(this.inputs.get(address) ?? false),
        setCoil: (address: number, on: boolean) => {
          this.writes.push({ address, on });
          this.coils.set(address, on);
          return this.hang ? never : Promise.resolve();
        },
      },
      { host: '127.0.0.1', port: this.port, unitID: 255 },
    );
    await new Promise<void>((resolve, reject) => {
      server.on('initialized', () => {
        resolve();
      });
      server.on('error', (error) => {
        reject(error ?? new Error('server error'));
      });
    });
    this.server = server;
    this.sockets = (server as unknown as { socks: Map<unknown, unknown> }).socks;
  }

  get connections(): number {
    return this.sockets.size;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server === null) return;
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}
