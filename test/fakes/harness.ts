import { CycleCoordinator, type SubmitResult } from '../../src/application/cycle-coordinator.js';
import type { CycleConfig, QueueConfig } from '../../src/application/cycle-config.js';
import { CycleWorkflow } from '../../src/application/cycle-workflow.js';
import {
  MeteredAudio,
  MeteredBarrier,
  MeteredKiosk,
  MeteredLed,
  MeteredSensors,
} from '../../src/application/metered.js';
import { ArrivalLog } from '../../src/application/arrival-log.js';
import { Metrics } from '../../src/application/metrics.js';
import { Watchman, type WatchmanConfig } from '../../src/application/watchman.js';
import type { Notifier } from '../../src/application/ports/notifier.js';
import { QuarantineSensors } from '../../src/application/quarantine-sensors.js';
import { DriverSigns } from '../../src/application/driver-signs.js';
import { OperatorService } from '../../src/application/operator-service.js';
import { StatusService } from '../../src/application/status-service.js';
import { createAdminServer } from '../../src/infrastructure/admin/admin-server.js';
import { createPublicServer } from '../../src/infrastructure/http/public-server.js';
import { EventRing } from '../../src/infrastructure/logging/event-ring.js';
import { createVehicleNumber } from '../../src/domain/vehicle-number.js';
import type { Side } from '../../src/domain/side.js';
import { NO_RECORD, type AnprRecord } from '../../src/domain/anpr-record.js';
import {
  FakeAudio,
  FakeBarrier,
  FakeKiosk,
  FakeLed,
  FakeSensors,
  RecordingLogger,
} from './fakes.js';
import { FakeClock } from './fake-clock.js';

export const testCycleConfig: CycleConfig = {
  queue: null,
  pollIntervalMs: 100,
  positionStableMs: 5000,
  positionTimeoutS: 180,
  weighmentTimeoutS: 300,
  clearStableMs: 3000,
  clearTimeoutS: 120,
  admissionClearMs: 1000,
  cooldownAfterReleaseS: 10,
  recentVehicleWindowS: 300,
  lateCallbackWindowS: 900,
  placeholderKeys: ['0'],
  kioskRetryAttempts: 3,
  kioskRetryBackoffMs: 1000,
};

export const testQueueConfig: QueueConfig = {
  ttlS: 10,
  max: 20,
  skipBlockS: 60,
  stallS: 300,
  handoverS: 15,
  handoverMaxS: 120,
  sideChangeGapS: 10,
  weightCheckS: 30,
  attentionS: 60,
};

export function createHarness(overrides: Partial<CycleConfig> = {}, faultAfterS = 0) {
  const config = { ...testCycleConfig, ...overrides };
  const clock = new FakeClock();
  const sensors = new FakeSensors();
  const barrier = new FakeBarrier();
  const led = new FakeLed();
  const audio = new FakeAudio();
  const kiosk = new FakeKiosk();
  const logger = new RecordingLogger();
  const metrics = new Metrics(clock);
  const metered = {
    sensors: new MeteredSensors(sensors, metrics, clock),
    barrier: new MeteredBarrier(barrier, metrics, clock),
    led: new MeteredLed(led, metrics, clock),
    audio: new MeteredAudio(audio, metrics, clock),
    kiosk: new MeteredKiosk(kiosk, metrics, clock),
  };
  let hasRunningCycle = (): boolean => false;
  const quarantine = new QuarantineSensors(metered.sensors, {
    clock,
    logger,
    faultAfterS,
    hasRunningCycle: () => hasRunningCycle(),
    endCount: 2,
  });
  const guarded = { ...metered, sensors: quarantine };
  const workflow = new CycleWorkflow({ ...guarded, clock, logger, config });
  const coordinator = new CycleCoordinator({
    ...guarded,
    workflow,
    clock,
    logger,
    config,
    observer: metrics,
    arrivals: new ArrivalLog({ clock, logger, goneAfterS: 10, repeatWithinS: 120 }),
  });
  hasRunningCycle = () => coordinator.hasRunningCycle();
  const sent: string[] = [];
  const notifier: Notifier = {
    send(text) {
      sent.push(text);
      return Promise.resolve('ok');
    },
  };
  let quiet = false;
  const watchman = (over: Partial<WatchmanConfig> = {}, withNotifier = true): Watchman =>
    new Watchman({
      clock,
      logger,
      metrics,
      quarantine,
      hasRunningCycle: () => coordinator.hasRunningCycle(),
      inQuietHours: () => quiet,
      weighbridgeId: 'WB-TEST',
      config: {
        intervalS: 30,
        deviceDownAfterS: 60,
        clearAfterS: 30,
        sensorStuckS: 900,
        refusedAfterS: 600,
        noVehicleAfterS: 10_800,
        reminderEveryS: 1800,
        ...over,
      },
      places: {
        adam: '10.0.0.22',
        led: { LEFT: '10.0.0.20', RIGHT: '10.0.0.27' },
        kiosk: '10.0.0.30:5555',
        inputs: { S1: 2, S2: 1, S3: 0 },
      },
      ...(withNotifier ? { notifier } : {}),
    });

  const watched = watchman({}, false);
  const signs =
    config.queue === null
      ? null
      : new DriverSigns({
          led: metered.led,
          audio: metered.audio,
          clock,
          logger,
          view: () => coordinator.signView(),
          intervalMs: 500,
          attentionS: config.queue.attentionS,
          overrideMs: 30_000,
        });
  const operator = new OperatorService({ coordinator, ...metered, logger, signs });
  const status = new StatusService({
    coordinator,
    barrier: metered.barrier,
    metrics,
    sensors: metered.sensors,
    quarantine,
    watchman: watched,
    clock,
    weighbridgeId: 'WB-TEST',
    version: '0.0.0-test',
  });
  const ring = new EventRing();

  const vehicle = (text: string) => {
    const number = createVehicleNumber(text);
    if (number === null) throw new Error(`bad test number ${text}`);
    return number;
  };

  return {
    sent,
    watched,
    setQuiet(value: boolean): void {
      quiet = value;
    },
    watchman,
    config,
    clock,
    sensors,
    barrier,
    led,
    audio,
    kiosk,
    logger,
    metrics,
    workflow,
    quarantine,
    coordinator,
    operator,
    signs,
    status,
    ring,
    publicApp: () =>
      createPublicServer({
        coordinator,
        logger,
        anprToken: 'test-token',
        vehiclePassAllowFrom: [],
        metrics,
      }),
    adminDeps: () => ({ operator, status, metrics, ring, coordinator }),
    adminApp: () =>
      createAdminServer({ operator, status, metrics, ring, coordinator, hardwareBudgetMs: 60_000 }),
    vehicle,
    submit(text: string, side: Side, record: AnprRecord = NO_RECORD): Promise<SubmitResult> {
      return clock.settle(coordinator.submitVehicle(vehicle(text), side, record));
    },
    /** Puts a truck on the platform: all sensors high. */
    truckOn(): void {
      sensors.snapshot = { middle: 'high', ends: ['high', 'high'] };
    },
    /** Waits until no cycle is active. */
    idle(maxMs?: number): Promise<void> {
      return clock.until(() => !coordinator.hasActiveCycle(), maxMs);
    },
    /** Waits until the active cycle reaches a state. */
    reach(state: string, maxMs?: number): Promise<void> {
      return clock.until(() => coordinator.activeInfo()?.state === state, maxMs);
    },
  };
}

export type Harness = ReturnType<typeof createHarness>;
