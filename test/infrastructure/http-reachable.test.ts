import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { httpReachable } from '../../src/infrastructure/http-reachable.js';

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

const listen = async (handler: Parameters<typeof createServer>[1]): Promise<string> => {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
};

describe('httpReachable', () => {
  it('is true for any answer, even an error status', async () => {
    const url = await listen((_req, res) => res.writeHead(404).end('nope'));
    expect(await httpReachable(url, 1000)()).toBe(true);
  });

  it('is false when the server never answers within the time', async () => {
    const url = await listen(() => undefined);
    const started = Date.now();
    expect(await httpReachable(url, 200)()).toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('is false when nothing is listening', async () => {
    const url = await listen((_req, res) => res.end());
    server?.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await httpReachable(url, 500)()).toBe(false);
  });
});
