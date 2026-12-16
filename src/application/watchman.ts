import type { Side } from '../domain/side.js';
import type { Metrics } from './metrics.js';
import type { QuarantineSensors } from './quarantine-sensors.js';
import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';
import type { Notifier } from './ports/notifier.js';
import {
  headerOf,
  LEVEL_OF,
  oneLine,
  wordsFor,
  type ProblemKind,
  type ProblemLevel,
  type WordsContext,
} from './watchman-messages.js';

export interface WatchmanConfig {
  readonly intervalS: number;
  readonly deviceDownAfterS: number;
  readonly clearAfterS: number;
  readonly sensorStuckS: number;
  readonly refusedAfterS: number;
  readonly noVehicleAfterS: number;
  readonly reminderEveryS: number;
}

export interface WatchedProblem {
  readonly id: string;
  readonly kind: ProblemKind;
  readonly side: Side | null;
  readonly level: ProblemLevel;
  readonly sinceMs: number;
  readonly header: string;
  readonly where: string;
  readonly what: string;
  readonly means: string;
  readonly todo: string;
  readonly message: string;
  readonly details: string;
}

/** Where each part is, so a message can say exactly what to check. All optional. */
export interface Places {
  readonly adam?: string;
  readonly led?: Readonly<Partial<Record<Side, string>>>;
  readonly kiosk?: string;
  /** The gate-box input each sensor is wired to, for example `{ S1: 2, S2: 1, S3: 0 }`. */
  readonly inputs?: Readonly<Record<string, number>>;
}

interface Candidate {
  readonly kind: ProblemKind;
  readonly side: Side | null;
  readonly ctx: WordsContext;
  readonly details: string;
}

interface Open {
  readonly candidate: Candidate;
  readonly raisedAtMs: number;
  lastRemindAtMs: number;
}

const SIDES = ['LEFT', 'RIGHT'] as const satisfies readonly Side[];
/** The end sensors in config order: ends[0] is S1 on the LEFT, ends[1] is S3 on the RIGHT. */
const END_SIDE: Readonly<Record<string, Side>> = { S1: 'LEFT', S3: 'RIGHT' };
const MIDDLE_DEAD_STREAK = 3;
const MAX_PUSH_PER_HOUR = 20;
const HOUR_MS = 3_600_000;
/** The camera retries every 2 s, so a refusal this recent means trucks are still being turned away. */
const REFUSALS_ONGOING_MS = 120_000;

const openFor = (ms: number): string => {
  const min = Math.round(ms / 60_000);
  return min < 120 ? `${String(min)} min` : `${String(Math.round(min / 60))} h`;
};

const idOf = (kind: ProblemKind, side: Side | null): string => `${kind}:${side ?? 'gate'}`;

/**
 * Turns failing hardware into short plain-language messages. It only reads what the controller
 * already knows (no extra hardware traffic) and only tells: it never changes a cycle, a boom or a
 * sensor. A problem is raised after it has lasted long enough, cleared after the device has been
 * fine for `clearAfterS`, and repeated to the people on call every `reminderEveryS`.
 */
export class Watchman {
  private readonly open = new Map<string, Open>();
  private readonly clearing = new Map<string, number>();
  private readonly startedAtMs: number;
  private quietOrAdamDownAtMs: number;
  private pushTimes: number[] = [];
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly d: {
      clock: Clock;
      logger: Logger;
      metrics: Metrics;
      quarantine: QuarantineSensors;
      hasRunningCycle: () => boolean;
      inQuietHours: () => boolean;
      weighbridgeId: string;
      config: WatchmanConfig;
      notifier?: Notifier;
      places?: Places;
    },
  ) {
    this.startedAtMs = d.clock.monotonicMs();
    this.quietOrAdamDownAtMs = this.startedAtMs;
  }

  /** The problems an operator should see now, most serious first. */
  problems(): WatchedProblem[] {
    const now = this.d.clock.monotonicMs();
    return [...this.open.values()]
      .filter((o) => !this.isHidden(o.candidate.kind))
      .map((o) => this.render(o, now))
      .sort(
        (a, b) => Number(b.level === 'stop') - Number(a.level === 'stop') || a.sinceMs - b.sinceMs,
      );
  }

  private adamIsDown(): boolean {
    const adam = this.open.get(idOf('adam', null));
    return adam !== undefined;
  }

  /** While the gate box is down its sensors and booms cannot be judged. */
  private isHidden(kind: ProblemKind): boolean {
    if (!this.adamIsDown()) return false;
    return [
      'boom',
      'end_stuck',
      'middle_stuck',
      'middle_dead',
      'turned_away',
      'no_vehicle',
    ].includes(kind);
  }

  private render(o: Open, now: number): WatchedProblem {
    const { kind, side, details } = o.candidate;
    const level = LEVEL_OF[kind];
    const words = wordsFor(kind, this.withFacts(o, now));
    const header = headerOf(this.d.weighbridgeId, side, words.where);
    return {
      id: idOf(kind, side),
      kind,
      side,
      level,
      sinceMs: now - o.raisedAtMs,
      header,
      where: words.where,
      what: words.what,
      means: words.means,
      todo: words.todo,
      message: oneLine(level, header, words),
      details,
    };
  }

  /** Adds the address, the sensor input and the truck that was hurt, when we know them. */
  private withFacts(o: Open, now: number): WordsContext {
    const { kind, side, ctx } = o.candidate;
    const places = this.d.places;
    const sensor =
      ctx.sensor ?? (kind === 'middle_stuck' || kind === 'middle_dead' ? 'S2' : undefined);
    const input = sensor === undefined ? undefined : places?.inputs?.[sensor];
    const address =
      kind === 'adam'
        ? places?.adam
        : kind === 'kiosk'
          ? places?.kiosk
          : kind === 'led' && side !== null
            ? places?.led?.[side]
            : undefined;
    const failingSince = this.failingSinceMs(kind, side);
    const arrival = this.d.metrics.lastArrival();
    const hurtSince = failingSince ?? o.raisedAtMs;
    const hurts = ['led', 'speaker', 'kiosk', 'adam', 'boom', 'middle_stuck', 'turned_away'];
    const truck =
      arrival !== null && hurts.includes(kind) && arrival.atMs >= hurtSince
        ? { plate: arrival.plate, side: arrival.side, agoMs: now - arrival.atMs }
        : undefined;
    return {
      ...ctx,
      ...(sensor === undefined ? {} : { sensor }),
      ...(input === undefined ? {} : { input }),
      ...(address === undefined ? {} : { address }),
      ...(truck === undefined ? {} : { truck }),
      minutes: ctx.minutes ?? Math.round(this.d.config.sensorStuckS / 60),
    };
  }

  private failingSinceMs(kind: ProblemKind, side: Side | null): number | null {
    const key =
      kind === 'adam'
        ? 'adam.read'
        : kind === 'kiosk'
          ? 'kiosk'
          : side === null
            ? null
            : kind === 'led'
              ? (`led.${side}` as const)
              : kind === 'speaker'
                ? (`audio.${side}` as const)
                : kind === 'boom'
                  ? (`boom.${side}` as const)
                  : null;
    return key === null ? null : (this.d.metrics.deviceStats(key)?.failingSinceMs ?? null);
  }

  tick(): void {
    const now = this.d.clock.monotonicMs();
    const found = new Map<string, Candidate>();
    const add = (c: Candidate): void => {
      found.set(idOf(c.kind, c.side), c);
    };

    const adamDown = this.deviceDown('adam.read');
    if (adamDown !== null) {
      add({ kind: 'adam', side: null, ctx: { side: null }, details: adamDown });
      this.quietOrAdamDownAtMs = now;
    }
    this.watchDevices(add);
    if (adamDown === null) {
      this.watchBooms(add);
      this.watchSensors(add);
      this.watchNoVehicle(add, now);
    }
    this.settle(found, now, adamDown !== null);
  }

  private deviceDown(key: Parameters<Metrics['deviceStats']>[0]): string | null {
    const s = this.d.metrics.deviceStats(key);
    const now = this.d.clock.monotonicMs();
    if (s === null || s.lastOk !== false || s.failingSinceMs === null) return null;
    const forS = Math.round((now - s.failingSinceMs) / 1000);
    if (forS < this.d.config.deviceDownAfterS) return null;
    return `${key} failing for ${String(forS)} s: ${s.lastError ?? 'failed'}`;
  }

  private watchDevices(add: (c: Candidate) => void): void {
    for (const side of SIDES) {
      const led = this.deviceDown(`led.${side}`);
      if (led !== null) add({ kind: 'led', side, ctx: { side }, details: led });
      const audio = this.deviceDown(`audio.${side}`);
      if (audio !== null) add({ kind: 'speaker', side, ctx: { side }, details: audio });
    }
    const kiosk = this.deviceDown('kiosk');
    if (kiosk !== null) add({ kind: 'kiosk', side: null, ctx: { side: null }, details: kiosk });
  }

  private watchBooms(add: (c: Candidate) => void): void {
    for (const side of SIDES) {
      const boom = this.deviceDown(`boom.${side}`);
      if (boom !== null) add({ kind: 'boom', side, ctx: { side }, details: boom });
    }
  }

  private watchSensors(add: (c: Candidate) => void): void {
    const { quarantine, config, metrics } = this.d;
    const minutes = Math.round(config.sensorStuckS / 60);
    let sensorProblem = false;
    for (const sensor of quarantine.faultyLabels()) {
      const side = END_SIDE[sensor] ?? null;
      add({
        kind: 'end_stuck',
        side,
        ctx: { side, ignored: true, minutes, sensor },
        details: `${sensor} ignored: high with no truck, quarantined`,
      });
      sensorProblem = true;
    }
    for (const s of quarantine.suspectLabels()) {
      if (s.highForS < config.sensorStuckS) continue;
      const side = END_SIDE[s.sensor] ?? null;
      add({
        kind: 'end_stuck',
        side,
        ctx: { side, minutes, sensor: s.sensor },
        details: `${s.sensor} high for ${String(s.highForS)} s with no truck`,
      });
      sensorProblem = true;
    }
    const middle = quarantine.middleHighForS();
    if (middle !== null && middle >= config.sensorStuckS) {
      add({
        kind: 'middle_stuck',
        side: null,
        ctx: { side: null },
        details: `S2 high for ${String(middle)} s with no truck`,
      });
      sensorProblem = true;
    }

    const last = metrics.stats().last;
    let streak = 0;
    for (let i = last.length - 1; i >= 0; i--) {
      const r = last[i];
      if (r?.outcome === 'aborted' && r.reason === 'position_timeout') streak += 1;
      else break;
    }
    if (streak >= MIDDLE_DEAD_STREAK) {
      add({
        kind: 'middle_dead',
        side: null,
        ctx: { side: null },
        details: `${String(streak)} cycles in a row ended in position_timeout`,
      });
    }

    const refused = metrics.padRefusalStreak();
    if (
      !sensorProblem &&
      !this.d.hasRunningCycle() &&
      refused !== null &&
      refused.forMs >= config.refusedAfterS * 1000 &&
      refused.lastAgeMs <= REFUSALS_ONGOING_MS
    ) {
      add({
        kind: 'turned_away',
        side: null,
        ctx: { side: null },
        details: `pad_occupied refusals for ${String(Math.round(refused.forMs / 1000))} s`,
      });
    }
  }

  private watchNoVehicle(add: (c: Candidate) => void, now: number): void {
    const { config, metrics } = this.d;
    if (config.noVehicleAfterS === 0) return;
    if (this.d.inQuietHours()) this.quietOrAdamDownAtMs = now;
    const lastVehicle = metrics.lastVehicleAtMs();
    const from = Math.max(lastVehicle ?? this.startedAtMs, this.quietOrAdamDownAtMs);
    const forS = Math.round((now - from) / 1000);
    if (forS < config.noVehicleAfterS) return;
    add({
      kind: 'no_vehicle',
      side: null,
      ctx: {
        side: null,
        hours: Math.round(config.noVehicleAfterS / 3600),
        sinceStart: lastVehicle === null,
      },
      details: `no ANPR request and no truck on the middle sensor for ${String(forS)} s`,
    });
  }

  private settle(found: Map<string, Candidate>, now: number, adamDown: boolean): void {
    const { config } = this.d;
    for (const [id, candidate] of found) {
      this.clearing.delete(id);
      const existing = this.open.get(id);
      if (existing === undefined) {
        const entry: Open = { candidate, raisedAtMs: now, lastRemindAtMs: now };
        this.open.set(id, entry);
        const p = this.render(entry, now);
        this.d.logger.warn('watchman_raised', {
          id,
          level: p.level,
          message: p.message,
          details: p.details,
        });
        this.push(p.message, now);
      } else {
        this.open.set(id, { ...existing, candidate });
      }
    }
    for (const [id, entry] of this.open) {
      if (found.has(id)) continue;
      // while the gate box is down, a hidden problem is neither confirmed nor cleared
      if (adamDown && this.isHidden(entry.candidate.kind)) continue;
      const since = this.clearing.get(id) ?? now;
      this.clearing.set(id, since);
      if (now - since < config.clearAfterS * 1000) continue;
      this.open.delete(id);
      this.clearing.delete(id);
      const { kind, side } = entry.candidate;
      const words = wordsFor(kind, this.withFacts(entry, now));
      this.d.logger.info('watchman_cleared', { id, fixed: words.fixed });
      this.push(
        `FIXED: ${headerOf(this.d.weighbridgeId, side, words.where)} | ${words.fixed}`,
        now,
      );
    }
    for (const entry of this.open.values()) {
      if (this.isHidden(entry.candidate.kind)) continue;
      if (now - entry.lastRemindAtMs < config.reminderEveryS * 1000) continue;
      entry.lastRemindAtMs = now;
      const p = this.render(entry, now);
      this.d.logger.warn('watchman_still_open', {
        id: p.id,
        forS: Math.round(p.sinceMs / 1000),
        message: p.message,
      });
      this.push(`STILL OPEN ${openFor(p.sinceMs)}. ${p.message}`, now);
    }
  }

  /** Sends are queued one after another, never awaited by a tick, and capped per hour. */
  private push(text: string, now: number): void {
    const notifier = this.d.notifier;
    if (notifier === undefined) return;
    this.pushTimes = this.pushTimes.filter((t) => now - t < HOUR_MS);
    if (this.pushTimes.length >= MAX_PUSH_PER_HOUR) {
      this.d.logger.warn('watchman_push_dropped', { reason: 'hourly limit', text });
      return;
    }
    this.pushTimes.push(now);
    this.chain = this.chain
      .then(() => notifier.send(text))
      .then((result) => {
        if (result === 'failed') this.d.logger.warn('watchman_push_failed', { text });
      })
      .catch(() => undefined);
  }

  /** Resolves when every queued send has finished. For tests and shutdown. */
  flush(): Promise<unknown> {
    return this.chain;
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.d.clock.sleep(this.d.config.intervalS * 1000, signal);
      try {
        this.tick();
      } catch (error) {
        this.d.logger.error('watchman_error', { error: String(error) });
      }
    }
  }
}
