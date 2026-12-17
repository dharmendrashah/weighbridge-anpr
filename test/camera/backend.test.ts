import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpBackend } from '../../src/camera/backend.js';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}
const start = (status: number, seen: Seen[], delayMs = 0): Promise<string> =>
  new Promise((resolve) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += String(d)));
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
        setTimeout(
          () => res.writeHead(status).end('{"detail":"secret-token-123 leaked"}'),
          delayMs,
        );
      });
    }).listen(0, '127.0.0.1', () => {
      resolve(
        `http://127.0.0.1:${String((server?.address() as { port: number }).port)}/api/tms/camera/add-images`,
      );
    });
  });

const IMAGES = ['gs://b/vehicle-cycles/2026/12/17/BID/1-detected-172.19.22.2-1.png'];

describe('HttpBackend', () => {
  it('posts the id and the images once, with the bearer token', async () => {
    const seen: Seen[] = [];
    const url = await start(200, seen);
    const r = await new HttpBackend({ url, token: 'secret-token-123', timeoutMs: 2000 }).post(
      'BID',
      IMAGES,
    );
    expect(r).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.url).toBe('/api/tms/camera/add-images');
    expect(seen[0]?.headers.authorization).toBe('Bearer secret-token-123');
    expect(seen[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ id: 'BID', images: IMAGES });
  });

  it('any 2xx is fine', async () => {
    const url = await start(201, []);
    expect(await new HttpBackend({ url, token: 't', timeoutMs: 2000 }).post('BID', IMAGES)).toEqual(
      { ok: true },
    );
  });

  it('says failed on a refusal, with the status and without the answer body or the token', async () => {
    for (const status of [400, 401, 404, 500, 503]) {
      const url = await start(status, []);
      const r = await new HttpBackend({ url, token: 'secret-token-123', timeoutMs: 2000 }).post(
        'BID',
        IMAGES,
      );
      expect(r).toEqual({ ok: false, reason: `HTTP ${String(status)}` });
      server?.close();
    }
  });

  it('says failed when nothing is listening', async () => {
    const url = await start(200, []);
    server?.close();
    const r = await new HttpBackend({ url, token: 'secret-token-123', timeoutMs: 1000 }).post(
      'BID',
      IMAGES,
    );
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('secret-token-123');
  });

  it('says failed, and that the answer is unknown, when it is too slow', async () => {
    const url = await start(200, [], 1000);
    const r = await new HttpBackend({ url, token: 't', timeoutMs: 150 }).post('BID', IMAGES);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toContain('no answer');
  });
});
