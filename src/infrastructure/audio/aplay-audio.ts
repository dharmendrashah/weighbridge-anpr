import { spawn } from 'node:child_process';
import type { AudioClip, AudioPlayer } from '../../application/ports/audio-player.js';
import type { Logger } from '../../application/ports/logger.js';
import type { Side } from '../../domain/side.js';

const KILL_GRACE_MS = 1000;
const STDERR_CAP = 500;

/** OPERATOR > KIOSK > EXIT > GO (15 R3). The legacy test clip ranks with GO. */
const PRIORITY: Readonly<Record<AudioClip, number>> = {
  MOVE_FORWARD: 1,
  GO_LEFT: 1,
  GO_RIGHT: 1,
  EXIT_LEFT: 2,
  EXIT_RIGHT: 2,
  KIOSK: 3,
  OPERATOR: 4,
};

type Result = 'ok' | 'failed';

export interface AplayOptions {
  /** A clip with no file is silent. */
  readonly clips: Readonly<Partial<Record<AudioClip, string>>>;
  readonly playTimeoutMs: number;
  /** `aplay -D <device>`. Unset: ALSA's default output. */
  readonly device?: string;
  readonly command?: string;
}

interface Running {
  readonly priority: number;
  readonly stop: () => void;
}

interface Waiting {
  readonly side: Side;
  readonly file: string;
  readonly priority: number;
  readonly resolve: (result: Result) => void;
}

/**
 * `aplay -q [-D <device>] <clip>`; with no `audio.device` it is ALSA's default output. There is one output, so `side` is only
 * logged. One clip plays at a time. A clip arriving while a higher-priority one plays is dropped,
 * never queued late; a higher one stops what plays and takes its place; equal ones wait, at most
 * one, the newest. aplay plays the samples unscaled; the card's hardware volume is set on the host.
 */
export class AplayAudio implements AudioPlayer {
  private running: Running | null = null;
  private waiting: Waiting | null = null;

  constructor(
    private readonly o: AplayOptions,
    private readonly logger: Logger,
  ) {}

  play(side: Side, clip: AudioClip): Promise<Result> {
    const file = this.o.clips[clip];
    if (file === undefined) return Promise.resolve('ok');
    const priority = PRIORITY[clip];
    const running = this.running;
    if (running === null) return this.start(side, file, priority);
    if (priority < running.priority) {
      this.logger.debug('audio_dropped', { side, clip });
      return Promise.resolve('ok');
    }
    if (priority > running.priority) running.stop();
    const waiting = this.waiting;
    if (waiting !== null) {
      if (waiting.priority > priority) return Promise.resolve('ok');
      waiting.resolve('ok');
    }
    return new Promise((resolve) => {
      this.waiting = { side, file, priority, resolve };
    });
  }

  stop(): void {
    this.waiting?.resolve('ok');
    this.waiting = null;
    this.running?.stop();
  }

  private async start(side: Side, file: string, priority: number): Promise<Result> {
    const playing = this.spawnOnce(side, file);
    const running: Running = { priority, stop: playing.stop };
    this.running = running;
    try {
      return await playing.done;
    } finally {
      if (this.running === running) this.running = null;
      const next = this.waiting;
      if (next !== null) {
        this.waiting = null;
        void this.start(next.side, next.file, next.priority).then(next.resolve);
      }
    }
  }

  private spawnOnce(side: Side, file: string): { done: Promise<Result>; stop: () => void } {
    const { command = 'aplay', playTimeoutMs, device } = this.o;
    let stop = (): void => undefined;
    const done = new Promise<Result>((resolve) => {
      let settled = false;
      let stopped = false;
      let kill: NodeJS.Timeout | undefined;
      const finish = (result: Result, fields: Record<string, unknown> = {}): void => {
        if (settled) return;
        settled = true;
        clearTimeout(term);
        clearTimeout(kill);
        if (result === 'failed') this.logger.warn('audio_failed', { side, ...fields });
        resolve(result);
      };
      const args = device === undefined ? ['-q', file] : ['-q', '-D', device, file];
      const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < STDERR_CAP) stderr += chunk.toString();
      });
      const terminate = (): void => {
        child.kill('SIGTERM');
        kill ??= setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      };
      const term = setTimeout(terminate, playTimeoutMs);
      stop = () => {
        stopped = true;
        terminate();
      };
      child.on('error', (error) => {
        finish('failed', { error: String(error) });
      });
      child.on('close', (code, signal) => {
        if (code === 0 || stopped) finish('ok');
        else finish('failed', { code, signal, stderr: stderr.trim() });
      });
    });
    return {
      done,
      stop: () => {
        stop();
      },
    };
  }
}

export class DisabledAudio implements AudioPlayer {
  play(): Promise<'ok'> {
    return Promise.resolve('ok');
  }
  stop(): void {
    return;
  }
}
