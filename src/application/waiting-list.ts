import { firstWins, NO_RECORD, type AnprRecord } from '../domain/anpr-record.js';
import type { Side } from '../domain/side.js';
import type { VehicleNumber } from '../domain/vehicle-number.js';

export interface WaitingEntry {
  /** The list key: the plate key, or `<plate>|<side>` for a placeholder plate. */
  readonly key: string;
  readonly number: VehicleNumber;
  readonly side: Side;
  readonly firstSeenMs: number;
  lastSeenMs: number;
  conflictLogged: boolean;
  /** What ANPR said about the backend record. It goes onto the cycle when the plate is admitted. */
  record: AnprRecord;
}

export type TouchResult =
  | {
      readonly kind: 'entry';
      readonly entry: WaitingEntry;
      readonly position: number;
      readonly sideConflict: boolean;
    }
  | { readonly kind: 'full' }
  | { readonly kind: 'blocked' };

/**
 * Plates that answered 409 and are still retrying, in first-seen order (15 R2). Nothing is stored
 * for a plate that stopped retrying: it drops out `ttlS` after its last post. A Map keeps insertion
 * order, which is the arrival order, so there is no separate counter to keep.
 */
export class WaitingList {
  private readonly entries = new Map<string, WaitingEntry>();
  private readonly blocked = new Map<string, number>();

  constructor(private readonly d: { ttlS: number; max: number; skipBlockS: number }) {}

  touch(
    key: string,
    number: VehicleNumber,
    side: Side,
    nowMs: number,
    record: AnprRecord = NO_RECORD,
  ): TouchResult {
    this.sweep(nowMs);
    if (this.blocked.has(key)) return { kind: 'blocked' };
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      existing.lastSeenMs = nowMs;
      existing.record = firstWins(existing.record, record);
      const sideConflict = existing.side !== side && !existing.conflictLogged;
      if (sideConflict) existing.conflictLogged = true;
      return { kind: 'entry', entry: existing, position: this.positionOf(key), sideConflict };
    }
    if (this.entries.size >= this.d.max) return { kind: 'full' };
    const entry: WaitingEntry = {
      key,
      number,
      side,
      firstSeenMs: nowMs,
      lastSeenMs: nowMs,
      conflictLogged: false,
      record,
    };
    this.entries.set(key, entry);
    return { kind: 'entry', entry, position: this.entries.size, sideConflict: false };
  }

  head(nowMs: number): WaitingEntry | null {
    this.sweep(nowMs);
    return this.entries.values().next().value ?? null;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  remove(key: string): boolean {
    return this.entries.delete(key);
  }

  /** Drops the plate and refuses it for `skipBlockS`, or the camera would put it straight back. */
  skip(key: string, nowMs: number): void {
    this.entries.delete(key);
    if (this.d.skipBlockS > 0) this.blocked.set(key, nowMs + this.d.skipBlockS * 1000);
  }

  list(nowMs: number): readonly WaitingEntry[] {
    this.sweep(nowMs);
    return [...this.entries.values()];
  }

  private positionOf(key: string): number {
    let i = 1;
    for (const k of this.entries.keys()) {
      if (k === key) return i;
      i += 1;
    }
    return i;
  }

  private sweep(nowMs: number): void {
    const ttlMs = this.d.ttlS * 1000;
    for (const [key, e] of this.entries) if (nowMs - e.lastSeenMs > ttlMs) this.entries.delete(key);
    for (const [key, until] of this.blocked) if (nowMs >= until) this.blocked.delete(key);
  }
}
