import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ARCHIVE = /^events-.*\.jsonl$/;

/** Every event file in time order: the renamed ones by their time stamp, then the current one. */
export async function readLedger(dir: string): Promise<string> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const ordered = [
    ...names.filter((n) => ARCHIVE.test(n)).sort(),
    ...names.filter((n) => n === 'events.jsonl'),
  ];
  const parts = await Promise.all(ordered.map((n) => readFile(join(dir, n), 'utf8')));
  return parts.map((p) => (p === '' || p.endsWith('\n') ? p : `${p}\n`)).join('');
}
