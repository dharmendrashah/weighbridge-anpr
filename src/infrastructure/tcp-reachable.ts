import { connect } from 'node:net';
import type { Reachable } from '../application/ports/reachability.js';

/** Opens a TCP connection and closes it at once. */
export function tcpReachable(host: string, port: number, timeoutMs: number): Reachable {
  return () =>
    new Promise((resolve) => {
      const socket = connect({ host, port });
      const done = (ok: boolean): void => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(timeoutMs, () => {
        done(false);
      });
      socket.once('connect', () => {
        done(true);
      });
      socket.once('error', () => {
        done(false);
      });
    });
}
