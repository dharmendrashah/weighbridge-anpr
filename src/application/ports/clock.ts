export interface Clock {
  /** Drives every duration, window and cooldown. */
  monotonicMs(): number;
  /** Log timestamps only. */
  wallIso(): string;
  /** Resolves, never rejects. */
  sleep(ms: number, signal?: AbortSignal): Promise<'elapsed' | 'aborted'>;
}
