import type { AdminEvents, AdminStats, AdminStatus } from '../../src/admin-contract/index.js';
import { Disconnected, type AdminApi } from '../../src/tui/api-client.js';

export const STATUS: AdminStatus = {
  apiVersion: 1,
  weighbridgeId: 'WB-01',
  version: '0.1.0',
  uptimeS: 262320,
  mode: 'RUNNING',
  adam: { online: true, lastOkAgeMs: 120, relaySafe: true, pendingOff: [] },
  sensors: {
    readAgeMs: 100,
    values: { S1: 'low', S2: 'high', S3: 'low' },
    sinceChangeMs: { S1: 90000, S2: 12000, S3: 90000 },
    faulty: [],
    suspect: [],
  },
  cycle: {
    cycleId: '8f3a1111-2222',
    state: 'AWAITING_WEIGHMENT',
    kind: 'full',
    side: 'LEFT',
    number: 'MH12AB1234',
    elapsedMs: 102000,
    deadline: { kind: 'weighment', remainingMs: 198000 },
    kioskAttempt: 1,
    operatorRequest: null,
  },
  watchman: [],
  checks: {},
  ledger: null,
  queue: null,
  guards: {
    cooldownRemainingMs: 0,
    recent: [{ number: 'MH12CD5678', remainingMs: 252000 }],
    lateWindow: null,
    lastAbort: { reason: 'weighment_timeout', ageMs: 3600000 },
  },
  devices: {
    barrier: { LEFT: 'idle', RIGHT: 'idle' },
    led: { LEFT: { ok: true, ageMs: 3000 }, RIGHT: { ok: true, ageMs: 40000 } },
    audio: { LEFT: { ok: true, ageMs: 3000 }, RIGHT: null },
    kiosk: { ok: true, ageMs: 1200 },
  },
};

export const STATS: AdminStats = {
  cycles: {
    total: 41,
    completed: 38,
    aborted: 3,
    forced: 1,
    byReason: { weighment_timeout: 2, vehicle_left: 1 },
  },
  admission: { accepted: 41 },
  http: { 'POST /api/v1/vehicles 202': 41 },
  timings: {
    total: { count: 38, avgMs: 401000, p50Ms: 401000, p95Ms: 552000 },
    admission: null,
    openEntry: null,
    position: { count: 38, avgMs: 34000, p50Ms: 34000, p95Ms: 60000 },
    kioskPush: null,
    weighment: { count: 38, avgMs: 290000, p50Ms: 290000, p95Ms: 400000 },
    openExit: null,
    clear: { count: 38, avgMs: 52000, p50Ms: 52000, p95Ms: 90000 },
  },
  last: [
    {
      cycleId: 'a',
      number: 'MH12AB1234',
      side: 'LEFT',
      outcome: 'completed',
      reason: null,
      forced: false,
      kind: 'full',
      totalMs: 372000,
      phases: { position: 34000, weighment: 290000 },
      endedAtMs: 1,
    },
  ],
  devices: {},
};

export const EVENTS: AdminEvents = {
  events: [
    {
      seq: 1,
      ts: '2026-05-03T09:01:59.000Z',
      level: 'info',
      event: 'vehicle_pass',
      fields: { cycleId: '8f3a', weight: 41230 },
    },
    {
      seq: 2,
      ts: '2026-05-03T09:02:03.000Z',
      level: 'warn',
      event: 'led_failed',
      fields: { side: 'RIGHT' },
    },
  ],
  lastSeq: 2,
};

type Call = [string, ...unknown[]];

export class FakeApi implements AdminApi {
  status_: AdminStatus = STATUS;
  stats_: AdminStats = STATS;
  events_: AdminEvents = EVENTS;
  down = false;
  calls: Call[] = [];
  failWith: Error | null = null;

  private guard<T>(value: T): Promise<T> {
    if (this.down) return Promise.reject(new Disconnected('down'));
    return Promise.resolve(value);
  }
  private act<T>(call: Call, value: T): Promise<T> {
    this.calls.push(call);
    if (this.failWith) return Promise.reject(this.failWith);
    return Promise.resolve(value);
  }

  status() {
    return this.guard(this.status_);
  }
  stats() {
    return this.guard(this.stats_);
  }
  events(after: number) {
    return this.guard(
      after >= this.events_.lastSeq ? { events: [], lastSeq: this.events_.lastSeq } : this.events_,
    );
  }
  openBarrier(side: 'LEFT' | 'RIGHT') {
    return this.act(['open', side], 'ok' as const);
  }
  openBoth() {
    return this.act(['openBoth'], { left: 'ok' as const, right: 'fault' as const });
  }
  relaysOff() {
    return this.act(['relaysOff'], ['16', '17']);
  }
  resetCycle(id: string) {
    return this.act(['reset', id], undefined);
  }
  forceFinish(id: string) {
    return this.act(['force', id], undefined);
  }
  hold(held: boolean) {
    return this.act(['hold', held], held ? ('HELD' as const) : ('RUNNING' as const));
  }
  resetGuards(g: { cooldown: boolean; recent: boolean; lateWindow: boolean }) {
    return this.act(['guards', g], undefined);
  }
  skip(plate: string, side: 'LEFT' | 'RIGHT') {
    return this.act(['skip', plate, side], undefined);
  }
  callNext(force: boolean) {
    return this.act(['callNext', force], undefined);
  }
  led(side: 'LEFT' | 'RIGHT', text: string) {
    return this.act(['led', side, text], undefined);
  }
  audio(side: 'LEFT' | 'RIGHT') {
    return this.act(['audio', side], undefined);
  }
  emergency() {
    return this.act(['emergency'], {
      held: true,
      cycleReset: true,
      left: 'ok' as const,
      right: 'ok' as const,
    });
  }
}
