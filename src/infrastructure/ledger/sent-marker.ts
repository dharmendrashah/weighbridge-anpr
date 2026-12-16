import { readFile, writeFile } from 'node:fs/promises';

/** The last site day whose report was emailed, kept in a file so an update or restart does not repeat it. */
export class SentMarker {
  constructor(private readonly path: string) {}

  async read(): Promise<string | null> {
    const text = await readFile(this.path, 'utf8').catch(() => '');
    return text.trim() === '' ? null : text.trim();
  }

  async write(day: string): Promise<void> {
    await writeFile(this.path, `${day}\n`);
  }
}
