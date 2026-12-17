import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { RtspProbe } from '../../src/camera/probe.js';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const listen = (
  onData: (socket: import('node:net').Socket, text: string) => void,
): Promise<number> =>
  new Promise((resolve) => {
    server = createServer((socket) => {
      socket.on('data', (d) => {
        onData(socket, d.toString());
      });
      socket.on('error', () => undefined);
    }).listen(0, '127.0.0.1', () => {
      resolve((server?.address() as { port: number }).port);
    });
  });
const url = (port: number): string => `rtsp://admin:s3cret@127.0.0.1:${String(port)}/live/ch0`;

describe('RtspProbe', () => {
  it('is up when the camera answers the RTSP greeting', async () => {
    let asked = '';
    const port = await listen((s, text) => {
      asked = text;
      s.end('RTSP/1.0 200 OK\r\nCSeq: 1\r\n\r\n');
    });
    expect(await new RtspProbe(1000).up(url(port))).toBe(true);
    expect(asked).toMatch(/^OPTIONS rtsp:\/\/127\.0\.0\.1:\d+\/ RTSP\/1\.0/);
    expect(asked).not.toContain('s3cret');
  });

  it('is up when the camera asks for a password (it is alive)', async () => {
    const port = await listen((s) => s.end('RTSP/1.0 401 Unauthorized\r\nCSeq: 1\r\n\r\n'));
    expect(await new RtspProbe(1000).up(url(port))).toBe(true);
  });

  it('is down when something else answers', async () => {
    const port = await listen((s) => s.end('HTTP/1.1 200 OK\r\n\r\n'));
    expect(await new RtspProbe(1000).up(url(port))).toBe(false);
  });

  it('is down when it connects but never answers, at the time limit', async () => {
    const port = await listen(() => undefined);
    const started = Date.now();
    expect(await new RtspProbe(300).up(url(port))).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is down when the port is closed', async () => {
    const port = await listen(() => undefined);
    server?.close();
    expect(await new RtspProbe(500).up(url(port))).toBe(false);
  });

  it('is down for an address that cannot be read', async () => {
    expect(await new RtspProbe(300).up('not a url')).toBe(false);
  });
});
