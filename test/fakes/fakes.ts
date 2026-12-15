import type {
  BarrierController,
  BarrierResult,
  BarrierStatus,
} from '../../src/application/ports/barrier-controller.js';
import type { AudioClip, AudioPlayer } from '../../src/application/ports/audio-player.js';
import type { KioskClient } from '../../src/application/ports/kiosk-client.js';
import type { LedDisplay } from '../../src/application/ports/led-display.js';
import type { LogFields, Logger } from '../../src/application/ports/logger.js';
import type {
  PlatformSensors,
  SensorSnapshot,
  SensorValue,
} from '../../src/application/ports/platform-sensors.js';
import type { Side } from '../../src/domain/side.js';

export class FakeSensors implements PlatformSensors {
  snapshot: SensorSnapshot = { middle: 'low', ends: ['low', 'low'] };
  reads = 0;
  onRead: (() => void) | null = null;

  set(middle: SensorValue, ...ends: SensorValue[]): void {
    this.snapshot = { middle, ends: ends.length > 0 ? ends : this.snapshot.ends };
  }

  empty(): void {
    this.snapshot = { middle: 'low', ends: ['low', 'low'] };
  }

  unreadable(): void {
    this.snapshot = { middle: 'unknown', ends: ['unknown', 'unknown'] };
  }

  read(): Promise<SensorSnapshot> {
    this.reads += 1;
    this.onRead?.();
    return Promise.resolve(this.snapshot);
  }
}

export class FakeBarrier implements BarrierController {
  opens: Side[] = [];
  result: BarrierResult = 'ok';
  safe = true;
  forceOffCalls = 0;
  shutdownBudget: number | null = null;
  gate: Promise<void> | null = null;

  async open(side: Side, _signal: AbortSignal): Promise<BarrierResult> {
    this.opens.push(side);
    if (this.gate) await this.gate;
    return this.result;
  }
  isSafe(): boolean {
    return this.safe;
  }
  forceOff(): void {
    this.forceOffCalls += 1;
  }
  shutdown(budgetMs: number): Promise<void> {
    this.shutdownBudget = budgetMs;
    return Promise.resolve();
  }
  status(): BarrierStatus {
    return { pendingOff: this.safe ? [] : [16, 17], pulsing: { LEFT: false, RIGHT: false } };
  }
}

export class FakeLed implements LedDisplay {
  shown: { side: Side; text: string; row2?: string }[] = [];
  cleared: Side[] = [];
  result: 'ok' | 'failed' = 'ok';
  show(side: Side, text: string, row2?: string): Promise<'ok' | 'failed'> {
    this.shown.push(row2 === undefined ? { side, text } : { side, text, row2 });
    return Promise.resolve(this.result);
  }
  clear(side: Side): Promise<'ok' | 'failed'> {
    this.cleared.push(side);
    return Promise.resolve(this.result);
  }
}

export class FakeAudio implements AudioPlayer {
  played: { side: Side; clip: AudioClip }[] = [];
  stops = 0;
  result: 'ok' | 'failed' = 'ok';
  stop(): void {
    this.stops += 1;
  }
  play(side: Side, clip: AudioClip): Promise<'ok' | 'failed'> {
    this.played.push({ side, clip });
    return Promise.resolve(this.result);
  }
}

export class FakeKiosk implements KioskClient {
  sent: string[] = [];
  sentCycleIds: string[] = [];
  results: ('acked' | 'failed')[] = [];
  defaultResult: 'acked' | 'failed' = 'acked';
  onSend: ((attempt: number) => void) | null = null;

  sendVehicleNumber(display: string, cycleId: string): Promise<'acked' | 'failed'> {
    this.sent.push(display);
    this.sentCycleIds.push(cycleId);
    this.onSend?.(this.sent.length);
    return Promise.resolve(this.results.shift() ?? this.defaultResult);
  }
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error';
  event: string;
  fields: LogFields;
}

export class RecordingLogger implements Logger {
  constructor(
    readonly entries: LogEntry[] = [],
    private readonly base: LogFields = {},
  ) {}
  private add(level: LogEntry['level'], event: string, fields?: LogFields): void {
    this.entries.push({ level, event, fields: { ...this.base, ...fields } });
  }
  debug(event: string, fields?: LogFields): void {
    this.add('debug', event, fields);
  }
  info(event: string, fields?: LogFields): void {
    this.add('info', event, fields);
  }
  warn(event: string, fields?: LogFields): void {
    this.add('warn', event, fields);
  }
  error(event: string, fields?: LogFields): void {
    this.add('error', event, fields);
  }
  child(fields: LogFields): Logger {
    return new RecordingLogger(this.entries, { ...this.base, ...fields });
  }
  events(): string[] {
    return this.entries.map((e) => e.event);
  }
  find(event: string): LogEntry | undefined {
    return this.entries.find((e) => e.event === event);
  }
}
