// Development entry, not shipped in the image: the real service against fake ADAM, LED and kiosk
// servers on localhost. Type 0, 1 or 2 + Enter to toggle an input, "all" or "none" for the lot.
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerTCP } from 'modbus-serial';
import { parseConfig } from './infrastructure/config/load-config.js';
import { createService } from './service.js';

const ADAM_PORT = 15020;
const KIOSK_PORT = 15030;
const LED_PORT = 15040;
const HTTP_PORT = 18080;
const KIOSK_REPLY_MS = 5000;

const inputs = [false, false, false];
const show = (): void => {
  process.stdout.write(
    `inputs: ${inputs.map((v, i) => `${i}=${v ? 'HIGH' : 'low'}`).join('  ')}\n`,
  );
};

const vector = {
  getDiscreteInput: (address: number) => Promise.resolve(inputs[address] ?? false),
  setCoil: (address: number, on: boolean) => {
    process.stdout.write(`coil ${address} -> ${on ? 'ON' : 'OFF'}\n`);
    return Promise.resolve();
  },
};
new ServerTCP(vector, { host: '127.0.0.1', port: ADAM_PORT, unitID: 255 });

createNetServer((socket) => {
  socket.on('data', (data: Buffer) => {
    process.stdout.write(`led: ${data.toString('ascii')}\n`);
  });
  socket.on('error', () => undefined);
}).listen(LED_PORT, '127.0.0.1');

createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    res.end('{}');
    const { vehicleNo } = JSON.parse(Buffer.concat(chunks).toString()) as { vehicleNo: string };
    process.stdout.write(
      `kiosk got ${vehicleNo}, will answer "vehicle pass" in ${KIOSK_REPLY_MS / 1000}s\n`,
    );
    setTimeout(() => {
      void fetch(`http://127.0.0.1:${HTTP_PORT}/vehicle-pass`, {
        method: 'POST',
        body: JSON.stringify({ message: 'vehicle pass', data: { vehicleNo } }),
      });
    }, KIOSK_REPLY_MS);
  });
}).listen(KIOSK_PORT, '127.0.0.1');

const config = parseConfig(
  JSON.stringify({
    weighbridgeId: 'WB-DEV',
    logLevel: 'info',
    http: { host: '127.0.0.1', port: HTTP_PORT, vehiclePassAllowFrom: [] },
    auth: { anprToken: 'dev-token' },
    adam: { host: '127.0.0.1', port: ADAM_PORT },
    barrier: { leftCoil: 16, rightCoil: 17, pulseMs: 500 },
    sensors: { middle: 1, ends: [2, 0] },
    led: {
      left: { host: '127.0.0.1', port: LED_PORT },
      right: { host: '127.0.0.1', port: LED_PORT },
    },
    audio: { enabled: false },
    kiosk: { url: `http://127.0.0.1:${KIOSK_PORT}/` },
    cycle: { positionStableMs: 1500, clearStableMs: 1500, cooldownAfterReleaseS: 3 },
  }),
  process.cwd(),
);

const service = createService(config, { adminSocketPath: join(tmpdir(), 'wb-dev-admin.sock') });
await service.start();
process.stdout.write(
  `dev service on http://127.0.0.1:${HTTP_PORT}  (token dev-token)\n` +
    `try: curl -XPOST localhost:${HTTP_PORT}/api/v1/vehicles -H 'Authorization: Bearer dev-token' -d '{"vehicleNumber":"MH12AB1234","side":"LEFT"}'\n`,
);
show();

createInterface({ input: process.stdin }).on('line', (line) => {
  const text = line.trim();
  if (text === 'all') inputs.fill(true);
  else if (text === 'none') inputs.fill(false);
  else if (/^[0-2]$/.test(text)) inputs[Number(text)] = !inputs[Number(text)];
  show();
});

process.on('SIGINT', () => {
  void service.shutdown().then(() => process.exit(0));
});
