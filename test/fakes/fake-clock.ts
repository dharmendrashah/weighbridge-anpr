import type { Clock } from '../../src/application/ports/clock.js';

interface Timer {
  at: number;
  finish: (result: 'elapsed' | 'aborted') => void;
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class FakeClock implements Clock {
  now = 1_000;
  private timers: Timer[] = [];

  monotonicMs(): number {
    return this.now;
  }

  wallIso(): string {
    return new Date(1_700_000_000_000 + this.now).toISOString();
  }

  sleep(ms: number, signal?: AbortSignal): Promise<'elapsed' | 'aborted'> {
    if (signal?.aborted) return Promise.resolve('aborted');
    return new Promise((resolve) => {
      const timer: Timer = {
        at: this.now + ms,
        finish: (result) => {
          this.timers = this.timers.filter((t) => t !== timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
      };
      const onAbort = (): void => {
        timer.finish('aborted');
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.timers.push(timer);
    });
  }

  /** Moves time forward, firing timers in order and letting woken code queue new ones. */
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    await flush();
    for (;;) {
      const next = this.timers.filter((t) => t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.now = Math.max(this.now, next.at);
      next.finish('elapsed');
      await flush();
    }
    this.now = target;
    await flush();
  }

  /** Advances in small steps until the condition holds. Fails if it never does. */
  async until(condition: () => boolean, maxMs = 600_000, stepMs = 50): Promise<void> {
    for (let spent = 0; spent <= maxMs; spent += stepMs) {
      if (condition()) return;
      await this.advance(stepMs);
    }
    throw new Error(`condition not met within ${maxMs} ms of fake time`);
  }

  /** Awaits a promise while time moves. */
  async settle<T>(promise: Promise<T>, maxMs = 600_000): Promise<T> {
    let done = false;
    const result = promise.finally(() => {
      done = true;
    });
    await this.until(() => done, maxMs);
    return result;
  }
}
