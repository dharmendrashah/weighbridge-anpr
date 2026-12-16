import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SentMarker } from '../../src/infrastructure/ledger/sent-marker.js';

describe('the sent-day marker', () => {
  it('is empty until a day is written, then returns it, also for a new reader', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'marker-')), 'report-sent');
    expect(await new SentMarker(path).read()).toBeNull();
    await new SentMarker(path).write('2026-12-15');
    expect(await new SentMarker(path).read()).toBe('2026-12-15');
  });

  it('a folder that does not exist is empty, and writing it fails loudly', async () => {
    const marker = new SentMarker(join(tmpdir(), 'no-such-dir-xyz', 'report-sent'));
    expect(await marker.read()).toBeNull();
    await expect(marker.write('2026-12-15')).rejects.toThrow();
  });
});
