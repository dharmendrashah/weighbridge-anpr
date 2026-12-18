import type { Reachable } from '../application/ports/reachability.js';

/**
 * Makes a real request and counts any answer as reachable, an error status too. Plain TCP is not
 * enough: on 17 Dec a bad network route let the connection open and then hung every TLS handshake.
 */
export function httpReachable(url: string, timeoutMs: number): Reachable {
  return async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel();
      return true;
    } catch {
      return false;
    }
  };
}
