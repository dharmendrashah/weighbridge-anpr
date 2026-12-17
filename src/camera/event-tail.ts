import { mkdir, open, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PHASES, type Phase, type Side } from './shots.js';

export interface PhaseEvent {
  readonly ts: Date;
  readonly phase: Phase;
  readonly cycleId: string;
  readonly side: Side;
  readonly backendId: string | null;
  readonly lateOf: string | null;
}

export interface TailBatch {
  readonly events: readonly PhaseEvent[];
  /** Remember how far this batch read. Call it after the events are safely written down. */
  commit(): Promise<void>;
}

interface Cursor {
  readonly ino: number;
  readonly offset: number;
}

interface Found {
  readonly name: string;
  readonly ino: number;
  readonly size: number;
}

const CURRENT = 'events.jsonl';
const ARCHIVE = /^events-\d{8}T\d{6}Z(-\d+)?\.jsonl$/;
const MAX_READ = 4 * 1024 * 1024;
const FIRST_START_MAX_AGE_MS = 120_000;

function parse(text: string): PhaseEvent | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.ev !== 'cycle_phase') return null;
  const ts = new Date(String(o.ts));
  const { phase, cycleId, side, backendId, lateOf } = o;
  if (
    Number.isNaN(ts.getTime()) ||
    typeof phase !== 'string' ||
    !(PHASES as readonly string[]).includes(phase) ||
    typeof cycleId !== 'string' ||
    (side !== 'LEFT' && side !== 'RIGHT')
  ) {
    return null;
  }
  return {
    ts,
    phase: phase as Phase,
    cycleId,
    side,
    backendId: typeof backendId === 'string' && backendId !== '' ? backendId : null,
    lateOf: typeof lateOf === 'string' ? lateOf : null,
  };
}

/**
 * Follows the controller's event file (18 §7.6) without writing to it. It copes with rotation: the
 * cursor is the file's inode and a byte offset, so a renamed file is finished before the new one.
 */
export class EventTail {
  constructor(
    private readonly dir: string,
    private readonly cursorPath: string,
    private readonly now: () => Date,
  ) {}

  async poll(): Promise<TailBatch> {
    const files = await this.list();
    const saved = await this.readCursor();
    const events: PhaseEvent[] = [];
    let next = saved;
    if (files.length > 0) {
      const maxAge = saved === null ? FIRST_START_MAX_AGE_MS : Infinity;
      let index = saved === null ? -1 : files.findIndex((f) => f.ino === saved.ino);
      let offset = index < 0 ? 0 : (saved?.offset ?? 0);
      index = Math.max(index, 0);
      for (; index < files.length; index += 1) {
        const file = files[index];
        if (file === undefined) break;
        if (offset > file.size) offset = 0;
        const read = await this.readLines(file, offset);
        for (const text of read.lines) {
          const event = parse(text);
          if (event !== null && this.now().getTime() - event.ts.getTime() <= maxAge)
            events.push(event);
        }
        offset = read.offset;
        next = { ino: file.ino, offset };
        const last = index === files.length - 1;
        if (last || offset < file.size) break;
        offset = 0;
      }
    }
    return {
      events,
      commit: async () => {
        if (next !== null) await this.writeCursor(next);
      },
    };
  }

  private async list(): Promise<Found[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const ordered = [
      ...names.filter((n) => ARCHIVE.test(n)).sort(),
      ...names.filter((n) => n === CURRENT),
    ];
    const found: Found[] = [];
    for (const name of ordered) {
      try {
        const s = await stat(join(this.dir, name));
        found.push({ name, ino: s.ino, size: s.size });
      } catch {
        // renamed or removed between the listing and now: the next poll sees it
      }
    }
    return found;
  }

  private async readLines(
    file: Found,
    offset: number,
  ): Promise<{ lines: string[]; offset: number }> {
    const length = Math.min(file.size - offset, MAX_READ);
    if (length <= 0) return { lines: [], offset };
    const handle = await open(join(this.dir, file.name), 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (end < 0) return { lines: [], offset };
      const text = buffer.subarray(0, end).toString('utf8');
      return { lines: text.split('\n'), offset: offset + end + 1 };
    } finally {
      await handle.close();
    }
  }

  private async readCursor(): Promise<Cursor | null> {
    try {
      const o = JSON.parse(await readFile(this.cursorPath, 'utf8')) as Partial<Cursor>;
      return typeof o.ino === 'number' && typeof o.offset === 'number'
        ? { ino: o.ino, offset: o.offset }
        : null;
    } catch {
      return null;
    }
  }

  private async writeCursor(cursor: Cursor): Promise<void> {
    await mkdir(dirname(this.cursorPath), { recursive: true });
    const tmp = `${this.cursorPath}.tmp`;
    await writeFile(tmp, JSON.stringify(cursor));
    await rename(tmp, this.cursorPath);
  }
}
