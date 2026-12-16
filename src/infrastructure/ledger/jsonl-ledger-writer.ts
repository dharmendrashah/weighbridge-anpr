import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, rename, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { LedgerStatus } from '../../application/ports/ledger-status.js';
import { LEDGER_EVENTS, LEDGER_VERSION } from '../../ledger-contract/index.js';

export interface LedgerSink {
  record(event: string, fields: Readonly<Record<string, unknown>>): void;
}

export interface LedgerWriterOptions {
  readonly dir: string;
  /** The file is renamed and a new one started at this size, and at midnight UTC. */
  readonly maxBytes: number;
  readonly weighbridgeId: string;
  readonly now?: () => Date;
  /** How long to wait before trying a failed disk again. */
  readonly retryMs?: number;
  /** Called at most once a minute with the reason the disk could not be written. */
  readonly onProblem?: (error: string) => void;
}

interface Entry {
  readonly ts: Date;
  readonly ev: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

const FILE = 'events.jsonl';
const MAX_QUEUE = 1000;
const MAX_LINE_BYTES = 8192;
const COMMON = new Set(['v', 'seq', 'boot', 'ts', 'ev', 'wb']);
const day = (d: Date): string => d.toISOString().slice(0, 10);
const compact = (d: Date): string => d.toISOString().replace(/[-:]|\.\d+/g, '');

/**
 * Appends the listed log events to one JSON-lines file for the checker. It never blocks and never
 * throws: a full queue drops the oldest line, a bad disk drops lines and is retried later. The
 * controller keeps working either way.
 */
export class JsonlLedgerWriter implements LedgerSink {
  private readonly boot = randomUUID().slice(0, 8);
  private readonly now: () => Date;
  private readonly retryMs: number;
  private queue: Entry[] = [];
  private dropped = 0;
  private ok = true;
  private lastErrorAt: string | null = null;
  private lastWarnMs = 0;
  private running: Promise<void> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private handle: FileHandle | null = null;
  private size = 0;
  private seq = 0;
  private fileDay = '';

  constructor(private readonly o: LedgerWriterOptions) {
    this.now = o.now ?? (() => new Date());
    this.retryMs = o.retryMs ?? 30_000;
  }

  record(event: string, fields: Readonly<Record<string, unknown>>): void {
    if (!LEDGER_EVENTS.has(event)) return;
    if (!this.ok) {
      this.dropped += 1;
      return;
    }
    this.queue.push({ ts: this.now(), ev: event, fields });
    if (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.dropped += 1;
    }
    this.kick();
  }

  private kick(): void {
    this.running ??= this.drain().finally(() => {
      this.running = null;
    });
  }

  status(): LedgerStatus {
    return {
      ok: this.ok,
      queued: this.queue.length,
      dropped: this.dropped,
      lastErrorAt: this.lastErrorAt,
    };
  }

  /** Resolves when everything recorded so far has been written, or dropped. */
  async flush(): Promise<void> {
    while (this.running !== null) await this.running;
  }

  async stop(): Promise<void> {
    await this.flush();
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    await this.close();
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0 && this.ok) {
      const batch = this.queue;
      this.queue = [];
      try {
        await this.write(batch);
      } catch (error) {
        this.fail(batch.length, error);
      }
    }
  }

  private async write(batch: readonly Entry[]): Promise<void> {
    await this.ensureOpen();
    let pending = '';
    const commit = async (): Promise<void> => {
      if (pending === '') return;
      const text = pending;
      pending = '';
      await this.handle?.write(text);
      await this.handle?.datasync();
    };
    for (const entry of batch) {
      const line = this.line(entry);
      const bytes = Buffer.byteLength(line);
      const crossedMidnight = day(entry.ts) !== this.fileDay;
      if (this.size > 0 && (crossedMidnight || this.size + bytes > this.o.maxBytes)) {
        await commit();
        await this.rotate(entry.ts);
      }
      pending += line;
      this.size += bytes;
      this.fileDay = this.size === bytes ? day(entry.ts) : this.fileDay;
    }
    await commit();
  }

  private line(entry: Entry): string {
    this.seq += 1;
    const head = {
      v: LEDGER_VERSION,
      seq: this.seq,
      boot: this.boot,
      ts: entry.ts.toISOString(),
      ev: entry.ev,
      wb: this.o.weighbridgeId,
    };
    const extra = Object.fromEntries(Object.entries(entry.fields).filter(([k]) => !COMMON.has(k)));
    const full = JSON.stringify({ ...head, ...extra }) + '\n';
    return Buffer.byteLength(full) <= MAX_LINE_BYTES
      ? full
      : JSON.stringify({ ...head, trunc: true }) + '\n';
  }

  private async ensureOpen(): Promise<void> {
    if (this.handle !== null) return;
    await mkdir(this.o.dir, { recursive: true });
    const path = join(this.o.dir, FILE);
    const info = await stat(path).catch(() => null);
    if (info !== null && info.size > 0 && day(info.mtime) < day(this.now())) {
      await this.archive(info.mtime);
      this.size = 0;
      this.seq = 0;
      this.fileDay = day(this.now());
    } else if (info !== null && info.size > 0) {
      this.size = info.size;
      this.fileDay = day(info.mtime);
    } else {
      this.size = 0;
      this.seq = 0;
      this.fileDay = day(this.now());
    }
    const handle = await open(path, 'a+');
    try {
      if (this.size > 0) await this.repairTail(handle);
    } catch (error) {
      await handle.close();
      throw error;
    }
    this.handle = handle;
  }

  /** Ends a half-written last line and carries `seq` on from the last complete one. */
  private async repairTail(handle: FileHandle): Promise<void> {
    const length = Math.min(this.size, MAX_LINE_BYTES * 2);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, this.size - length);
    const text = buffer.toString('utf8');
    if (!text.endsWith('\n')) {
      await handle.write('\n');
      this.size += 1;
    }
    const complete = text.split('\n').slice(0, -1).reverse();
    for (const l of complete) {
      try {
        const seq = (JSON.parse(l) as { seq?: unknown }).seq;
        if (typeof seq === 'number') {
          this.seq = seq;
          return;
        }
      } catch {
        // a damaged line: look at the one before it
      }
    }
    this.seq = 0;
  }

  private async rotate(at: Date): Promise<void> {
    await this.close();
    await this.archive(at);
    this.size = 0;
    this.seq = 0;
    this.fileDay = day(at);
    this.handle = await open(join(this.o.dir, FILE), 'a+');
  }

  private async archive(stamp: Date): Promise<void> {
    const from = join(this.o.dir, FILE);
    let to = join(this.o.dir, `events-${compact(stamp)}.jsonl`);
    for (let n = 1; existsSync(to); n++)
      to = join(this.o.dir, `events-${compact(stamp)}-${n}.jsonl`);
    await rename(from, to);
  }

  private async close(): Promise<void> {
    const handle = this.handle;
    this.handle = null;
    await handle?.close().catch(() => undefined);
  }

  private fail(lost: number, error: unknown): void {
    this.ok = false;
    this.dropped += lost;
    this.lastErrorAt = this.now().toISOString();
    void this.close();
    const nowMs = Date.now();
    if (nowMs - this.lastWarnMs >= 60_000) {
      this.lastWarnMs = nowMs;
      this.o.onProblem?.(error instanceof Error ? error.message : String(error));
    }
    this.retryTimer = setTimeout(() => void this.retry(), this.retryMs);
    this.retryTimer.unref();
  }

  private async retry(): Promise<void> {
    try {
      await this.ensureOpen();
      this.ok = true;
      this.kick();
    } catch (error) {
      this.fail(0, error);
    }
  }
}
