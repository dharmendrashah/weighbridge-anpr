import { spawn } from 'node:child_process';
import type { AudioClip, AudioPlayer } from '../../application/ports/audio-player.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';

const KILL_GRACE_MS = 1000;

export interface AplayOptions {
  readonly devices: Readonly<Record<Side, string>>;
  readonly clips: Readonly<Record<AudioClip, string>>;
  readonly playTimeoutMs: number;
  readonly command?: string;
}

/**
 * `aplay -q -D <device> <clip>`. ALSA without dmix is exclusive, so playback is
 * serialised per device and at most one request waits behind the current clip.
 */
export class AplayAudio implements AudioPlayer {
  private readonly running: Record<Side, Promise<'ok' | 'failed'> | null> = {
    LEFT: null,
    RIGHT: null,
  };
  private readonly queued: Record<Side, Promise<'ok' | 'failed'> | null> = {
    LEFT: null,
    RIGHT: null,
  };

  constructor(
    private readonly o: AplayOptions,
    private readonly logger: Logger,
  ) {}

  play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const current = this.running[side];
    if (current === null) return this.start(side, clip);
    const waiting = this.queued[side];
    if (waiting !== null) return waiting;
    const next = current.then(() => {
      this.queued[side] = null;
      return this.start(side, clip);
    });
    this.queued[side] = next;
    return next;
  }

  private start(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const run = this.spawnOnce(side, clip).finally(() => {
      if (this.running[side] === run) this.running[side] = null;
    });
    this.running[side] = run;
    return run;
  }

  private spawnOnce(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    const { command = 'aplay', devices, clips, playTimeoutMs } = this.o;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (result: 'ok' | 'failed', fields: Record<string, unknown> = {}): void => {
        if (settled) return;
        settled = true;
        clearTimeout(term);
        clearTimeout(kill);
        if (result === 'failed') this.logger.warn('aplay_failed', { side, ...fields });
        resolve(result);
      };
      const child = spawn(command, ['-q', '-D', devices[side], clips[clip]], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < 500) stderr += chunk.toString();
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
