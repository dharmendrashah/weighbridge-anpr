import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Log } from './log.js';
import { maskSecrets } from './schema.js';
import { dateParts, objectName, PICTURE } from './uploader.js';
import type { Notify } from './watch.js';

export type PostResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Tells the backend which pictures a cycle has. Never throws. */
export interface BackendPort {
  post(id: string, images: readonly string[]): Promise<PostResult>;
}

export interface PosterDeps {
  readonly spoolDir: string;
  readonly backend: BackendPort;
  readonly now: () => Date;
  readonly log: Log;
  readonly bucket: string;
  readonly prefix: string;
  readonly timeZone: string;
  /** How long after `ended` the folder must stay quiet before it is posted. */
  readonly settleMs: number;
  /** `null`: failures are only logged and shown in status.json. */
  readonly notify: Notify | null;
  readonly weighbridgeId: string;
  /** At most one WhatsApp message in this time; the failures in between are counted in the next one. */
  readonly alertEveryMs: number;
}

export interface PostStatus {
  readonly posted: number;
  readonly failed: number;
  readonly uncertain: number;
  readonly waiting: number;
  readonly problem: string | null;
}

interface Header {
  readonly cycleId: string;
  readonly backendId: string;
  readonly backendIdRaw?: string;
  readonly firstTs: string;
}

interface Row {
  readonly dir: string;
  readonly header: Header;
  readonly firstMs: number;
  readonly names: readonly string[];
}

const FINAL = ['posted', 'failed', 'uncertain', 'empty'] as const;

/**
 * Posts each finished cycle to the backend once, fire and forget (19 D26, D42). The folder says where it
 * is: `posting` is written before the call, then `posted`, `failed`, `uncertain` or `empty`. A failure is
 * logged and sent to WhatsApp, and never sent again by itself. Files are the only state.
 */
export class Poster {
  private busy = false;
  private posted = 0;
  private failed = 0;
  private uncertain = 0;
  private waiting = 0;
  private problem: string | null = null;
  private lastAlert: number | null = null;
  private suppressed = 0;
  private readonly inflight = new Set<Promise<void>>();

  constructor(private readonly d: PosterDeps) {}

  status(): PostStatus {
    return {
      posted: this.posted,
      failed: this.failed,
      uncertain: this.uncertain,
      waiting: this.waiting,
      problem: this.problem,
    };
  }

  /** Waits for the WhatsApp messages that are on their way. */
  async flush(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const rows = await this.scan();
      this.waiting = 0;
      for (const row of rows) {
        if (row.names.includes('posting')) await this.markUncertain(row);
        else if (await this.ready(row)) await this.post(row);
        else this.waiting += 1;
      }
    } catch (error) {
      this.d.log('error', 'post_error', { error: maskSecrets(String(error)) });
    } finally {
      this.busy = false;
    }
  }

  private async scan(): Promise<Row[]> {
    let posted = 0;
    let failed = 0;
    let uncertain = 0;
    const rows: Row[] = [];
    for (const folder of await readdir(this.d.spoolDir).catch(() => [] as string[])) {
      const dir = join(this.d.spoolDir, folder);
      const header = await readFile(join(dir, 'cycle.json'), 'utf8').then(
        (text) => JSON.parse(text) as Partial<Header>,
        () => null,
      );
      if (
        typeof header?.backendId !== 'string' ||
        header.backendId === '' ||
        typeof header.firstTs !== 'string' ||
        typeof header.cycleId !== 'string'
      ) {
        continue;
      }
      const names = await readdir(dir).catch(() => [] as string[]);
      if (names.includes('posted')) posted += 1;
      else if (names.includes('failed')) failed += 1;
      else if (names.includes('uncertain')) uncertain += 1;
      if (FINAL.some((marker) => names.includes(marker))) continue;
      rows.push({
        dir,
        header: header as Header,
        firstMs: new Date(header.firstTs).getTime(),
        names,
      });
    }
    [this.posted, this.failed, this.uncertain] = [posted, failed, uncertain];
    return rows.sort((a, b) => a.firstMs - b.firstMs);
  }

  private async ready(row: Row): Promise<boolean> {
    if (!row.names.includes('ended')) return false;
    if (row.names.some((n) => n.endsWith('.png') || n.endsWith('.part'))) return false;
    const ended = await stat(join(row.dir, 'ended')).catch(() => null);
    return ended !== null && this.d.now().getTime() - ended.mtimeMs >= this.d.settleMs;
  }

  private async post(row: Row): Promise<void> {
    const { header } = row;
    const files = (await readdir(join(row.dir, 'uploaded')).catch(() => [] as string[]))
      .filter((f) => PICTURE.test(f))
      .sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]));
    if (files.length === 0) {
      await writeFile(join(row.dir, 'empty'), '');
      this.d.log('info', 'post_skipped', { cycleId: header.cycleId, reason: 'no_pictures' });
      return;
    }
    const day = dateParts(new Date(header.firstTs), this.d.timeZone);
    const images = files.map(
      (f) =>
        `gs://${this.d.bucket}/${objectName(this.d.prefix, day, header.backendId, header.cycleId, f)}`,
    );
    const id = header.backendIdRaw ?? header.backendId;
    await writeFile(join(row.dir, 'posting'), '');
    const result = await this.d.backend
      .post(id, images)
      .catch((error: unknown): PostResult => ({ ok: false, reason: String(error) }));
    const at = this.d.now().toISOString();
    await rm(join(row.dir, 'posting'), { force: true });
    if (result.ok) {
      await writeFile(join(row.dir, 'posted'), JSON.stringify({ at, images: images.length }));
      await rm(join(row.dir, 'uploaded'), { recursive: true, force: true });
      await rm(join(row.dir, 'ended'), { force: true });
      this.posted += 1;
      this.problem = null;
      this.d.log('info', 'post_done', {
        cycleId: header.cycleId,
        backendId: id,
        images: images.length,
      });
      return;
    }
    const reason = maskSecrets(result.reason);
    await mkdir(row.dir, { recursive: true });
    await writeFile(join(row.dir, 'failed'), JSON.stringify({ at, reason }));
    this.failed += 1;
    this.problem = `backend post failing: ${reason}`;
    this.d.log('error', 'post_failed', {
      cycleId: header.cycleId,
      backendId: id,
      reason,
      images: images.length,
    });
    this.tell(
      `The backend did not take the pictures of vehicle ${id} (${reason}).`,
      'The pictures are safe in the bucket, but the backend does not know about them. This is not tried again by itself.',
      '1) Check that the backend is running. 2) Call the engineer: the cycle folder in the camera spool keeps the file names.',
    );
  }

  private async markUncertain(row: Row): Promise<void> {
    const { header } = row;
    const id = header.backendIdRaw ?? header.backendId;
    await writeFile(join(row.dir, 'uncertain'), JSON.stringify({ at: this.d.now().toISOString() }));
    await rm(join(row.dir, 'posting'), { force: true });
    this.uncertain += 1;
    this.d.log('error', 'post_uncertain', { cycleId: header.cycleId, backendId: id });
    this.tell(
      `The post for vehicle ${id} may or may not have reached the backend (the camera service stopped in the middle of it).`,
      'It is not sent again, so the backend may be missing the pictures of this vehicle.',
      '1) Ask the engineer to look at this vehicle in the backend. 2) The cycle folder in the camera spool keeps the file names.',
    );
  }

  private tell(what: string, why: string, how: string): void {
    const notify = this.d.notify;
    if (notify === null) return;
    const now = this.d.now().getTime();
    if (this.lastAlert !== null && now - this.lastAlert < this.d.alertEveryMs) {
      this.suppressed += 1;
      return;
    }
    const more =
      this.suppressed > 0 ? ` ${String(this.suppressed)} more failed since the last message.` : '';
    this.suppressed = 0;
    this.lastAlert = now;
    const text = `CHECK: ${this.d.weighbridgeId} · BOTH · BACKEND | WHAT: ${what}${more} | WHY: ${why} | HOW: ${how}`;
    const sending = notify
      .send(text)
      .then((r) => {
        if (r !== 'ok') this.d.log('error', 'post_alert_failed', {});
      })
      .catch(() => {
        this.d.log('error', 'post_alert_failed', {});
      })
      .finally(() => {
        this.inflight.delete(sending);
      });
    this.inflight.add(sending);
  }
}
