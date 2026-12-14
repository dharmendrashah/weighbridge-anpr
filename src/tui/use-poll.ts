import type { AdminEvents } from '../admin-contract/index.js';
import type { AdminApi } from './api-client.js';
import { useEffect, useRef, useState } from 'react';

export interface Polled<T> {
  readonly data: T | null;
  readonly error: Error | null;
}

/** Calls the latest `fetch` every `intervalMs`, one call at a time. Keeps the last good data when a call fails. */
export function usePoll<T>(fetch: () => Promise<T>, intervalMs: number): Polled<T> {
  const latest = useRef(fetch);
  latest.current = fetch;
  const [state, setState] = useState<Polled<T>>({ data: null, error: null });

  useEffect(() => {
    let alive = true;
    let timer: NodeJS.Timeout | undefined;

    const tick = (): void => {
      latest
        .current()
        .then(
          (data) => {
            if (alive) setState({ data, error: null });
          },
          (error: unknown) => {
            if (alive) {
              setState((old) => ({
                data: old.data,
                error: error instanceof Error ? error : new Error(String(error)),
              }));
            }
          },
        )
        .finally(() => {
          if (alive) timer = setTimeout(tick, intervalMs);
        });
    };
    tick();

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [intervalMs]);

  return state;
}

export interface LiveEvents {
  readonly events: readonly AdminEvents['events'][number][];
  readonly error: Error | null;
}

const KEEP = 300;

/** Tails `/admin/events`, remembering the last sequence number. A restart (lower seq) clears the list. */
export function useEvents(
  api: Pick<AdminApi, 'events'>,
  intervalMs: number,
  paused: boolean,
): LiveEvents {
  const [events, setEvents] = useState<AdminEvents['events']>([]);
  const [error, setError] = useState<Error | null>(null);
  const after = useRef(0);
  // The controller may have restarted while it was out of reach, and its numbers start again
  // from 1. After any failure the whole list is read again rather than continued.
  const resync = useRef(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let alive = true;
    let timer: NodeJS.Timeout | undefined;

    const tick = (): void => {
      if (pausedRef.current) {
        timer = setTimeout(tick, intervalMs);
        return;
      }
      api
        .events(after.current, 200)
        .then((batch) => {
          if (!alive) return;
          setError(null);
          if (resync.current) {
            resync.current = false;
            after.current = batch.lastSeq;
            setEvents(batch.events.slice(-KEEP));
            return;
          }
          if (batch.lastSeq < after.current) {
            after.current = 0;
            setEvents([]);
            return;
          }
          after.current = batch.lastSeq;
          if (batch.events.length > 0) setEvents((old) => [...old, ...batch.events].slice(-KEEP));
        })
        .catch((e: unknown) => {
          if (!alive) return;
          resync.current = true;
          after.current = 0;
          setError(e instanceof Error ? e : new Error(String(e)));
        })
        .finally(() => {
          if (alive) timer = setTimeout(tick, intervalMs);
        });
    };
    tick();

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, intervalMs]);

  return { events, error };
}
