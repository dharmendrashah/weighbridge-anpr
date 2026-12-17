import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FrameGrabber, type RunResult, type Runner } from '../../src/camera/grabber.js';

const URL1 = 'rtsp://admin:s3cret@172.19.22.2:554/live/ch0';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (bytes: number): Buffer => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length, 7)]);

interface Call {
  cmd: string;
  args: string[];
  timeoutMs: number;
  hasDone: boolean;
}

/** Plays the part of gst-launch-1.0 / ffmpeg: writes the file the command names, as the real tool would. */
class FakeRunner implements Runner {
  readonly calls: Call[] = [];
  constructor(
    private readonly script: (call: Call, args: string[]) => Promise<RunResult> | RunResult,
  ) {}
  async run(
    cmd: string,
    args: string[],
    o: { timeoutMs: number; done?: () => Promise<boolean> },
  ): Promise<RunResult> {
    const call = { cmd, args, timeoutMs: o.timeoutMs, hasDone: o.done !== undefined };
    this.calls.push(call);
    return this.script(call, args);
  }
}
const ok = (extra: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  timedOut: false,
  doneEarly: false,
  stderr: '',
  ...extra,
});
const gstOut = (args: string[]): string =>
  args[args.findIndex((a) => a.startsWith('location=') && a.includes('.%d.png'))]!.slice(9).replace(
    '%d',
    '0',
  );
const ffOut = (args: string[]): string => args[args.length - 1]!;

let dir: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grab-'));
  out = join(dir, '1-detected-172.19.22.2-1781700000.png');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const make = (runner: Runner, engine: 'auto' | 'gst' | 'ffmpeg' = 'auto'): FrameGrabber =>
  new FrameGrabber(runner, {
    engine,
    skipFrames: 8,
    captureTimeoutMs: 10_000,
    minFrameBytes: 1000,
  });

describe('FrameGrabber', () => {
  it('uses the hardware decoder first and keeps a full PNG', async () => {
    const r = new FakeRunner((c, a) => {
      expect(c.cmd).toBe('gst-launch-1.0');
      writeFileSync(gstOut(a), png(5000));
      return ok({ doneEarly: true, code: null });
    });
    const res = await make(r).grab(URL1, out);
    expect(res).toEqual({ ok: true, bytes: 5000, engine: 'gst' });
    expect(readFileSync(out)).toHaveLength(5000);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.args).toContain('decodebin');
    expect(r.calls[0]?.args).toContain('protocols=tcp');
    expect(r.calls[0]?.hasDone).toBe(true);
    expect(r.calls[0]?.timeoutMs).toBe(10_000);
  });

  it('falls back to ffmpeg for that shot when the hardware path gives nothing', async () => {
    const r = new FakeRunner((c, a) => {
      if (c.cmd === 'gst-launch-1.0') return ok({ code: 1, stderr: 'no element "nvv4l2decoder"' });
      writeFileSync(ffOut(a), png(6000));
      return ok();
    });
    const res = await make(r).grab(URL1, out);
    expect(res).toEqual({ ok: true, bytes: 6000, engine: 'ffmpeg' });
    expect(r.calls.map((c) => c.cmd)).toEqual(['gst-launch-1.0', 'ffmpeg']);
    const ff = r.calls[1]!.args.join(' ');
    expect(ff).toContain('rtsp_transport tcp');
    expect(ff).toContain('gte(n\\,8)');
  });

  it('falls back when gst is not installed at all', async () => {
    const r = new FakeRunner((c, a) => {
      if (c.cmd === 'gst-launch-1.0') return ok({ code: null, spawnError: 'ENOENT' });
      writeFileSync(ffOut(a), png(6000));
      return ok();
    });
    expect((await make(r).grab(URL1, out)).ok).toBe(true);
  });

  it('refuses a frame under the minimum size (CM-N3) and tries the other engine', async () => {
    const r = new FakeRunner((c, a) => {
      writeFileSync(
        c.cmd === 'ffmpeg' ? ffOut(a) : gstOut(a),
        png(c.cmd === 'ffmpeg' ? 5000 : 300),
      );
      return ok();
    });
    const res = await make(r).grab(URL1, out);
    expect(res).toMatchObject({ ok: true, engine: 'ffmpeg' });
  });

  it('refuses a file that is not a PNG', async () => {
    const r = new FakeRunner((c, a) => {
      writeFileSync(c.cmd === 'ffmpeg' ? ffOut(a) : gstOut(a), Buffer.alloc(5000, 1));
      return ok();
    });
    const res = await make(r).grab(URL1, out);
    expect(res).toMatchObject({ ok: false });
    expect(existsSync(out)).toBe(false);
  });

  it('is a miss when every attempt fails, leaves no temp files, and never shows the password', async () => {
    const r = new FakeRunner((c) =>
      ok({ code: 1, stderr: `Connection to ${URL1} refused`, timedOut: c.cmd === 'ffmpeg' }),
    );
    const res = await make(r).grab(URL1, out);
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toContain('s3cret');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('with engine ffmpeg only runs ffmpeg, twice if the first gives nothing', async () => {
    let n = 0;
    const r = new FakeRunner((_c, a) => {
      n += 1;
      if (n === 2) writeFileSync(ffOut(a), png(5000));
      return ok();
    });
    expect((await make(r, 'ffmpeg').grab(URL1, out)).ok).toBe(true);
    expect(r.calls.map((c) => c.cmd)).toEqual(['ffmpeg', 'ffmpeg']);
  });

  it('with engine gst never runs ffmpeg', async () => {
    const r = new FakeRunner(() => ok({ code: 1 }));
    expect((await make(r, 'gst').grab(URL1, out)).ok).toBe(false);
    expect(r.calls.every((c) => c.cmd === 'gst-launch-1.0')).toBe(true);
  });

  it('does not keep a frame the hardware path wrote while it was being killed', async () => {
    const r = new FakeRunner((c, a) => {
      if (c.cmd === 'gst-launch-1.0') {
        writeFileSync(gstOut(a), png(300));
        writeFileSync(gstOut(a).replace('.0.png', '.1.png'), png(5000));
      } else writeFileSync(ffOut(a), png(5000));
      return ok({ timedOut: c.cmd === 'gst-launch-1.0' });
    });
    expect(await make(r).grab(URL1, out)).toMatchObject({ ok: true, engine: 'ffmpeg' });
    expect(readdirSync(dir)).toEqual(['1-detected-172.19.22.2-1781700000.png']);
  });
});
