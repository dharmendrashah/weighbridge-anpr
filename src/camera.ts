import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { EventTail } from './camera/event-tail.js';
import { FrameGrabber } from './camera/grabber.js';
import { jsonLog } from './camera/log.js';
import { SpawnRunner } from './camera/runner.js';
import { maskSecrets, readCameraSettings, type CameraSettings } from './camera/schema.js';
import { CameraService } from './camera/service.js';

/** The cycle camera service (19). It has its own process so a fault here never reaches the controller. */
const CONFIG_PATH = '/app/config/config.json';
const ROOT = '/app/camera';
const RECHECK_MS = 30_000;
const TICK_MS = 1000;

const log = jsonLog(
  (line) => {
    console.log(line);
  },
  () => new Date(),
);
const state = { stopping: false };
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    state.stopping = true;
  });
}

function readSettings(): ReturnType<typeof readCameraSettings> {
  try {
    return readCameraSettings(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')));
  } catch (error) {
    return { kind: 'error', message: maskSecrets(`cannot read ${CONFIG_PATH}: ${String(error)}`) };
  }
}

async function serve(config: CameraSettings): Promise<void> {
  const service = new CameraService({
    tail: new EventTail(config.ledgerPath, `${ROOT}/cursor.json`, () => new Date()),
    grabber: new FrameGrabber(new SpawnRunner(), config),
    now: () => new Date(),
    spoolDir: `${ROOT}/spool`,
    cameras: config.cameras,
    spoolMaxMb: config.spoolMaxMb,
    spoolMaxHours: config.spoolMaxHours,
    concurrency: 6,
    log,
  });
  await service.start();
  log('info', 'camera_started', { engine: config.engine, cameras: Object.keys(config.cameras) });
  while (!state.stopping) {
    try {
      await service.tick();
      await service.idle();
    } catch (error) {
      log('error', 'camera_error', { error: maskSecrets(String(error)) });
    }
    await sleep(TICK_MS);
  }
  await service.idle();
}

let said = '';
while (!state.stopping) {
  const settings = readSettings();
  if (settings.kind === 'on') {
    said = '';
    await serve(settings.config);
  } else {
    const message = settings.kind === 'off' ? 'cameras are off' : settings.message;
    if (message !== said) {
      said = message;
      log(settings.kind === 'off' ? 'info' : 'error', 'camera_idle', { reason: message });
    }
    await sleep(RECHECK_MS);
  }
}
