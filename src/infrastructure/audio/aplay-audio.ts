import { spawn } from 'node:child_process';
import type { AudioClip, AudioPlayer } from '../../application/ports/audio-player.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';

const KILL_GRACE_MS = 1000;
const STDERR_CAP = 500;

export interface AplayOptions {
  readonly clips: Readonly<Record<AudioClip, string>>;
  readonly playTimeoutMs: number;
  readonly command?: string;
}

/**
 * `aplay -q <clip>` on ALSA's default output (no `-D`). There is one output, so
 * `side` is ignored and plays are serialised, with at most one waiting. aplay
 * plays the samples unscaled; the card's hardware volume is set on the host.
 */
export class AplayAudio implements AudioPlayer {
  private running: Promise<'ok' | 'failed'> | null = null;
  private queued: Promise<'ok' | 'failed'> | null = null;

  constructor(
    private readonly o: AplayOptions,
    private readonly logger: Logger,
  ) {}

  play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const current = this.running;
    if (current === null) return this.start(side, clip);
    if (this.queued !== null) return this.queued;
    const next = current.then(() => {
      this.queued = null;
      return this.start(side, clip);
    });
    this.queued = next;
    return next;
  }

  private start(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const run = this.spawnOnce(side, clip).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private spawnOnce(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const { command = 'aplay', clips, playTimeoutMs } = this.o;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: 'ok' | 'failed', fields: Record<string, unknown> = {}): void => {
        if (settled) return;
        settled = true;
        clearTimeout(term);
        clearTimeout(kill);
        if (result === 'failed') this.logger.warn('audio_failed', { side, ...fields });
        resolve(result);
      };
      const child = spawn(command, ['-q', clips[clip]], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < STDERR_CAP) stderr += chunk.toString();
      });
      let kill: NodeJS.Timeout | undefined;
      const term = setTimeout(() => {
        child.kill('SIGTERM');
        kill = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      }, playTimeoutMs);
      child.on('error', (error) => {
        finish('failed', { error: String(error) });
      });
      child.on('close', (code, signal) => {
        if (code === 0) finish('ok');
        else finish('failed', { code, signal, stderr: stderr.trim() });
      });
    });
  }
}

export class DisabledAudio implements AudioPlayer {
  play(): Promise<'ok'> {
    return Promise.resolve('ok');
  }
}
