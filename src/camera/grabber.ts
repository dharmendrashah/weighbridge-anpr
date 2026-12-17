import { open, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { maskSecrets } from './schema.js';

export interface RunResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  /** The `done` check said yes and the process was stopped on purpose. */
  readonly doneEarly: boolean;
  readonly stderr: string;
  /** The program could not be started (for example it is not installed). */
  readonly spawnError?: string;
}

/** Runs one program and always stops it at `timeoutMs`. Never throws. */
export interface Runner {
  run(
    cmd: string,
    args: readonly string[],
    o: { readonly timeoutMs: number; readonly done?: () => Promise<boolean> },
  ): Promise<RunResult>;
}

export type GrabResult =
  | { readonly ok: true; readonly bytes: number; readonly engine: 'gst' | 'ffmpeg' }
  | { readonly ok: false; readonly reason: string };

export interface GrabberOptions {
  readonly engine: 'auto' | 'gst' | 'ffmpeg';
  readonly skipFrames: number;
  readonly captureTimeoutMs: number;
  readonly minFrameBytes: number;
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

async function isPng(path: string): Promise<boolean> {
  try {
    const handle = await open(path, 'r');
    try {
      const head = Buffer.alloc(PNG_MAGIC.length);
      await handle.read(head, 0, head.length, 0);
      return head.equals(PNG_MAGIC);
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/**
 * Takes one full-size PNG from an RTSP stream. On a Jetson the hardware decoder (GStreamer) is tried
 * first; `ffmpeg` is the fallback (19 D22). Nothing is scaled: the picture is kept for data labelling.
 */
export class FrameGrabber {
  constructor(
    private readonly runner: Runner,
    private readonly o: GrabberOptions,
  ) {}

  async grab(url: string, outPath: string): Promise<GrabResult> {
    const engines: ('gst' | 'ffmpeg')[] =
      this.o.engine === 'auto' ? ['gst', 'ffmpeg'] : [this.o.engine, this.o.engine];
    const reasons: string[] = [];
    for (const engine of engines) {
      const tmp = `${outPath}.part`;
      try {
        const reason = engine === 'gst' ? await this.gst(url, tmp) : await this.ffmpeg(url, tmp);
        if (reason === null) {
          const bytes = await sizeOf(`${tmp}.png`);
          await rename(`${tmp}.png`, outPath);
          return { ok: true, bytes, engine };
        }
        reasons.push(`${engine}: ${reason}`);
      } finally {
        await this.clean(tmp);
      }
    }
    return { ok: false, reason: maskSecrets(reasons.join('; ')) };
  }

  /** Writes `<tmp>.png` and returns null, or returns why it could not. */
  private async gst(url: string, tmp: string): Promise<string | null> {
    const first = `${tmp}.0.png`;
    const args = [
      '-q',
      '-e',
      'rtspsrc',
      `location=${url}`,
      'latency=200',
      'protocols=tcp',
      '!',
      'decodebin',
      '!',
      'nvvidconv',
      '!',
      'video/x-raw,format=BGRx',
      '!',
      'videoconvert',
      '!',
      'videorate',
      '!',
      'video/x-raw,framerate=1/1',
      '!',
      'pngenc',
      '!',
      'multifilesink',
      `location=${tmp}.%d.png`,
    ];
    let last = -1;
    const done = async (): Promise<boolean> => {
      const size = await sizeOf(first);
      const stable = size >= this.o.minFrameBytes && size === last;
      last = size;
      return stable;
    };
    const r = await this.runner.run('gst-launch-1.0', args, {
      timeoutMs: this.o.captureTimeoutMs,
      done,
    });
    return this.check(r, first, `${tmp}.png`);
  }

  private async ffmpeg(url: string, tmp: string): Promise<string | null> {
    const file = `${tmp}.png`;
    const args = [
      '-v',
      'error',
      '-y',
      '-rtsp_transport',
      'tcp',
      '-i',
      url,
      '-vf',
      `select=gte(n\\,${this.o.skipFrames})`,
      '-vsync',
      '0',
      '-frames:v',
      '1',
      '-update',
      '1',
      file,
    ];
    const r = await this.runner.run('ffmpeg', args, { timeoutMs: this.o.captureTimeoutMs });
    return this.check(r, file, file);
  }

  private async check(r: RunResult, produced: string, final: string): Promise<string | null> {
    const size = await sizeOf(produced);
    if (size === 0) {
      if (r.spawnError !== undefined) return `cannot run: ${r.spawnError}`;
      if (r.timedOut) return 'timed out';
      return `no picture (exit ${String(r.code)}) ${r.stderr.trim().slice(-160)}`.trim();
    }
    if (size < this.o.minFrameBytes) return `picture too small (${size} bytes)`;
    if (!(await isPng(produced))) return 'not a PNG';
    if (produced !== final) await rename(produced, final);
    return null;
  }

  private async clean(tmp: string): Promise<void> {
    const prefix = basename(tmp);
    const names = await readdir(dirname(tmp)).catch(() => [] as string[]);
    await Promise.all(
      names
        .filter((n) => n.startsWith(prefix))
        .map((n) => rm(join(dirname(tmp), n), { force: true })),
    );
  }
}
