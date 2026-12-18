import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Log } from './log.js';
import { maskSecrets } from './schema.js';

export type PutResult =
  | { readonly ok: true; readonly existed: boolean }
  | { readonly ok: false; readonly kind: 'retry' | 'auth'; readonly reason: string };

/** Creates an object and never replaces one (19 D25). Never throws. */
export interface ObjectStore {
  put(name: string, data: Buffer): Promise<PutResult>;
}

export interface UploaderDeps {
  readonly spoolDir: string;
  readonly store: ObjectStore;
  readonly now: () => Date;
  readonly log: Log;
  /** First part of the object name, `vehicle-cycles` (D31). */
  readonly prefix: string;
  readonly timeZone: string;
  readonly concurrency: number;
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
  /** The wait after a refusal (wrong key or role): a person has to fix it, so it is not hammered. */
  readonly authRetryMs: number;
}

export interface UploadStatus {
  readonly uploaded: number;
  readonly pending: number;
  readonly problem: string | null;
  readonly nextTryAt: string | null;
}

interface Job {
  readonly dir: string;
  readonly file: string;
  readonly object: string;
  readonly order: readonly [number, number];
}

/** `{seq}-{event}-{ip}-{unix}-{weighbridge}.png`; older shots have no weighbridge part. */
export const PICTURE = /^(\d+)-[a-z]+-[\d.]+-\d+(?:-[A-Za-z0-9_]+)?\.png$/;
const DONE_DIR = 'uploaded';

/** The object name of a shot: one folder per cycle under the backend id, so two weighings of a truck stay apart. */
export function objectName(
  prefix: string,
  day: string,
  backendId: string,
  cycleId: string,
  file: string,
): string {
  return `${prefix}/${day}/${backendId}/${cycleId.replace(/[^A-Za-z0-9_-]/g, '_')}/${file}`;
}

export function dateParts(at: Date, timeZone: string): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string): string => p.find((x) => x.type === type)?.value ?? '';
  return `${get('year')}/${get('month')}/${get('day')}`;
}

/**
 * Sends the pictures in the spool to the object store (19 D21, D25). A sent picture is deleted and an empty
 * file with the same name is kept in `uploaded/` as the record of what was sent. After a failure it waits
 * (longer each time) and tries again. Files are the only state, so a restart just scans again.
 */
export class Uploader {
  private busy = false;
  private uploaded = 0;
  private pending = 0;
  private failures = 0;
  private blockedUntil = 0;
  private problem: string | null = null;

  constructor(private readonly d: UploaderDeps) {}

  status(): UploadStatus {
    return {
      uploaded: this.uploaded,
      pending: this.pending,
      problem: this.problem,
      nextTryAt: this.blockedUntil > 0 ? new Date(this.blockedUntil).toISOString() : null,
    };
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const jobs = await this.scan();
      this.pending = jobs.length;
      if (this.d.now().getTime() < this.blockedUntil || jobs.length === 0) return;
      await this.run(jobs);
    } catch (error) {
      this.d.log('error', 'upload_error', { error: maskSecrets(String(error)) });
    } finally {
      this.busy = false;
    }
  }

  private async scan(): Promise<Job[]> {
    const jobs: Job[] = [];
    for (const folder of await readdir(this.d.spoolDir).catch(() => [] as string[])) {
      const dir = join(this.d.spoolDir, folder);
      const header = await readFile(join(dir, 'cycle.json'), 'utf8').then(
        (text) => JSON.parse(text) as { backendId?: unknown; cycleId?: unknown; firstTs?: unknown },
        () => null,
      );
      if (
        typeof header?.backendId !== 'string' ||
        typeof header.cycleId !== 'string' ||
        typeof header.firstTs !== 'string'
      ) {
        continue;
      }
      const first = new Date(header.firstTs);
      const day = dateParts(first, this.d.timeZone);
      for (const file of await readdir(dir).catch(() => [] as string[])) {
        const m = PICTURE.exec(file);
        if (m === null) continue;
        jobs.push({
          dir,
          file,
          object: objectName(this.d.prefix, day, header.backendId, header.cycleId, file),
          order: [first.getTime(), Number(m[1])],
        });
      }
    }
    return jobs.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
  }

  private async run(jobs: Job[]): Promise<void> {
    const queue = [...jobs];
    let stop = false;
    const worker = async (): Promise<void> => {
      for (let job = queue.shift(); job !== undefined && !stop; job = queue.shift()) {
        const data = await readFile(join(job.dir, job.file)).catch(() => null);
        if (data === null) {
          this.pending -= 1;
          continue;
        }
        const result = await this.d.store
          .put(job.object, data)
          .catch((error: unknown): PutResult => ({
            ok: false,
            kind: 'retry',
            reason: String(error),
          }));
        if (result.ok) {
          await this.finish(job, result.existed);
          this.failures = 0;
          this.problem = null;
          this.blockedUntil = 0;
          continue;
        }
        stop = true;
        this.fail(result, job);
      }
    };
    await Promise.all(Array.from({ length: this.d.concurrency }, worker));
  }

  private async finish(job: Job, existed: boolean): Promise<void> {
    await mkdir(join(job.dir, DONE_DIR), { recursive: true });
    await writeFile(join(job.dir, DONE_DIR, job.file), '');
    await rm(join(job.dir, job.file), { force: true });
    this.uploaded += 1;
    this.pending -= 1;
    this.d.log('info', 'picture_uploaded', { object: job.object, existed });
  }

  private fail(result: { kind: 'retry' | 'auth'; reason: string }, job: Job): void {
    const reason = maskSecrets(result.reason);
    const wait =
      result.kind === 'auth'
        ? this.d.authRetryMs
        : Math.min(this.d.retryBaseMs * 2 ** this.failures, this.d.retryMaxMs);
    this.failures += 1;
    this.blockedUntil = this.d.now().getTime() + wait;
    this.problem = `${result.kind === 'auth' ? 'upload refused' : 'upload failing'}: ${reason}`;
    this.d.log('warn', 'upload_failed', {
      object: job.object,
      kind: result.kind,
      reason,
      retryInMs: wait,
    });
  }
}
