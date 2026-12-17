import type { Log } from './log.js';
import { cameraHost } from './schema.js';
import { CAMERA_NAMES, type CameraName } from './shots.js';

export interface Probe {
  /** Does the camera answer? Never throws. */
  up(url: string): Promise<boolean>;
}

export interface Notify {
  send(text: string): Promise<'ok' | 'failed'>;
}

export type TroubleKind = 'silent' | 'no_picture';

export interface CameraProblem {
  readonly camera: CameraName;
  readonly ip: string;
  readonly kind: TroubleKind;
  readonly since: string;
}

export interface WatchDeps {
  readonly cameras: Readonly<Partial<Record<CameraName, { readonly url: string }>>>;
  readonly probe: Probe;
  /** `null`: nothing is sent, the problems are still logged and shown in status.json. */
  readonly notify: Notify | null;
  readonly now: () => Date;
  readonly log: Log;
  readonly weighbridgeId: string;
  readonly downAfterMs: number;
  readonly clearAfterMs: number;
  readonly reminderMs: number;
  readonly maxPerHour: number;
  /** Pictures missed in a row before "answers but gives no picture" is raised. */
  readonly missesToRaise: number;
}

interface State {
  failingSince: number | null;
  okSince: number | null;
  misses: number;
  raised: { kind: TroubleKind; since: number; lastRemind: number } | null;
}

const WORDS: Record<
  CameraName,
  { readonly what: string; readonly side: 'LEFT' | 'RIGHT' | 'BOTH' }
> = {
  'lf-l': { what: 'left-end camera looking left', side: 'LEFT' },
  'lf-r': { what: 'left-end camera looking right', side: 'LEFT' },
  'rt-l': { what: 'right-end camera looking left', side: 'RIGHT' },
  'rt-r': { what: 'right-end camera looking right', side: 'RIGHT' },
  top1: { what: 'top camera 1', side: 'BOTH' },
  top2: { what: 'top camera 2', side: 'BOTH' },
};

const HOUR_MS = 3_600_000;

function minutes(ms: number): string {
  const min = Math.floor(ms / 60_000);
  return min < 120 ? `${String(min)} min` : `${String(Math.floor(min / 60))} h`;
}

/**
 * Watches the cameras like the controller's watchman watches the LED signs and speakers (16): a camera
 * that does not answer for a minute is one WhatsApp message, with a reminder, and one when it is fixed.
 * It only watches and tells. While a camera is down no picture is tried from it, the others carry on.
 */
export class CameraWatch {
  private readonly state = new Map<CameraName, State>();
  private sentAt: number[] = [];
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly d: WatchDeps) {}

  isDown(camera: CameraName): boolean {
    return this.state.get(camera)?.raised?.kind === 'silent';
  }

  recordShot(camera: CameraName, ok: boolean): void {
    const s = this.of(camera);
    s.misses = ok ? 0 : s.misses + 1;
  }

  problems(): CameraProblem[] {
    const found: CameraProblem[] = [];
    for (const camera of CAMERA_NAMES) {
      const raised = this.state.get(camera)?.raised;
      const config = this.d.cameras[camera];
      if (raised == null || config === undefined) continue;
      found.push({
        camera,
        ip: cameraHost(config.url),
        kind: raised.kind,
        since: new Date(raised.since).toISOString(),
      });
    }
    return found;
  }

  flush(): Promise<unknown> {
    return this.chain;
  }

  async check(): Promise<void> {
    const entries = CAMERA_NAMES.flatMap((camera) => {
      const config = this.d.cameras[camera];
      return config === undefined ? [] : [{ camera, url: config.url }];
    });
    const answers = await Promise.all(
      entries.map(async ({ camera, url }) => ({
        camera,
        up: await this.d.probe.up(url).catch(() => false),
      })),
    );
    const now = this.d.now().getTime();
    const raised: CameraName[] = [];
    const fixed: CameraName[] = [];
    const again: CameraName[] = [];
    for (const { camera, up } of answers) {
      const s = this.of(camera);
      if (up) {
        s.failingSince = null;
        s.okSince ??= now;
      } else {
        s.okSince = null;
        s.failingSince ??= now;
      }
      const silent = s.failingSince !== null && now - s.failingSince >= this.d.downAfterMs;
      const trouble: TroubleKind | null = silent
        ? 'silent'
        : s.misses >= this.d.missesToRaise
          ? 'no_picture'
          : null;
      if (s.raised === null) {
        if (trouble === null) continue;
        s.raised = { kind: trouble, since: now, lastRemind: now };
        if (trouble === 'silent') s.misses = 0;
        raised.push(camera);
        this.d.log('warn', 'camera_down', { camera, ip: this.ip(camera), kind: trouble });
      } else if (trouble !== null) {
        s.raised.kind = trouble;
        if (now - s.raised.lastRemind >= this.d.reminderMs) {
          s.raised.lastRemind = now;
          again.push(camera);
        }
      } else if (s.okSince !== null && now - s.okSince >= this.d.clearAfterMs) {
        s.raised = null;
        s.misses = 0;
        fixed.push(camera);
        this.d.log('info', 'camera_ok', { camera, ip: this.ip(camera) });
      }
    }
    for (const kind of ['silent', 'no_picture'] as const) {
      const of = (list: CameraName[]): CameraName[] =>
        list.filter((c) => this.state.get(c)?.raised?.kind === kind);
      const nowRaised = of(raised);
      if (nowRaised.length > 0) this.push(this.trouble(nowRaised, kind), now);
      for (const c of of(again)) {
        const since = this.state.get(c)?.raised?.since ?? now;
        this.push(`STILL OPEN ${minutes(now - since)}. ${this.trouble([c], kind)}`, now);
      }
    }
    if (fixed.length > 0) this.push(`FIXED: ${this.header(fixed)} | ${this.answering(fixed)}`, now);
  }

  private of(camera: CameraName): State {
    let s = this.state.get(camera);
    if (s === undefined) {
      s = { failingSince: null, okSince: null, misses: 0, raised: null };
      this.state.set(camera, s);
    }
    return s;
  }

  private ip(camera: CameraName): string {
    const config = this.d.cameras[camera];
    return config === undefined ? '' : cameraHost(config.url);
  }

  private list(cameras: readonly CameraName[]): string {
    return cameras.map((c) => `${WORDS[c].what} (${this.ip(c)})`).join(', ');
  }

  private header(cameras: readonly CameraName[]): string {
    const sides = new Set(cameras.map((c) => WORDS[c].side));
    const side = sides.size === 1 ? ([...sides][0] ?? 'BOTH') : 'BOTH';
    const part = cameras.length === 1 ? 'CAMERA' : 'CAMERAS';
    return `${this.d.weighbridgeId} · ${side} · ${part}`;
  }

  private answering(cameras: readonly CameraName[]): string {
    return cameras.length === 1
      ? `The ${this.list(cameras)} is answering again.`
      : `${String(cameras.length)} cameras are answering again: ${this.list(cameras)}.`;
  }

  private trouble(cameras: readonly CameraName[], kind: TroubleKind): string {
    const many = cameras.length > 1;
    const subject = many ? `${String(cameras.length)} cameras` : `The ${this.list(cameras)}`;
    const what = many ? `${subject} are` : `${subject} is`;
    if (kind === 'silent') {
      return (
        `CHECK: ${this.header(cameras)} | ` +
        `WHAT: ${many ? `${what} not answering: ${this.list(cameras)}.` : `${what} not answering.`} | ` +
        'WHY: No pictures can be taken from it, so trucks get fewer pictures. The other cameras keep working. | ' +
        'HOW: 1) Check its power and its network cable. 2) Check the network switch it is plugged into. 3) If it is on, call the engineer.'
      );
    }
    return (
      `CHECK: ${this.header(cameras)} | ` +
      `WHAT: ${many ? `${subject} answer but gave no picture ${String(this.d.missesToRaise)} times in a row: ${this.list(cameras)}.` : `${subject} answers but gave no picture ${String(this.d.missesToRaise)} times in a row.`} | ` +
      'WHY: Trucks are getting fewer pictures. The other cameras keep working. | ' +
      'HOW: 1) Switch the camera off and on. 2) Look at its picture in the camera app. 3) If it is still blank, call the engineer.'
    );
  }

  private push(text: string, now: number): void {
    const notify = this.d.notify;
    if (notify === null) return;
    this.sentAt = this.sentAt.filter((t) => now - t < HOUR_MS);
    if (this.sentAt.length >= this.d.maxPerHour) {
      this.d.log('warn', 'camera_alert_dropped', { reason: 'hourly limit' });
      return;
    }
    this.sentAt.push(now);
    this.chain = this.chain
      .then(() => notify.send(text))
      .then((result) => {
        if (result === 'failed') this.d.log('warn', 'camera_alert_failed', {});
      })
      .catch(() => undefined);
  }
}
