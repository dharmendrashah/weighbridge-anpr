import { createServer, type Server, type Socket } from 'node:net';

const IAC = 255;
const DO = 253;

/** A telnet LED sign: asks for a telnet option on connect, records what each client wrote. */
export class FakeTelnetSign {
  /** Text of each finished connection, telnet replies removed. */
  readonly messages: string[] = [];
  /** Raw bytes of each finished connection. */
  readonly raw: Buffer[] = [];
  connections = 0;
  open = 0;
  maxOpen = 0;
  /** After the greeting, keep sending data this often (a sign that never settles). */
  chatterMs: number | undefined;
  private readonly sockets = new Set<Socket>();
  private constructor(
    private readonly server: Server,
    readonly port: number,
  ) {}

  static async start(): Promise<FakeTelnetSign> {
    let self: FakeTelnetSign | null = null;
    const server = createServer((socket) => {
      const sign = self;
      if (sign === null) return;
      sign.connections += 1;
      sign.open += 1;
      sign.maxOpen = Math.max(sign.maxOpen, sign.open);
      sign.sockets.add(socket);
      const chunks: Buffer[] = [];
      socket.on('data', (c: Buffer) => chunks.push(c));
      socket.on('error', () => undefined);
      const chatter =
        sign.chatterMs === undefined
          ? undefined
          : setInterval(() => socket.write(Buffer.from([IAC, DO, 24])), sign.chatterMs);
      socket.on('close', () => {
        clearInterval(chatter);
        sign.open -= 1;
        sign.sockets.delete(socket);
        const raw = Buffer.concat(chunks);
        sign.raw.push(raw);
        const text: number[] = [];
        for (let i = 0; i < raw.length; i += 1) {
          if (raw[i] === IAC) i += 2;
          else text.push(raw[i] ?? 0);
        }
        sign.messages.push(Buffer.from(text).toString('ascii'));
      });
      socket.write(Buffer.from([IAC, DO, 24]));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    self = new FakeTelnetSign(
      server,
      typeof address === 'object' && address !== null ? address.port : 0,
    );
    return self;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
