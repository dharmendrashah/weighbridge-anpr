import { entryEndIndex, exitEndIndex, type Side } from '../domain/side.js';
import type { SensorSnapshot } from './ports/platform-sensors.js';

export type GateBlock = 'sensors_unknown' | 'middle_high' | 'exit_end_high';
export type GateResult =
  { readonly free: true } | { readonly free: false; readonly reason: GateBlock };

/**
 * 14 §3.3. The middle sensor and the head's exit end must be low. The head's own entry end is
 * ignored while it is `high` (the head is standing on it), but never while it is `unknown`.
 * The other end is not looked at: it is the other side's entry.
 */
export function bridgeFree(snapshot: SensorSnapshot, head: Side): GateResult {
  const exit = snapshot.ends[exitEndIndex(head)];
  const entry = snapshot.ends[entryEndIndex(head)];
  if (snapshot.middle === 'unknown' || exit === undefined || exit === 'unknown') {
    return { free: false, reason: 'sensors_unknown' };
  }
  if (entry === undefined || entry === 'unknown') return { free: false, reason: 'sensors_unknown' };
  if (snapshot.middle === 'high') return { free: false, reason: 'middle_high' };
  if (exit === 'high') return { free: false, reason: 'exit_end_high' };
  return { free: true };
}
