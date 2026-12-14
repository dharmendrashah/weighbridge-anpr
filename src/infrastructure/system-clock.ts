import { performance } from 'node:perf_hooks';
import type { Clock } from '../application/ports/clock.js';

export class SystemClock implements Clock {
  monotonicMs(): number {
    return performance.now();
  }

  wallIso(): string {
    return new Date().toISOString();
  }

  sleep(ms: number, signal?: AbortSignal): Promise<'elapsed' | 'aborted'> {
    if (signal?.aborted) return Promise.resolve('aborted');
    return new Promise((resolve) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve('aborted');
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve('elapsed');
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
