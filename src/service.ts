import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import pino from 'pino';
import { ADMIN_SOCKET_PATH } from './admin-contract/index.js';
import { ArrivalLog } from './application/arrival-log.js';
import { CycleCoordinator } from './application/cycle-coordinator.js';
import type { CycleConfig } from './application/cycle-config.js';
import { CycleWorkflow } from './application/cycle-workflow.js';
import { DriverSigns } from './application/driver-signs.js';
import { DeviceProbe, type ProbeTarget } from './application/device-probe.js';
import { BackendProbe } from './application/backend-probe.js';
import { IdleMonitor } from './application/idle-monitor.js';
import {
  MeteredAudio,
  MeteredBarrier,
  MeteredKiosk,
  MeteredLed,
  MeteredSensors,
} from './application/metered.js';
import { Metrics } from './application/metrics.js';
import { endLabel, QuarantineSensors } from './application/quarantine-sensors.js';
import { OperatorService } from './application/operator-service.js';
import type { AudioPlayer } from './application/ports/audio-player.js';
import type { Clock } from './application/ports/clock.js';
import type { LedDisplay } from './application/ports/led-display.js';
import { StatusService } from './application/status-service.js';
import { Watchman, type Places } from './application/watchman.js';
import type { Side } from './domain/side.js';
import { createAdminServer, listenOnSocket } from './infrastructure/admin/admin-server.js';
import { AdamBarrier } from './infrastructure/adam/adam-barrier.js';
import { AdamConnection } from './infrastructure/adam/adam-connection.js';
import { AdamSensors } from './infrastructure/adam/adam-sensors.js';
import { AplayAudio, DisabledAudio } from './infrastructure/audio/aplay-audio.js';
import { clipFiles } from './infrastructure/audio/clip-files.js';
import type { AppConfig } from './infrastructure/config/schema.js';
import { maskSecrets } from './infrastructure/config/load-config.js';
import { DisabledLed, TelnetLed } from './infrastructure/led/telnet-led.js';
import { createPublicServer } from './infrastructure/http/public-server.js';
import { WhatsAppNotifier } from './infrastructure/notify/whatsapp-notifier.js';
import { inWindow, minutesOfDay, parseClock } from './infrastructure/local-time.js';
import { httpReachable } from './infrastructure/http-reachable.js';
import { tcpReachable } from './infrastructure/tcp-reachable.js';
import { HttpKioskClient } from './infrastructure/kiosk/http-kiosk-client.js';
import { EventRing } from './infrastructure/logging/event-ring.js';
import { createPageServer, PAGE_PORT } from './infrastructure/http/page-server.js';
import { createDailyReport, scheduleDailyReport } from './checker/daily.js';
import { readLedger } from './infrastructure/ledger/read-ledger.js';
import { SentMarker } from './infrastructure/ledger/sent-marker.js';
import { SmtpMailer } from './infrastructure/mail/smtp-mailer.js';
import { JsonlLedgerWriter } from './infrastructure/ledger/jsonl-ledger-writer.js';
import { PinoLogger } from './infrastructure/logging/pino-logger.js';
import { SystemClock } from './infrastructure/system-clock.js';

export const VERSION = '0.21.1';

/** How often kiosk and LED signs are checked for a connection while idle, and how long one check waits. */
const DRIVER_CLIPS = ['goLeft', 'goRight', 'kiosk', 'exitLeft', 'exitRight', 'operator'] as const;
const SIGNS_INTERVAL_MS = 500;
const SIGNS_OVERRIDE_MS = 30_000;
const DAILY_REPORT_RETRY_MS = 600_000;
const PROBE_INTERVAL_MS = 30_000;
const PROBE_TIMEOUT_MS = 2_000;
const PROBE_FIRST_DELAY_MS = 5_000;

/** Time the barrier gets to write OFF to every coil on a normal stop (07 §4). */
export const SHUTDOWN_RELAY_BUDGET_MS = 6000;

export interface ServiceOptions {
  readonly adminSocketPath?: string;
  readonly logDestination?: NodeJS.WritableStream;
  readonly clock?: Clock;
  /** Tests only. The page is on 8090 in production. */
  readonly pagePort?: number;
}

/** Wires the real adapters to the application. No container, no globals. */
export function createService(config: AppConfig, options: ServiceOptions = {}) {
  const clock = options.clock ?? new SystemClock();
  const socketPath = options.adminSocketPath ?? ADMIN_SOCKET_PATH;

  const pinoLogger = pino(
    {
      level: config.logLevel,
      base: { weighbridgeId: config.weighbridgeId },
      redact: {
        paths: ['req.headers.authorization', 'headers.authorization'],
        censor: '[redacted]',
      },
    },
    options.logDestination ?? process.stdout,
  );
  const ring = new EventRing();
  const ledger = config.ledger.enabled
    ? new JsonlLedgerWriter({
        dir: config.ledger.path,
        maxBytes: config.ledger.maxBytes,
        weighbridgeId: config.weighbridgeId,
        onProblem: (error) => {
          logger.warn('ledger_unwritable', { error });
        },
      })
    : null;
  const logger = new PinoLogger(pinoLogger, ring, {}, ledger);
  const metrics = new Metrics(clock);

  const link = new AdamConnection({
    host: config.adam.host,
    port: config.adam.port,
    unitId: config.adam.unitId,
    timeoutMs: config.adam.timeoutMs,
  });
  const adamBarrier = new AdamBarrier(link, clock, logger, {
    leftCoil: config.barrier.leftCoil,
    rightCoil: config.barrier.rightCoil,
    pulseMs: config.barrier.pulseMs,
    retryAttempts: config.adam.retryAttempts,
    retryBackoffMs: config.adam.retryBackoffMs,
    timeoutMs: config.adam.timeoutMs,
  });
  const barrier = new MeteredBarrier(adamBarrier, metrics, clock);
  const meteredSensors = new MeteredSensors(
    new AdamSensors(link, config.sensors.middle, config.sensors.ends),
    metrics,
    clock,
  );
  let hasRunningCycle = (): boolean => false;
  const sensors = new QuarantineSensors(meteredSensors, {
    clock,
    logger,
    faultAfterS: config.sensors.faultAfterS,
    hasRunningCycle: () => hasRunningCycle(),
    endCount: config.sensors.ends.length,
  });

  const led: LedDisplay =
    config.led.enabled && config.led.left && config.led.right
      ? new TelnetLed(
          { LEFT: config.led.left, RIGHT: config.led.right },
          config.led.timeoutMs,
          logger,
        )
      : new DisabledLed();
  const audio: AudioPlayer = config.audio.enabled
    ? new AplayAudio(
        {
          clips: clipFiles(config.audio.clips),
          playTimeoutMs: config.audio.playTimeoutMs,
          ...(config.audio.device === undefined ? {} : { device: config.audio.device }),
        },
        logger,
      )
    : new DisabledAudio();
  const kiosk = new HttpKioskClient(config.kiosk.url, config.kiosk.timeoutMs, logger);

  const ports = {
    barrier,
    sensors,
    led: new MeteredLed(led, metrics, clock),
    audio: new MeteredAudio(audio, metrics, clock),
    kiosk: new MeteredKiosk(kiosk, metrics, clock),
  };

  const cycleConfig: CycleConfig = {
    queue: config.queue.enabled
      ? {
          ttlS: config.queue.ttlS,
          max: config.queue.max,
          skipBlockS: config.queue.skipBlockS,
          stallS: config.queue.stallS,
          handoverS: config.cycle.handoverS,
          handoverMaxS: config.cycle.handoverMaxS,
          sideChangeGapS: config.cycle.sideChangeGapS,
          weightCheckS: config.cycle.weightCheckS,
          attentionS: config.cycle.attentionS,
        }
      : null,
    pollIntervalMs: config.sensors.pollIntervalMs,
    positionStableMs: config.cycle.positionStableMs,
    positionTimeoutS: config.cycle.positionTimeoutS,
    weighmentTimeoutS: config.cycle.weighmentTimeoutS,
    clearStableMs: config.cycle.clearStableMs,
    clearTimeoutS: config.cycle.clearTimeoutS,
    admissionClearMs: config.cycle.admissionClearMs,
    cooldownAfterReleaseS: config.cycle.cooldownAfterReleaseS,
    recentVehicleWindowS: config.cycle.recentVehicleWindowS,
    lateCallbackWindowS: config.cycle.lateCallbackWindowS,
    placeholderKeys: config.cycle.placeholderNumbers,
    kioskRetryAttempts: config.kiosk.retryAttempts,
    kioskRetryBackoffMs: config.kiosk.retryBackoffMs,
  };
  const workflow = new CycleWorkflow({ ...ports, clock, logger, config: cycleConfig });
  const coordinator = new CycleCoordinator({
    ...ports,
    workflow,
    clock,
    logger,
    config: cycleConfig,
    observer: metrics,
    arrivals: new ArrivalLog({ clock, logger, goneAfterS: 10, repeatWithinS: 120 }),
  });
  hasRunningCycle = () => coordinator.hasRunningCycle();
  const quiet = config.watchman.quietHours;
  const watchman = config.watchman.enabled
    ? new Watchman({
        clock,
        logger,
        metrics,
        quarantine: sensors,
        hasRunningCycle: () => coordinator.hasRunningCycle(),
        inQuietHours: () =>
          quiet !== null &&
          inWindow(
            minutesOfDay(new Date(clock.wallIso()), quiet.timeZone),
            parseClock(quiet.from),
            parseClock(quiet.to),
          ),
        weighbridgeId: config.weighbridgeId,
        config: config.watchman,
        places: placesOf(config),
        ...(config.watchman.whatsapp === null
          ? {}
          : { notifier: new WhatsAppNotifier(config.watchman.whatsapp, logger) }),
      })
    : null;
  const signs = cycleConfig.queue
    ? new DriverSigns({
        led: ports.led,
        audio: ports.audio,
        clock,
        logger,
        view: () => coordinator.signView(),
        intervalMs: SIGNS_INTERVAL_MS,
        attentionS: cycleConfig.queue.attentionS,
        overrideMs: SIGNS_OVERRIDE_MS,
      })
    : null;
  const operator = new OperatorService({ coordinator, ...ports, logger, signs });
  const status = new StatusService({
    coordinator,
    barrier,
    metrics,
    sensors: meteredSensors,
    quarantine: sensors,
    watchman,
    clock,
    weighbridgeId: config.weighbridgeId,
    version: VERSION,
    ...(ledger === null ? {} : { ledger: () => ledger.status() }),
  });
  const idleMonitor = new IdleMonitor({
    sensors,
    isCycleActive: () => coordinator.hasActiveCycle(),
    clock,
    logger,
    intervalMs: config.sensors.idlePollIntervalMs,
  });

  const kioskUrl = new URL(config.kiosk.url);
  const probeTargets: ProbeTarget[] = [
    {
      key: 'kiosk',
      reachable: tcpReachable(
        kioskUrl.hostname,
        Number(kioskUrl.port || (kioskUrl.protocol === 'https:' ? 443 : 80)),
        PROBE_TIMEOUT_MS,
      ),
    },
  ];
  if (config.led.enabled && config.led.left && config.led.right) {
    probeTargets.push(
      {
        key: 'led.LEFT',
        reachable: tcpReachable(config.led.left.host, config.led.left.port, PROBE_TIMEOUT_MS),
      },
      {
        key: 'led.RIGHT',
        reachable: tcpReachable(config.led.right.host, config.led.right.port, PROBE_TIMEOUT_MS),
      },
    );
  }
  const deviceProbe = new DeviceProbe({
    targets: probeTargets,
    isCycleActive: () => coordinator.hasActiveCycle(),
    metrics,
    clock,
    intervalMs: PROBE_INTERVAL_MS,
    firstDelayMs: PROBE_FIRST_DELAY_MS,
  });

  const backendProbeConfig = config.ledger.backendProbe;
  const backendProbe =
    backendProbeConfig === null
      ? null
      : new BackendProbe({
          reachable: httpReachable(backendProbeConfig.url, backendProbeConfig.timeoutMs),
          clock,
          logger,
          intervalMs: backendProbeConfig.intervalS * 1000,
          firstDelayMs: PROBE_FIRST_DELAY_MS,
        });

  const publicApp = createPublicServer({
    coordinator,
    logger,
    anprToken: config.auth.anprToken,
    vehiclePassAllowFrom: config.http.vehiclePassAllowFrom,
    pino: pinoLogger,
    metrics,
  });
  const pageConfig = config.ledger.page;
  const pageApp =
    pageConfig === null
      ? null
      : createPageServer({
          token: pageConfig.token ?? null,
          readText: () => readLedger(config.ledger.path),
          now: () => new Date(),
          timeZone: config.ledger.timeZone,
          weighbridgeId: config.weighbridgeId,
        });
  const adminApp = createAdminServer({
    operator,
    status,
    metrics,
    ring,
    coordinator,
    pino: pinoLogger,
  });

  const monitorStop = new AbortController();
  let monitor: Promise<void> | null = null;
  let bootReset: Promise<void> | null = null;
  let stopDaily: (() => void) | null = null;
  let stopped = false;

  return {
    logger,
    pino: pinoLogger,
    coordinator,
    publicApp,
    adminApp,

    /**
     * Boot never waits for the hardware: the relay reset runs in the background and admissions
     * answer 409 until it succeeds, so a dead ADAM still leaves /health and the admin socket up.
     */
    async start(): Promise<void> {
      logger.info('boot', {
        version: VERSION,
        config: maskSecrets(config),
        holdLost: 'an operator hold set before a restart is not kept',
      });
      logger.info('service_started', { version: VERSION });
      logger.info('sensor_map', {
        middle: 'S2',
        ends: config.sensors.ends.map((input, i) => `${endLabel(i)} = input ${String(input)}`),
        note: 'ends[0] is S1 on the LEFT, ends[1] is S3 on the RIGHT',
      });
      if (config.http.vehiclePassAllowFrom.length === 0) {
        logger.warn('vehicle_pass_unprotected', {
          note: 'http.vehiclePassAllowFrom is empty: /vehicle-pass accepts any source',
        });
      }
      if (signs !== null && config.audio.enabled) {
        const silent = DRIVER_CLIPS.filter((name) => config.audio.clips[name] === undefined);
        if (silent.length > 0) logger.warn('audio_clips_missing', { silent });
      }
      const report = config.ledger.report;
      if (report !== null) {
        const mailer = SmtpMailer.create(report.smtp, { from: report.from, to: report.to }, logger);
        const marker = new SentMarker(join(config.ledger.path, 'report-sent'));
        stopDaily = scheduleDailyReport(
          createDailyReport({
            now: () => new Date(),
            at: report.at,
            timeZone: config.ledger.timeZone,
            weighbridgeId: config.weighbridgeId,
            readText: () => readLedger(config.ledger.path),
            lastSent: () => marker.read(),
            markSent: (day) => marker.write(day),
            send: (mail) => mailer.send(mail),
            retryAfterMs: DAILY_REPORT_RETRY_MS,
          }),
          (error) => {
            logger.warn('daily_report_error', { error: String(error) });
          },
        );
      }
      bootReset = adamBarrier.boot();
      if (signs === null) {
        for (const side of ['LEFT', 'RIGHT'] as const satisfies readonly Side[]) {
          ports.led.clear(side).catch(() => undefined);
        }
      }
      monitor = Promise.all([
        // The signs say STOP from start-up until the relay guard has passed, then follow the cycle.
        signs === null
          ? Promise.resolve()
          : signs
              .stopMessage()
              .then(() => bootReset)
              .then(() => signs.run(monitorStop.signal)),
        idleMonitor.run(monitorStop.signal),
        deviceProbe.run(monitorStop.signal),
        backendProbe?.run(monitorStop.signal) ?? Promise.resolve(),
        watchman?.run(monitorStop.signal) ?? Promise.resolve(),
      ]).then(() => undefined);
      await publicApp.listen({ host: config.http.host, port: config.http.port });
      await pageApp?.listen({ host: config.http.host, port: options.pagePort ?? PAGE_PORT });
      await listenOnSocket(adminApp, socketPath);
      logger.info('listening', {
        host: config.http.host,
        port: config.http.port,
        admin: socketPath,
      });
    },

    /** 07 §4: flag, abort the cycle, relays OFF, close the servers. The LED clear is skipped on purpose. */
    async shutdown(): Promise<void> {
      if (stopped) return;
      stopped = true;
      logger.info('shutdown_started');
      stopDaily?.();
      monitorStop.abort();
      await coordinator.shutdown();
      ports.audio.stop();
      await Promise.all([
        barrier.shutdown(SHUTDOWN_RELAY_BUDGET_MS),
        signs?.stopMessage() ?? Promise.resolve(),
      ]);
      await Promise.all([
        publicApp.close(),
        adminApp.close(),
        pageApp?.close(),
        monitor,
        bootReset,
      ]);
      await rm(socketPath, { force: true });
      logger.info('shutdown_done');
      await ledger?.stop();
    },

    /** Last resort after a crash: relays OFF and nothing else. */
    emergencyRelaysOff(budgetMs: number): Promise<void> {
      return barrier.shutdown(budgetMs);
    },
  };
}

export type Service = ReturnType<typeof createService>;

/** Where each part is, for the watchman's messages. */
function placesOf(config: AppConfig): Places {
  const { left, right } = config.led;
  const [s1, s3] = config.sensors.ends;
  return {
    adam: config.adam.host,
    led: {
      ...(left === undefined ? {} : { LEFT: left.host }),
      ...(right === undefined ? {} : { RIGHT: right.host }),
    },
    kiosk: new URL(config.kiosk.url).host,
    inputs: {
      S2: config.sensors.middle,
      ...(s1 === undefined ? {} : { S1: s1 }),
      ...(s3 === undefined ? {} : { S3: s3 }),
    },
  };
}
