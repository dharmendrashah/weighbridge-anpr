import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLedger } from '../../src/infrastructure/ledger/read-ledger.js';

describe('reading the event files', () => {
  it('reads the archived files in time order, then the current one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
    writeFileSync(join(dir, 'events.jsonl'), 'current\n');
    writeFileSync(join(dir, 'events-20261216T100000Z.jsonl'), 'second\n');
    writeFileSync(join(dir, 'events-20261215T100000Z.jsonl'), 'first\n');
    writeFileSync(join(dir, 'notes.txt'), 'ignored\n');
    expect(await readLedger(dir)).toBe('first\nsecond\ncurrent\n');
  });

  it('a missing folder is an empty ledger', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ledger-')), 'nope');
    expect(await readLedger(dir)).toBe('');
    mkdirSync(dir);
    expect(await readLedger(dir)).toBe('');
  });

  it('keeps a file that does not end in a newline from running into the next', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
    writeFileSync(join(dir, 'events-20261215T100000Z.jsonl'), 'a');
    writeFileSync(join(dir, 'events.jsonl'), 'b\n');
    expect(await readLedger(dir)).toBe('a\nb\n');
  });
});
