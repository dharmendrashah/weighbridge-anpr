import type { Logger as Pino } from 'pino';
import type { LogFields, Logger } from '../../application/ports/logger.js';
import type { LedgerSink } from '../ledger/jsonl-ledger-writer.js';
import type { EventLevel, EventRing } from './event-ring.js';

/** The application's Logger on top of pino. Every event also goes to the ring that feeds the TUI, and the listed ones to the event file when it is on. */
export class PinoLogger implements Logger {
  constructor(
    private readonly pino: Pino,
    private readonly ring: EventRing | null = null,
    private readonly base: LogFields = {},
    private readonly ledger: LedgerSink | null = null,
  ) {}

  private emit(level: EventLevel, event: string, fields?: LogFields): void {
    if (level !== 'debug') this.ledger?.record(event, { ...this.base, ...fields });
    if (!this.pino.isLevelEnabled(level)) return;
    this.pino[level]({ event, ...fields }, event);
    this.ring?.push(level, event, { ...this.base, ...fields });
  }

  debug(event: string, fields?: LogFields): void {
    this.emit('debug', event, fields);
  }
  info(event: string, fields?: LogFields): void {
    this.emit('info', event, fields);
  }
  warn(event: string, fields?: LogFields): void {
    this.emit('warn', event, fields);
  }
  error(event: string, fields?: LogFields): void {
    this.emit('error', event, fields);
  }
  child(fields: LogFields): Logger {
    return new PinoLogger(
      this.pino.child(fields),
      this.ring,
      { ...this.base, ...fields },
      this.ledger,
    );
  }
}
