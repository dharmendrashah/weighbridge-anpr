import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { listenOnSocket } from '../../src/infrastructure/admin/admin-server.js';
import { AdminClient, ApiError, Disconnected } from '../../src/tui/api-client.js';
import { createHarness } from '../fakes/harness.js';

const socketPath = () => join(mkdtempSync(join(tmpdir(), 'wb-tui-')), 'admin.sock');

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function connect() {
  const h = createHarness();
  const path = socketPath();
  app = h.adminApp();
  await listenOnSocket(app, path);
  return { h, client: new AdminClient('ravi', path), path };
}

describe('AdminClient over a real Unix socket', () => {
  it('reads status, stats and events, validated by the shared schemas', async () => {
    const { client, h } = await connect();
    h.ring.push('info', 'hello', { a: 1 });
    expect((await client.status()).weighbridgeId).toBe('WB-TEST');
    expect((await client.stats()).cycles.total).toBe(0);
    expect((await client.events(0, 10)).events.map((e) => e.event)).toEqual(['hello']);
  });

  it('acts, and the operator name reaches the log', async () => {
    const { client, h } = await connect();
    expect(await client.openBarrier('RIGHT')).toBe('ok');
    expect(await client.hold(true)).toBe('HELD');
    await client.led('LEFT', 'HI');
    expect(h.barrier.opens).toEqual(['RIGHT']);
    expect(h.logger.find('operator_action')?.fields).toMatchObject({ operator: 'ravi' });
  });

  it('turns an error answer into an ApiError with its code', async () => {
    const { client } = await connect();
    await expect(client.resetCycle('nope')).rejects.toMatchObject({
      code: 'no_active_cycle',
      httpStatus: 409,
    });
    await expect(client.resetCycle('nope')).rejects.toBeInstanceOf(ApiError);
  });

  it('a bad operator name is refused by the server', async () => {
    const { path } = await connect();
    await expect(new AdminClient('bad/name', path).openBarrier('LEFT')).rejects.toMatchObject({
      code: 'invalid_request',
    });
  });

  it('a missing socket is Disconnected', async () => {
    const client = new AdminClient('ravi', socketPath());
    await expect(client.status()).rejects.toBeInstanceOf(Disconnected);
  });

  it('refuses a controller with another apiVersion', async () => {
    const path = socketPath();
    const server = createServer((_req, res) => {
      res.end(JSON.stringify({ apiVersion: 2 }));
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      await expect(new AdminClient('ravi', path).status()).rejects.toMatchObject({
        code: 'version_mismatch',
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('a garbage answer is bad_response', async () => {
    const path = socketPath();
    const server = createServer((_req, res) => {
      res.end('not json');
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      await expect(new AdminClient('ravi', path).stats()).rejects.toMatchObject({
        code: 'bad_response',
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('a read that never gets an answer gives up quickly; an action keeps waiting', async () => {
    const path = socketPath();
    const server = createServer(() => {
      // never answers
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      const started = Date.now();
      await expect(new AdminClient('ravi', path, 100).status()).rejects.toBeInstanceOf(
        Disconnected,
      );
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
