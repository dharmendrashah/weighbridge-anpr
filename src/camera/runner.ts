import { spawn } from 'node:child_process';
import type { RunResult, Runner } from './grabber.js';

const MAX_STDERR = 4096;

/** Runs a program with a hard stop. A hung camera cannot leave a process behind. */
export class SpawnRunner implements Runner {
  constructor(private readonly pollMs = 100) {}

  run(
    cmd: string,
    args: readonly string[],
    o: { readonly timeoutMs: number; readonly done?: () => Promise<boolean> },
  ): Promise<RunResult> {
    return new Promise((resolve) => {
      let stderr = '';
      let timedOut = false;
      let doneEarly = false;
      let finished = false;
      const child = spawn(cmd, [...args], { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR);
      });
      const stop = (): void => {
        clearTimeout(timer);
        clearInterval(poll);
      };
      const finish = (result: Omit<RunResult, 'timedOut' | 'doneEarly' | 'stderr'>): void => {
        if (finished) return;
        finished = true;
        stop();
        resolve({ ...result, timedOut, doneEarly, stderr });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, o.timeoutMs);
      let checking = false;
      const poll = setInterval(() => {
        if (o.done === undefined || checking || finished) return;
        checking = true;
        o.done()
          .then((yes) => {
            if (yes && !finished && !timedOut) {
              doneEarly = true;
              child.kill('SIGKILL');
            }
          })
          .catch(() => undefined)
          .finally(() => {
            checking = false;
          });
      }, this.pollMs);
      child.on('error', (error: NodeJS.ErrnoException) => {
        finish({ code: null, spawnError: error.code ?? error.message });
      });
      child.on('close', (code) => {
        finish({ code });
      });
    });
  }
}
