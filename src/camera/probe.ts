import { connect } from 'node:net';
import type { Probe } from './watch.js';

const DEFAULT_PORT = 554;

/**
 * Asks the camera the RTSP greeting (`OPTIONS`) and reads the first words of the answer. A camera that
 * says "200" or "401" is alive. It needs no password and takes no picture, so it is cheap to repeat.
 */
export class RtspProbe implements Probe {
  constructor(private readonly timeoutMs: number) {}

  up(url: string): Promise<boolean> {
    let host: string;
    let port: number;
    try {
      const u = new URL(url);
      host = u.hostname;
      port = u.port === '' ? DEFAULT_PORT : Number(u.port);
    } catch {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const socket = connect({ host, port });
      const done = (answer: boolean): void => {
        socket.destroy();
        resolve(answer);
      };
      socket.setTimeout(this.timeoutMs, () => {
        done(false);
      });
      socket.on('error', () => {
        done(false);
      });
      socket.on('close', () => {
        done(false);
      });
      socket.on('connect', () => {
        socket.write(`OPTIONS rtsp://${host}:${String(port)}/ RTSP/1.0\r\nCSeq: 1\r\n\r\n`);
      });
      socket.once('data', (data: Buffer) => {
        done(data.toString('latin1', 0, 8).startsWith('RTSP/1.0'));
      });
    });
  }
}
