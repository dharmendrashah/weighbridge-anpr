import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AplayAudio } from '../../src/infrastructure/audio/aplay-audio.js';
import { HuiduLed } from '../../src/infrastructure/huidu/huidu-led.js';
import { HttpKioskClient } from '../../src/infrastructure/kiosk/http-kiosk-client.js';
import { RecordingLogger } from '../fakes/fakes.js';

interface Seen {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => {
            resolve();
          });
        }),
    ),
  );
});

async function serve(
  handler: (req: Seen, res: ServerResponse) => void,
): Promise<{ port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const entry = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      seen.push(entry);
      handler(entry, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return { port: typeof address === 'object' && address !== null ? address.port : 0, seen };
}

describe('HuiduLed', () => {
  const unit = (port: number) => ({ host: '127.0.0.1', port, username: 'admin', password: 'pw' });
  const sign = (req: Seen, res: ServerResponse): void => {
    if (req.url === '/') res.end('<a href="/?p=s&token=\n  abc123XY">x</a>');
    else res.end('ok');
  };

  it('logs in, then writes row 1 and an empty row 2 in the documented order', async () => {
    const { port, seen } = await serve(sign);
    const led = new HuiduLed({ LEFT: unit(port), RIGHT: unit(port) }, 1000, new RecordingLogger());
    expect(await led.show('LEFT', 'MH12 AB')).toBe('ok');
    expect(seen).toHaveLength(2);
    expect(seen[0]?.body).toBe('SBM=0&user1=admin&pass1=pw');
    expect(seen[1]?.url).toBe('/?p=s&token=abc123XY');
    expect(seen[1]?.body).toBe('SBM=2&DT1=MH12+AB&DT2=1&DT3=2&DT4=1&SBM=2&DT5=&DT6=1&DT7=2&DT8=1');
    expect(seen[1]?.headers.origin).toBe(`http://127.0.0.1:${port}`);
    expect(seen[1]?.headers.referer).toBe(`http://127.0.0.1:${port}/?p=s&token=abc123XY`);
    expect(seen[1]?.headers.connection).toBe('close');
  });

  it('clear sends both rows empty and every write logs in again', async () => {
    const { port, seen } = await serve(sign);
    const led = new HuiduLed({ LEFT: unit(port), RIGHT: unit(port) }, 1000, new RecordingLogger());
    await led.clear('RIGHT');
    await led.clear('RIGHT');
    expect(seen.filter((s) => s.url === '/')).toHaveLength(2);
    expect(seen[1]?.body).toContain('DT1=&');
    expect(seen[1]?.body).toContain('DT5=&');
  });

  it('truncates the text to 30 characters', async () => {
    const { port, seen } = await serve(sign);
    const led = new HuiduLed({ LEFT: unit(port), RIGHT: unit(port) }, 1000, new RecordingLogger());
    await led.show('LEFT', 'A'.repeat(50));
    expect(seen[1]?.body).toContain(`DT1=${'A'.repeat(30)}&`);
  });

  it('no token means failed login and no write', async () => {
    const { port, seen } = await serve((_r, res) => res.end('bad credentials'));
    const logger = new RecordingLogger();
    const led = new HuiduLed({ LEFT: unit(port), RIGHT: unit(port) }, 1000, logger);
    expect(await led.show('LEFT', 'X')).toBe('failed');
    expect(seen).toHaveLength(1);
    expect(logger.events()).toContain('led_login_failed');
  });

  it('a non-200 write fails; a hung sign times out; an unreachable sign fails', async () => {
    const bad = await serve((r, res) => {
      if (r.url === '/') res.end('token=1');
      else {
        res.statusCode = 500;
        res.end();
      }
    });
    expect(
      await new HuiduLed(
        { LEFT: unit(bad.port), RIGHT: unit(bad.port) },
        1000,
        new RecordingLogger(),
      ).show('LEFT', 'X'),
    ).toBe('failed');

    const hung = await serve(() => undefined);
    const started = Date.now();
    expect(
      await new HuiduLed(
        { LEFT: unit(hung.port), RIGHT: unit(hung.port) },
        200,
        new RecordingLogger(),
      ).show('LEFT', 'X'),
    ).toBe('failed');
    expect(Date.now() - started).toBeLessThan(1500);

    expect(
      await new HuiduLed({ LEFT: unit(1), RIGHT: unit(1) }, 200, new RecordingLogger()).show(
        'LEFT',
        'X',
      ),
    ).toBe('failed');
  });

  it('serialises writes to one sign', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const { port } = await serve((r, res) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        res.end(r.url === '/' ? 'token=1' : 'ok');
      }, 20);
    });
    const led = new HuiduLed({ LEFT: unit(port), RIGHT: unit(port) }, 1000, new RecordingLogger());
    await Promise.all([led.show('LEFT', 'A'), led.show('LEFT', 'B'), led.clear('LEFT')]);
    expect(maxInFlight).toBe(1);
  });
});

describe('HttpKioskClient', () => {
  it('posts {"vehicleNo": display} and treats 200 as an ACK', async () => {
    const { port, seen } = await serve((_r, res) => res.end('{}'));
    const kiosk = new HttpKioskClient(`http://127.0.0.1:${port}/`, 1000, new RecordingLogger());
    expect(await kiosk.sendVehicleNumber('MH12 AB')).toBe('acked');
    expect(seen[0]?.method).toBe('POST');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ vehicleNo: 'MH12 AB' });
    expect(seen[0]?.headers['content-type']).toBe('application/json');
  });

  it('anything but 200, a timeout and a refused connection are failures', async () => {
    const no = await serve((_r, res) => {
      res.statusCode = 202;
      res.end();
    });
    expect(
      await new HttpKioskClient(
        `http://127.0.0.1:${no.port}/`,
        1000,
        new RecordingLogger(),
      ).sendVehicleNumber('X'),
    ).toBe('failed');
    const hung = await serve(() => undefined);
    expect(
      await new HttpKioskClient(
        `http://127.0.0.1:${hung.port}/`,
        150,
        new RecordingLogger(),
      ).sendVehicleNumber('X'),
    ).toBe('failed');
    expect(
      await new HttpKioskClient(
        'http://127.0.0.1:1/',
        150,
        new RecordingLogger(),
      ).sendVehicleNumber('X'),
    ).toBe('failed');
  });
});

describe('AplayAudio', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aplay-'));
  const script = (name: string, body: string): string => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const make = (command: string, playTimeoutMs = 2000, logger = new RecordingLogger()) =>
    new AplayAudio(
      {
        devices: { LEFT: 'dev-left', RIGHT: 'dev-right' },
        clips: { MOVE_FORWARD: 'clip.wav' },
        playTimeoutMs,
        command,
      },
      logger,
    );

  it('runs aplay -q -D <device> <clip> for the right side', async () => {
    const log = join(dir, 'args.txt');
    const audio = make(script('record', `echo "$@" > ${log}`));
    expect(await audio.play('RIGHT', 'MOVE_FORWARD')).toBe('ok');
    expect(readFileSync(log, 'utf8').trim()).toBe('-q -D dev-right clip.wav');
  });

  it('a failing player and a missing binary are failures, never throws', async () => {
    const logger = new RecordingLogger();
    expect(
      await make(script('fail', 'echo busy >&2; exit 1'), 2000, logger).play(
        'LEFT',
        'MOVE_FORWARD',
      ),
    ).toBe('failed');
    expect(logger.find('aplay_failed')?.fields).toMatchObject({ code: 1, stderr: 'busy' });
    expect(await make('/nonexistent/aplay').play('LEFT', 'MOVE_FORWARD')).toBe('failed');
  });

  it('a stuck player is killed after the timeout', async () => {
    const started = Date.now();
    expect(await make(script('stuck', 'exec sleep 30'), 150).play('LEFT', 'MOVE_FORWARD')).toBe(
      'failed',
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('serialises per device with at most one waiting', async () => {
    const log = join(dir, 'order.txt');
    writeFileSync(log, '');
    const audio = make(script('slow', `echo start >> ${log}; sleep 0.15; echo end >> ${log}`));
    const results = await Promise.all([
      audio.play('LEFT', 'MOVE_FORWARD'),
      audio.play('LEFT', 'MOVE_FORWARD'),
      audio.play('LEFT', 'MOVE_FORWARD'),
    ]);
    expect(results).toEqual(['ok', 'ok', 'ok']);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['start', 'end', 'start', 'end']);
  });
});
