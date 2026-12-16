import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import { createInterface } from 'node:readline/promises';
import type { Logger } from './application/ports/logger.js';
import type { Side } from './domain/side.js';
import { AdamBarrier } from './infrastructure/adam/adam-barrier.js';
import { AdamConnection } from './infrastructure/adam/adam-connection.js';
import { AdamSensors } from './infrastructure/adam/adam-sensors.js';
import { AplayAudio } from './infrastructure/audio/aplay-audio.js';
import { CLIP_BY_NAME, clipFiles } from './infrastructure/audio/clip-files.js';
import { CONFIG_PATH, loadConfig } from './infrastructure/config/load-config.js';
import type { AppConfig } from './infrastructure/config/schema.js';
import { TelnetLed } from './infrastructure/led/telnet-led.js';
import { HttpKioskClient } from './infrastructure/kiosk/http-kiosk-client.js';
import { SystemClock } from './infrastructure/system-clock.js';

const USAGE = `usage: node dist/bench.js [--config <path>] <command>
  sensors                         live S1/S2/S3 (safe while the service runs)
  led <left|right> <text>         write the sign        (safe)
  led <left|right> --clear        blank the sign        (safe)
  audio <left|right> [clip]       play a clip: moveForward (default), goLeft, goRight, kiosk,
                                  exitLeft, exitRight, operator (safe)
  barrier <left|right>            one pulse. Service must be stopped
  kiosk <number>                  send a number. Service must be stopped`;

const logger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (event, fields) => process.stderr.write(`warn ${event} ${JSON.stringify(fields ?? {})}\n`),
  error: (event, fields) =>
    process.stderr.write(`error ${event} ${JSON.stringify(fields ?? {})}\n`),
  child: () => logger,
};

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function parseSide(value: string | undefined): Side {
  const side = value?.toUpperCase();
  if (side === 'LEFT' || side === 'RIGHT') return side;
  return fail(USAGE);
}

function serviceAnswers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = get({ host, port, path: '/health', timeout: 1500 }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('timeout', () => {
      request.destroy();
    });
    request.on('error', () => {
      resolve(false);
    });
  });
}

async function refuseIfServiceRuns(config: AppConfig): Promise<void> {
  if (await serviceAnswers('wb-controller', config.http.port)) {
    fail('the service answers on wb-controller. Stop it first: docker compose stop wb-controller');
  }
}

function adamLink(config: AppConfig): AdamConnection {
  return new AdamConnection({
    host: config.adam.host,
    port: config.adam.port,
    unitId: config.adam.unitId,
    timeoutMs: config.adam.timeoutMs,
  });
}

async function sensors(config: AppConfig): Promise<void> {
  const link = adamLink(config);
  const reader = new AdamSensors(link, config.sensors.middle, config.sensors.ends);
  const clock = new SystemClock();
  const labels = ['S2', ...config.sensors.ends.map((_, i) => (i === 0 ? 'S1' : 'S3'))];
  for (;;) {
    const snapshot = await reader.read();
    const values = [snapshot.middle, ...snapshot.ends];
    process.stdout.write(
      `\r${labels.map((l, i) => `${l}=${values[i] ?? '?'}`.padEnd(12)).join(' ')}`,
    );
    await clock.sleep(config.sensors.pollIntervalMs);
  }
}

async function barrier(config: AppConfig, side: Side): Promise<void> {
  await refuseIfServiceRuns(config);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    `This moves the real ${side} barrier arm. Type OPEN to continue: `,
  );
  rl.close();
  if (answer.trim() !== 'OPEN') fail('cancelled');
  const clock = new SystemClock();
  const adam = new AdamBarrier(adamLink(config), clock, logger, {
    leftCoil: config.barrier.leftCoil,
    rightCoil: config.barrier.rightCoil,
    pulseMs: config.barrier.pulseMs,
    retryAttempts: config.adam.retryAttempts,
    retryBackoffMs: config.adam.retryBackoffMs,
    timeoutMs: config.adam.timeoutMs,
  });
  try {
    await adam.boot();
    const result = await adam.open(side, new AbortController().signal);
    process.stdout.write(`${side} pulse: ${result}\n`);
  } finally {
    await adam.shutdown(3000);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let path = CONFIG_PATH;
  const flag = args.indexOf('--config');
  if (flag !== -1) {
    path = args[flag + 1] ?? fail(USAGE);
    args.splice(flag, 2);
  }
  const [command, first, second] = args;
  const config = loadConfig(path);

  switch (command) {
    case 'sensors':
      return sensors(config);
    case 'led': {
      const side = parseSide(first);
      const unit = config.led[side === 'LEFT' ? 'left' : 'right'] ?? fail('led is not configured');
      const led = new TelnetLed({ LEFT: unit, RIGHT: unit }, config.led.timeoutMs, logger);
      const result =
        second === '--clear' || second === undefined
          ? await led.clear(side)
          : await led.show(side, args.slice(2).join(' '));
      process.stdout.write(`led ${side}: ${result}\n`);
      return;
    }
    case 'audio': {
      const side = parseSide(first);
      const audio = new AplayAudio(
        {
          clips: clipFiles(config.audio.clips),
          playTimeoutMs: config.audio.playTimeoutMs,
          ...(config.audio.device === undefined ? {} : { device: config.audio.device }),
        },
        logger,
      );
      const name = second ?? 'moveForward';
      const clip =
        CLIP_BY_NAME[name] ?? fail(`unknown clip ${name}: ${Object.keys(CLIP_BY_NAME).join(', ')}`);
      const files = clipFiles(config.audio.clips);
      if (files[clip] === undefined)
        fail(`audio.clips.${name} is not set in the config: that clip is silent`);
      process.stdout.write(`audio ${side} ${name}: ${await audio.play(side, clip)}\n`);
      return;
    }
    case 'barrier':
      return barrier(config, parseSide(first));
    case 'kiosk': {
      if (first === undefined) fail(USAGE);
      await refuseIfServiceRuns(config);
      const kiosk = new HttpKioskClient(config.kiosk.url, config.kiosk.timeoutMs, logger);
      process.stdout.write(`kiosk: ${await kiosk.sendVehicleNumber(first, randomUUID())}\n`);
      return;
    }
    default:
      fail(USAGE);
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  },
);
