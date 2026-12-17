import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ObjectStore, PutResult } from './uploader.js';

export interface ServiceAccountKey {
  readonly client_email: string;
  readonly private_key: string;
  readonly token_uri: string;
}

export interface GcsOptions {
  readonly bucket: string;
  readonly key: ServiceAccountKey;
  readonly now: () => Date;
  readonly timeoutMs: number;
  /** Where the storage API lives. Only tests change it. */
  readonly apiBase?: string;
}

type Token = { ok: true; value: string } | { ok: false; result: PutResult };

const SCOPE = 'https://www.googleapis.com/auth/devstorage.read_write';
const GRANT = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const LIFETIME_S = 3600;
const RENEW_BEFORE_MS = 300_000;

const b64 = (value: string | Buffer): string => Buffer.from(value).toString('base64url');
const retry = (reason: string): PutResult => ({ ok: false, kind: 'retry', reason });
const auth = (reason: string): PutResult => ({ ok: false, kind: 'auth', reason });

/**
 * Google Cloud Storage by hand (19 D24): a service-account JWT signed with `node:crypto` is swapped for a
 * token, and each picture is created with `ifGenerationMatch=0` so an existing object is never replaced (D25).
 */
export class GcsStore implements ObjectStore {
  private token: { value: string; until: number } | null = null;

  constructor(private readonly o: GcsOptions) {}

  async put(name: string, data: Buffer): Promise<PutResult> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.accessToken();
      if (!token.ok) return token.result;
      let status: number;
      try {
        status = await this.upload(name, data, token.value);
      } catch (error) {
        return retry(String(error instanceof Error ? error.message : error));
      }
      if (status >= 200 && status < 300) return { ok: true, existed: false };
      if (status === 412) return { ok: true, existed: true };
      if (status === 401 && attempt === 0) {
        this.token = null;
        continue;
      }
      if (status >= 500 || status === 408 || status === 429) return retry(`HTTP ${String(status)}`);
      return auth(`HTTP ${String(status)}`);
    }
    return auth('HTTP 401');
  }

  private async upload(name: string, data: Buffer, token: string): Promise<number> {
    const base = this.o.apiBase ?? 'https://storage.googleapis.com';
    const url =
      `${base}/upload/storage/v1/b/${encodeURIComponent(this.o.bucket)}/o` +
      `?uploadType=media&ifGenerationMatch=0&name=${encodeURIComponent(name)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(this.o.timeoutMs),
    });
    await response.body?.cancel();
    return response.status;
  }

  private async accessToken(): Promise<Token> {
    const now = this.o.now().getTime();
    if (this.token !== null && now < this.token.until) return { ok: true, value: this.token.value };
    let assertion: string;
    try {
      assertion = this.assertion(now);
    } catch {
      return { ok: false, result: auth('the key file cannot sign') };
    }
    try {
      const response = await fetch(this.o.key.token_uri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: GRANT, assertion }).toString(),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const reason = `token HTTP ${String(response.status)}`;
        return { ok: false, result: response.status >= 500 ? retry(reason) : auth(reason) };
      }
      const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
      if (typeof body.access_token !== 'string') {
        return { ok: false, result: auth('token answer had no access_token') };
      }
      const seconds = typeof body.expires_in === 'number' ? body.expires_in : LIFETIME_S;
      this.token = { value: body.access_token, until: now + seconds * 1000 - RENEW_BEFORE_MS };
      return { ok: true, value: body.access_token };
    } catch (error) {
      return { ok: false, result: retry(String(error instanceof Error ? error.message : error)) };
    }
  }

  private assertion(nowMs: number): string {
    const iat = Math.floor(nowMs / 1000);
    const head = b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64(
      JSON.stringify({
        iss: this.o.key.client_email,
        scope: SCOPE,
        aud: this.o.key.token_uri,
        iat,
        exp: iat + LIFETIME_S,
      }),
    );
    const signature = createSign('RSA-SHA256')
      .update(`${head}.${claims}`)
      .sign(this.o.key.private_key);
    return `${head}.${claims}.${b64(signature)}`;
  }
}

/** Reads the key file. A text means it cannot be used (and says why, without showing the key). */
export function readKeyFile(path: string): ServiceAccountKey | string {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === undefined
      ? `key file ${path} is not valid JSON`
      : `cannot read key file ${path} (${code})`;
  }
  const k = raw as Record<string, unknown> | null;
  const { client_email, private_key, token_uri } = k ?? {};
  if (
    typeof client_email !== 'string' ||
    typeof private_key !== 'string' ||
    typeof token_uri !== 'string'
  ) {
    return `key file ${path} needs client_email, private_key and token_uri`;
  }
  return { client_email, private_key, token_uri };
}
