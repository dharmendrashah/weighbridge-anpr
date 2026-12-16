import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AplayAudio } from '../../src/infrastructure/audio/aplay-audio.js';
import { TelnetLed } from '../../src/infrastructure/led/telnet-led.js';
import { tcpReachable } from '../../src/infrastructure/tcp-reachable.js';
import { HttpKioskClient } from '../../src/infrastructure/kiosk/http-kiosk-client.js';
import { RecordingLogger } from '../fakes/fakes.js';
import { FakeTelnetSign } from '../fakes/telnet-sign.js';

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

describe('TelnetLed', () => {
  const units = (port: number) => {
    const unit = { host: '127.0.0.1', port };
    return { LEFT: unit, RIGHT: unit };
  };
  const signs: FakeTelnetSign[] = [];
  const sign = async (): Promise<FakeTelnetSign> => {
    const s = await FakeTelnetSign.start();
    signs.push(s);
    return s;
  };
  afterEach(async () => {
    await Promise.all(signs.splice(0).map((s) => s.stop()));
  });
  const closed = async (s: FakeTelnetSign, count: number): Promise<void> => {
    for (let i = 0; i < 50 && s.messages.length < count; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  it('writes !row1@ (row 2 empty) after the sign has negotiated', async () => {
    const s = await sign();
    const led = new TelnetLed(units(s.port), 3000, new RecordingLogger());
    expect(await led.show('LEFT', 'MH12 AB')).toBe('ok');
    await closed(s, 1);
    expect(s.messages).toEqual(['!MH12 AB@']);
    // the sign's DO TTYPE was refused with WONT before the text
    expect([...(s.raw[0] ?? Buffer.alloc(0)).subarray(0, 3)]).toEqual([255, 252, 24]);
  });

  it('clear writes both rows empty', async () => {
    const s = await sign();
    const led = new TelnetLed(units(s.port), 3000, new RecordingLogger());
    expect(await led.clear('RIGHT')).toBe('ok');
    await closed(s, 1);
    expect(s.messages).toEqual(['!@']);
  });

  it('keeps the text to 20 printable ASCII characters and never lets it break the format', async () => {
    const s = await sign();
    const led = new TelnetLed(units(s.port), 3000, new RecordingLogger());
    await led.show('LEFT', 'A'.repeat(50));
    await led.show('LEFT', 'a!b@c\u00e9');
    await closed(s, 2);
    expect(s.messages).toEqual([`!${'A'.repeat(20)}@`, '!a b c?@']);
  });

  it('an unreachable sign fails', async () => {
    const logger = new RecordingLogger();
    const led = new TelnetLed(units(1), 500, logger);
    expect(await led.show('LEFT', 'X')).toBe('failed');
    expect(logger.events()).toContain('led_error');
  });

  it('a sign that never settles fails at the timeout', async () => {
    const s = await sign();
    s.chatterMs = 50;
    const started = Date.now();
    const led = new TelnetLed(units(s.port), 400, new RecordingLogger());
    expect(await led.show('LEFT', 'X')).toBe('failed');
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('serialises writes to one sign', async () => {
    const s = await sign();
    const led = new TelnetLed(units(s.port), 3000, new RecordingLogger());
    await Promise.all([led.show('LEFT', 'A'), led.show('LEFT', 'B'), led.clear('LEFT')]);
    await closed(s, 3);
    expect(s.maxOpen).toBe(1);
    expect(s.messages).toEqual(['!A@', '!B@', '!@']);
  });
});

describe('HttpKioskClient', () => {
  it('posts {"vehicleNo", "cycleId"} and treats 200 as an ACK', async () => {
    const { port, seen } = await serve((_r, res) => res.end('{}'));
    const kiosk = new HttpKioskClient(`http://127.0.0.1:${port}/`, 1000, new RecordingLogger());
    expect(await kiosk.sendVehicleNumber('MH12 AB', 'cyc-1')).toBe('acked');
    expect(seen[0]?.method).toBe('POST');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ vehicleNo: 'MH12 AB', cycleId: 'cyc-1' });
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
      ).sendVehicleNumber('X', 'cyc-1'),
    ).toBe('failed');
    const hung = await serve(() => undefined);
    expect(
      await new HttpKioskClient(
        `http://127.0.0.1:${hung.port}/`,
        150,
        new RecordingLogger(),
      ).sendVehicleNumber('X', 'cyc-1'),
    ).toBe('failed');
    expect(
      await new HttpKioskClient(
        'http://127.0.0.1:1/',
        150,
        new RecordingLogger(),
      ).sendVehicleNumber('X', 'cyc-1'),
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
  const make = (
    command: string,
    playTimeoutMs = 2000,
    logger = new RecordingLogger(),
    device?: string,
  ) =>
    new AplayAudio(
      {
        clips: { MOVE_FORWARD: 'clip.wav' },
        playTimeoutMs,
        command,
        ...(device === undefined ? {} : { device }),
      },
      logger,
    );

  it('runs aplay -q <clip> with no -D, so ALSA picks the default output, for either side', async () => {
    const log = join(dir, 'args.txt');
    const audio = make(script('record', `echo "$@" > ${log}`));
    expect(await audio.play('RIGHT', 'MOVE_FORWARD')).toBe('ok');
    expect(readFileSync(log, 'utf8').trim()).toBe('-q clip.wav');
    expect(await audio.play('LEFT', 'MOVE_FORWARD')).toBe('ok');
    expect(readFileSync(log, 'utf8').trim()).toBe('-q clip.wav');
  });

  it('passes -D <device> when audio.device is set', async () => {
    const log = join(dir, 'args-d.txt');
    const audio = make(
      script('record-d', `echo "$@" > ${log}`),
      2000,
      new RecordingLogger(),
      'plughw:CARD=Audio,DEV=0',
    );
    expect(await audio.play('LEFT', 'MOVE_FORWARD')).toBe('ok');
    expect(readFileSync(log, 'utf8').trim()).toBe('-q -D plughw:CARD=Audio,DEV=0 clip.wav');
  });

  it('a failing player and a missing binary are failures, never throws', async () => {
    const logger = new RecordingLogger();
    expect(
      await make(script('fail', 'echo busy >&2; exit 1'), 2000, logger).play(
        'LEFT',
        'MOVE_FORWARD',
      ),
    ).toBe('failed');
    expect(logger.find('audio_failed')?.fields).toMatchObject({ code: 1, stderr: 'busy' });
    expect(await make('/nonexistent/aplay').play('LEFT', 'MOVE_FORWARD')).toBe('failed');
  });

  it('a stuck player is killed after the timeout', async () => {
    const started = Date.now();
    expect(await make(script('stuck', 'exec sleep 30'), 150).play('LEFT', 'MOVE_FORWARD')).toBe(
      'failed',
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('serialises plays across both sides with at most one waiting', async () => {
    const log = join(dir, 'order.txt');
    writeFileSync(log, '');
    const audio = make(script('slow', `echo start >> ${log}; sleep 0.15; echo end >> ${log}`));
    const results = await Promise.all([
      audio.play('LEFT', 'MOVE_FORWARD'),
      audio.play('RIGHT', 'MOVE_FORWARD'),
      audio.play('LEFT', 'MOVE_FORWARD'),
    ]);
    expect(results).toEqual(['ok', 'ok', 'ok']);
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['start', 'end', 'start', 'end']);
  });
});

describe('AplayAudio priority (15 R3)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aplay-prio-'));
  const log = join(dir, 'plays.txt');
  const player = (clips: Record<string, string>) => {
    const path = join(dir, 'aplay');
    writeFileSync(path, `#!/bin/sh\necho "$2" >> ${log}\nexec sleep 0.3\n`);
    chmodSync(path, 0o755);
    writeFileSync(log, '');
    return new AplayAudio({ clips, playTimeoutMs: 5000, command: path }, new RecordingLogger());
  };
  const played = (): string[] => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const clips = { GO_LEFT: 'go', EXIT_RIGHT: 'exit', KIOSK: 'kiosk', OPERATOR: 'operator' };

  it('a clip with no file is silent and succeeds', async () => {
    const audio = player({ GO_LEFT: 'go' });
    expect(await audio.play('LEFT', 'OPERATOR')).toBe('ok');
    expect(played()).toEqual([]);
  });

  it('drops a lower clip that arrives while a higher one plays, never playing it late', async () => {
    const audio = player(clips);
    const first = audio.play('LEFT', 'KIOSK');
    await pause(50);
    expect(await audio.play('LEFT', 'GO_LEFT')).toBe('ok');
    expect(await audio.play('RIGHT', 'EXIT_RIGHT')).toBe('ok');
    await first;
    await pause(100);
    expect(played()).toEqual(['kiosk']);
  });

  it('a higher clip stops the lower one and plays at once', async () => {
    const audio = player(clips);
    const started = Date.now();
    const go = audio.play('LEFT', 'GO_LEFT');
    await pause(50);
    const operator = audio.play('LEFT', 'OPERATOR');
    expect(await go).toBe('ok');
    expect(Date.now() - started).toBeLessThan(250);
    expect(await operator).toBe('ok');
    expect(played()).toEqual(['go', 'operator']);
  });

  it('stop() ends what plays and forgets what waits', async () => {
    const audio = player(clips);
    const one = audio.play('LEFT', 'GO_LEFT');
    await pause(50);
    const two = audio.play('LEFT', 'GO_LEFT');
    audio.stop();
    expect([await one, await two]).toEqual(['ok', 'ok']);
    await pause(100);
    expect(played()).toEqual(['go']);
  });
});

describe('tcpReachable', () => {
  it('is true for a listening port and false for a closed one', async () => {
    const sign = await FakeTelnetSign.start();
    try {
      expect(await tcpReachable('127.0.0.1', sign.port, 500)()).toBe(true);
    } finally {
      await sign.stop();
    }
    expect(await tcpReachable('127.0.0.1', sign.port, 500)()).toBe(false);
  });
});
