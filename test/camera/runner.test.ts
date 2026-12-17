import { describe, expect, it } from 'vitest';
import { SpawnRunner } from '../../src/camera/runner.js';

const node = process.execPath;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('SpawnRunner', () => {
  it('returns the exit code and what the program wrote to stderr', async () => {
    const r = await new SpawnRunner().run(node, ['-e', 'console.error("oops"); process.exit(3)'], {
      timeoutMs: 5000,
    });
    expect(r).toMatchObject({ code: 3, timedOut: false, doneEarly: false });
    expect(r.stderr).toContain('oops');
  });

  it('stops a program that hangs, at the time limit (CM-N4)', async () => {
    const started = Date.now();
    const r = await new SpawnRunner().run(
      node,
      ['-e', 'console.error(process.pid); setInterval(()=>{},1000)'],
      {
        timeoutMs: 400,
      },
    );
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
    const pid = Number(r.stderr.trim());
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(false);
  });

  it('says so when the program is not installed', async () => {
    const r = await new SpawnRunner().run('definitely-not-a-program', [], { timeoutMs: 1000 });
    expect(r.spawnError).toContain('ENOENT');
    expect(r.code).toBeNull();
  });

  it('stops the program as soon as the done check says yes', async () => {
    let n = 0;
    const started = Date.now();
    const r = await new SpawnRunner(20).run(node, ['-e', 'setInterval(()=>{},1000)'], {
      timeoutMs: 5000,
      done: () => Promise.resolve(++n >= 3),
    });
    expect(r.doneEarly).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('keeps only the end of a very chatty stderr', async () => {
    const r = await new SpawnRunner().run(node, ['-e', 'console.error("x".repeat(500000))'], {
      timeoutMs: 5000,
    });
    expect(r.stderr.length).toBeLessThanOrEqual(4096);
  });
});
