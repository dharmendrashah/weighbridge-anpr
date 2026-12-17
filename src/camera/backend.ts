import { maskSecrets } from './schema.js';
import type { BackendPort, PostResult } from './poster.js';

export interface BackendOptions {
  readonly url: string;
  readonly token: string;
  readonly timeoutMs: number;
}

/** `POST add-images` with the bearer token (19 §2). It is sent once and never retried (D26, D42). */
export class HttpBackend implements BackendPort {
  constructor(private readonly o: BackendOptions) {}

  async post(id: string, images: readonly string[]): Promise<PostResult> {
    try {
      const response = await fetch(this.o.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.o.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ id, images }),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
      await response.body?.cancel();
      return response.ok ? { ok: true } : { ok: false, reason: `HTTP ${String(response.status)}` };
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return {
          ok: false,
          reason: `no answer in ${String(Math.round(this.o.timeoutMs / 1000))} s (the backend may have received it)`,
        };
      }
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: maskSecrets(text).split(this.o.token).join('***') };
    }
  }
}
