import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GcsStore, readKeyFile, type ServiceAccountKey } from '../../src/camera/gcs.js';

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}
let server: Server | null = null;
let seen: Seen[];
let tokenStatus: number;
let uploadStatuses: number[];
let base: string;
let privatePem: string;
let publicPem: string;
let tokensIssued: number;

beforeAll(() => {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
});

afterEach(() => {
  server?.close();
  server = null;
});

const start = (): Promise<void> =>
  new Promise((resolve) => {
    seen = [];
    tokenStatus = 200;
    uploadStatuses = [];
    tokensIssued = 0;
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        if (req.url?.startsWith('/token') !== true) {
          res.writeHead(uploadStatuses.shift() ?? 200).end('{}');
        } else if (tokenStatus !== 200) {
          res.writeHead(tokenStatus).end('{"error":"x"}');
        } else {
          tokensIssued += 1;
          res
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ access_token: `tok${String(tokensIssued)}`, expires_in: 3600 }));
        }
      });
    }).listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${String((server?.address() as { port: number }).port)}`;
      resolve();
    });
  });

let nowMs = Date.parse('2026-12-17T10:00:00Z');
const key = (): ServiceAccountKey => ({
  client_email: 'svc@proj.iam.gserviceaccount.com',
  private_key: privatePem,
  token_uri: `${base}/token`,
});
const make = (timeoutMs = 2000): GcsStore =>
  new GcsStore({ bucket: 'bkt', key: key(), apiBase: base, now: () => new Date(nowMs), timeoutMs });
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const NAME = 'vehicle-cycles/2026/12/17/BID-1/1-detected-172.19.22.2-1797508020.png';

describe('GcsStore', () => {
  it('signs an RS256 JWT, asks for a token, then creates the object (create-only)', async () => {
    await start();
    nowMs = Date.parse('2026-12-17T10:00:00Z');
    expect(await make().put(NAME, png)).toEqual({ ok: true, existed: false });

    const [token, upload] = seen;
    expect(token?.method).toBe('POST');
    const form = new URLSearchParams(token?.body.toString());
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, c, s] = (form.get('assertion') ?? '').split('.') as [string, string, string];
    const verify = createVerify('RSA-SHA256').update(`${h}.${c}`);
    expect(verify.verify(createPublicKey(publicPem), Buffer.from(s, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
      alg: 'RS256',
      typ: 'JWT',
    });
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as Record<string, unknown>;
    expect(claims).toMatchObject({
      iss: 'svc@proj.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/devstorage.read_write',
      aud: `${base}/token`,
    });
    expect(Number(claims.exp) - Number(claims.iat)).toBe(3600);

    expect(upload?.method).toBe('POST');
    expect(upload?.headers.authorization).toBe('Bearer tok1');
    expect(upload?.headers['content-type']).toBe('image/png');
    const url = new URL(upload?.url ?? '', base);
    expect(url.pathname).toBe('/upload/storage/v1/b/bkt/o');
    expect(url.searchParams.get('uploadType')).toBe('media');
    expect(url.searchParams.get('ifGenerationMatch')).toBe('0');
    expect(url.searchParams.get('name')).toBe(NAME);
    expect(upload?.body.equals(png)).toBe(true);
  });

  it('keeps the token until shortly before it ends, then asks again', async () => {
    await start();
    const store = make();
    await store.put(NAME, png);
    await store.put(NAME, png);
    expect(tokensIssued).toBe(1);
    nowMs += 3300_000;
    await store.put(NAME, png);
    expect(tokensIssued).toBe(2);
  });

  it('"precondition failed" means the object is already there: done', async () => {
    await start();
    uploadStatuses = [412];
    expect(await make().put(NAME, png)).toEqual({ ok: true, existed: true });
  });

  it('retries later on a server error, too many requests, a slow answer and no network', async () => {
    await start();
    for (const status of [500, 503, 429, 408]) {
      uploadStatuses = [status];
      expect(await make().put(NAME, png)).toMatchObject({ ok: false, kind: 'retry' });
    }
    const slowStore = make(100);
    server?.close();
    expect(await slowStore.put(NAME, png)).toMatchObject({ ok: false, kind: 'retry' });
  });

  it('a 401 drops the token, tries once with a new one, and then calls it an auth problem', async () => {
    await start();
    uploadStatuses = [401];
    expect(await make().put(NAME, png)).toEqual({ ok: true, existed: false });
    expect(tokensIssued).toBe(2);
    uploadStatuses = [401, 401];
    expect(await make().put(NAME, png)).toMatchObject({ ok: false, kind: 'auth' });
  });

  it('403 is an auth problem (wrong role)', async () => {
    await start();
    uploadStatuses = [403];
    expect(await make().put(NAME, png)).toMatchObject({ ok: false, kind: 'auth' });
  });

  it('a refused token request is an auth problem; a broken token server is retry', async () => {
    await start();
    tokenStatus = 400;
    expect(await make().put(NAME, png)).toMatchObject({ ok: false, kind: 'auth' });
    tokenStatus = 503;
    expect(await make().put(NAME, png)).toMatchObject({ ok: false, kind: 'retry' });
  });

  it('a key that cannot sign is an auth problem and the key never appears in the reason', async () => {
    await start();
    const bad = new GcsStore({
      bucket: 'bkt',
      key: { ...key(), private_key: 'not a key' },
      apiBase: base,
      now: () => new Date(nowMs),
      timeoutMs: 1000,
    });
    const r = await bad.put(NAME, png);
    expect(r).toMatchObject({ ok: false, kind: 'auth' });
    expect(JSON.stringify(r)).not.toContain('not a key');
  });
});

describe('readKeyFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'key-'));
  const file = (text: string): string => {
    const p = join(dir, `k${String(Math.random())}.json`);
    writeFileSync(p, text);
    return p;
  };

  it('reads a service-account key', () => {
    const k = { client_email: 'a@b', private_key: 'PEM', token_uri: 'https://t' };
    expect(
      readKeyFile(file(JSON.stringify({ ...k, type: 'service_account', project_id: 'p' }))),
    ).toEqual(k);
  });

  it('says what is wrong, never with the key text', () => {
    for (const bad of [
      file('not json PEM-SECRET'),
      file('{"client_email":"a"}'),
      join(dir, 'missing.json'),
    ]) {
      const r = readKeyFile(bad);
      expect(typeof r).toBe('string');
      expect(r).not.toContain('PEM-SECRET');
    }
    rmSync(dir, { recursive: true, force: true });
  });
});
