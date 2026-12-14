export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RingEvent {
  readonly seq: number;
  readonly ts: string;
  readonly level: EventLevel;
  readonly event: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** The last `capacity` log events, for the operator TUI. */
export class EventRing {
  private readonly items: RingEvent[] = [];
  private seq = 0;

  constructor(private readonly capacity = 500) {}

  push(level: EventLevel, event: string, fields: Readonly<Record<string, unknown>>): void {
    this.seq += 1;
    this.items.push({ seq: this.seq, ts: new Date().toISOString(), level, event, fields });
    if (this.items.length > this.capacity) this.items.shift();
  }

  since(after: number, limit: number): { events: RingEvent[]; lastSeq: number } {
    const events = this.items.filter((e) => e.seq > after).slice(-limit);
    return { events, lastSeq: this.seq };
  }
}
