import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PhaseEvent, TailBatch } from './event-tail.js';
import type { GrabResult } from './grabber.js';
import type { Log } from './log.js';
import { cameraHost, maskSecrets } from './schema.js';
import { shotsFor, type CameraName, type Phase, type Side } from './shots.js';

export type { Log };

export interface CameraServiceDeps {
  readonly tail: { poll(): Promise<TailBatch> };
  readonly grabber: { grab(url: string, outPath: string): Promise<GrabResult> };
  readonly now: () => Date;
  readonly spoolDir: string;
  /** Ends each picture name, so a picture says which weighbridge took it. */
  readonly weighbridgeId: string;
  readonly cameras: Readonly<Partial<Record<CameraName, { readonly url: string }>>>;
  readonly spoolMaxMb: number;
  readonly spoolMaxHours: number;
  /** How many cameras are read at the same time. */
  readonly concurrency: number;
  readonly log: Log;
  /** True while the watch says a camera is not answering: no picture is tried from it. */
  readonly isDown?: (camera: CameraName) => boolean;
  /** Told about every real attempt, so the watch can see a camera that answers but gives no picture. */
  readonly onShot?: (camera: CameraName, ok: boolean) => void;
  readonly problems?: () => readonly unknown[];
  readonly uploadStatus?: () => unknown;
  readonly postStatus?: () => unknown;
}

interface Header {
  cycleId: string;
  backendId: string;
  /** The id as ANPR sent it; `backendId` is the cleaned form used in file and folder names. */
  backendIdRaw?: string;
  side: Side;
  lateOf: string | null;
  firstTs: string;
  nextSeq: number;
  phases: Phase[];
}

interface CameraStats {
  ok: number;
  missed: number;
  lastError: string | null;
  lastOkAt: string | null;
}

const HEADER = 'cycle.json';
const ENDED = 'ended';
const TOO_LATE_MS = 15_000;
const CYCLE_MAX_MS = 30 * 60_000;
const MAINTENANCE_MS = 60_000;
const CLOCK_FLOOR = new Date('2024-01-01T00:00:00Z').getTime();

const clean = (text: string): string => text.replace(/[^A-Za-z0-9_-]/g, '_');

async function writeAtomic(path: string, text: string): Promise<void> {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

async function readHeader(dir: string): Promise<Header | null> {
  try {
    return JSON.parse(await readFile(join(dir, HEADER), 'utf8')) as Header;
  } catch {
    return null;
  }
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    total += await stat(join(dir, name)).then(
      (s) => s.size,
      () => 0,
    );
  }
  return total;
}

/**
 * Turns `cycle_phase` events into pictures on disk (19). Files are the state: a folder per cycle with a
 * header, one PNG per shot and an `ended` marker. A restart just reads the folders again.
 */
export class CameraService {
  private readonly inflight = new Set<Promise<void>>();
  private waiting: (() => void)[] = [];
  private running = 0;
  private readonly stats = new Map<CameraName, CameraStats>();
  private taken = 0;
  private missed = 0;
  private skippedNoId = 0;
  private trimmed = 0;
  private problem: string | null = null;
  private spoolBytes = 0;
  private cycles = 0;
  private lastShotAt: string | null = null;
  private lastMaintenance = 0;
  private readonly warnedNoId = new Set<string>();

  constructor(private readonly d: CameraServiceDeps) {}

  /** Removes half-written files. Run once before the first tick. */
  async start(): Promise<void> {
    for (const folder of await readdir(this.d.spoolDir).catch(() => [] as string[])) {
      const dir = join(this.d.spoolDir, folder);
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        if (name.includes('.part') || name.endsWith('.tmp'))
          await rm(join(dir, name), { force: true });
      }
    }
  }

  async tick(): Promise<void> {
    const batch = await this.d.tail.poll();
    for (const event of batch.events) {
      try {
        await this.handle(event);
      } catch (error) {
        this.d.log('error', 'camera_error', {
          cycleId: event.cycleId,
          error: maskSecrets(String(error)),
        });
      }
    }
    await batch.commit();
    if (this.d.now().getTime() - this.lastMaintenance >= MAINTENANCE_MS) {
      this.lastMaintenance = this.d.now().getTime();
      await this.maintain().catch((error: unknown) => {
        this.d.log('error', 'camera_error', { error: maskSecrets(String(error)) });
      });
    }
  }

  /** Waits for the pictures being taken and writes the status. */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await Promise.all([...this.inflight]);
    await this.writeStatus();
  }

  private async handle(e: PhaseEvent): Promise<void> {
    if (this.d.now().getTime() < CLOCK_FLOOR) {
      this.problem = 'clock is wrong (before 2024): no pictures taken';
      this.d.log('warn', 'camera_skipped', { reason: 'clock', cycleId: e.cycleId });
      return;
    }
    this.problem = null;
    const folder = join(this.d.spoolDir, clean(e.cycleId));
    let header = await readHeader(folder);
    const backendId = e.backendId === null ? '' : clean(e.backendId);
    if (header === null && backendId === '') {
      this.skippedNoId += 1;
      if (!this.warnedNoId.has(e.cycleId)) {
        this.warnedNoId.add(e.cycleId);
        this.d.log('warn', 'camera_skipped', {
          reason: 'no_backend_id',
          cycleId: e.cycleId,
          phase: e.phase,
        });
      }
      return;
    }
    header ??= {
      cycleId: e.cycleId,
      backendId,
      ...(e.backendId === null ? {} : { backendIdRaw: e.backendId }),
      side: e.side,
      lateOf: e.lateOf,
      firstTs: e.ts.toISOString(),
      nextSeq: 1,
      phases: [],
    };
    if (header.phases.includes(e.phase)) return;

    const age = this.d.now().getTime() - e.ts.getTime();
    const wanted = shotsFor(e.phase, header.side).filter(
      (s) => this.d.cameras[s.camera] !== undefined,
    );
    const late = age > TOO_LATE_MS;
    const jobs = late ? [] : wanted.map((shot) => ({ shot, seq: header.nextSeq++ }));
    if (late) {
      this.d.log('warn', 'camera_skipped', {
        reason: 'too_late',
        cycleId: e.cycleId,
        phase: e.phase,
        ageMs: age,
      });
    }
    header.phases.push(e.phase);
    await mkdir(folder, { recursive: true });
    await writeAtomic(join(folder, HEADER), JSON.stringify(header));
    if (e.phase === 'exited') await writeFile(join(folder, ENDED), '');

    const unix = Math.floor(e.ts.getTime() / 1000);
    for (const { shot, seq } of jobs) {
      const camera = this.d.cameras[shot.camera];
      if (camera === undefined) continue;
      const ip = cameraHost(camera.url);
      const out = join(
        folder,
        `${seq}-${shot.event}-${ip}-${unix}-${clean(this.d.weighbridgeId)}.png`,
      );
      this.launch(async () => {
        if (this.d.isDown?.(shot.camera) === true) {
          this.record(shot.camera, ip, header.cycleId, shot.event, {
            ok: false,
            reason: 'camera_down',
          });
          return;
        }
        const r = await this.d.grabber.grab(camera.url, out);
        this.record(shot.camera, ip, header.cycleId, shot.event, r);
        this.d.onShot?.(shot.camera, r.ok);
      });
    }
  }

  private launch(job: () => Promise<void>): void {
    const run = async (): Promise<void> => {
      if (this.running >= this.d.concurrency) {
        await new Promise<void>((resolve) => this.waiting.push(resolve));
      }
      this.running += 1;
      try {
        await job();
      } catch (error) {
        this.d.log('error', 'camera_error', { error: maskSecrets(String(error)) });
      } finally {
        this.running -= 1;
        this.waiting.shift()?.();
      }
    };
    const p = run().finally(() => this.inflight.delete(p));
    this.inflight.add(p);
  }

  private record(
    camera: CameraName,
    ip: string,
    cycleId: string,
    event: string,
    r: GrabResult,
  ): void {
    const s = this.stats.get(camera) ?? { ok: 0, missed: 0, lastError: null, lastOkAt: null };
    this.stats.set(camera, s);
    const at = this.d.now().toISOString();
    if (r.ok) {
      s.ok += 1;
      s.lastOkAt = at;
      this.taken += 1;
      this.lastShotAt = at;
      this.d.log('info', 'shot_taken', {
        camera,
        ip,
        cycleId,
        shot: event,
        engine: r.engine,
        bytes: r.bytes,
      });
    } else {
      s.missed += 1;
      s.lastError = maskSecrets(r.reason);
      this.missed += 1;
      this.d.log('warn', 'shot_missed', { camera, ip, cycleId, shot: event, reason: s.lastError });
    }
  }

  private async maintain(): Promise<void> {
    const rows: { dir: string; header: Header | null; bytes: number }[] = [];
    for (const name of await readdir(this.d.spoolDir).catch(() => [] as string[])) {
      const dir = join(this.d.spoolDir, name);
      const header = await readHeader(dir);
      if (header === null) continue;
      rows.push({ dir, header, bytes: await folderBytes(dir) });
    }
    const now = this.d.now().getTime();
    const age = (r: { header: Header | null }): number =>
      now - new Date(r.header?.firstTs ?? 0).getTime();
    const keep: typeof rows = [];
    for (const row of rows) {
      if (age(row) > this.d.spoolMaxHours * 3_600_000) await this.trim(row.dir, 'too_old');
      else keep.push(row);
    }
    keep.sort((a, b) => age(b) - age(a));
    let total = keep.reduce((n, r) => n + r.bytes, 0);
    while (total > this.d.spoolMaxMb * 1024 * 1024 && keep.length > 0) {
      const oldest = keep.shift();
      if (oldest === undefined) break;
      await this.trim(oldest.dir, 'over_size_cap');
      total -= oldest.bytes;
    }
    for (const row of keep) {
      if (age(row) > CYCLE_MAX_MS) {
        await writeFile(join(row.dir, ENDED), '', { flag: 'wx' }).catch(() => undefined);
      }
    }
    this.cycles = keep.length;
    this.spoolBytes = total;
  }

  private async trim(dir: string, reason: string): Promise<void> {
    await rm(dir, { recursive: true, force: true });
    this.trimmed += 1;
    this.d.log('warn', 'spool_trimmed', { dir: dir.split('/').pop(), reason });
  }

  private async writeStatus(): Promise<void> {
    const status = {
      updatedAt: this.d.now().toISOString(),
      problem: this.problem,
      shots: { taken: this.taken, missed: this.missed },
      skippedNoBackendId: this.skippedNoId,
      trimmed: this.trimmed,
      cycles: this.cycles,
      spoolBytes: this.spoolBytes,
      lastShotAt: this.lastShotAt,
      problems: this.d.problems?.() ?? [],
      upload: this.d.uploadStatus?.() ?? null,
      post: this.d.postStatus?.() ?? null,
      cameras: Object.fromEntries(this.stats),
    };
    try {
      await mkdir(this.d.spoolDir, { recursive: true });
      await writeAtomic(join(this.d.spoolDir, 'status.json'), JSON.stringify(status, null, 2));
    } catch (error) {
      this.d.log('error', 'camera_error', { error: maskSecrets(String(error)) });
    }
  }
}
