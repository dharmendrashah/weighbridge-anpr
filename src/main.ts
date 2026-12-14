import { ConfigError, loadConfig } from './infrastructure/config/load-config.js';
import { createService } from './service.js';

const HARD_LIMIT_MS = 12_000;
const CRASH_RELAY_BUDGET_MS = 3000;

function loadOrExit() {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const service = createService(loadOrExit());
const { pino } = service;

let stopping = false;
function stop(signal: string): void {
  if (stopping) return;
  stopping = true;
  pino.info({ event: 'signal', signal }, 'signal');
  const hardLimit = setTimeout(() => {
    pino.error({ event: 'shutdown_hard_limit' }, 'shutdown_hard_limit');
    process.exit(1);
  }, HARD_LIMIT_MS);
  hardLimit.unref();
  service.shutdown().then(
    () => process.exit(0),
    (error: unknown) => {
      pino.error({ event: 'shutdown_failed', error: String(error) }, 'shutdown_failed');
      process.exit(1);
    },
  );
}

process.on('SIGTERM', () => {
  stop('SIGTERM');
});
process.on('SIGINT', () => {
  stop('SIGINT');
});

process.on('uncaughtException', (error) => {
  pino.fatal(
    { event: 'uncaught_exception', error: String(error), stack: error.stack },
    'uncaught_exception',
  );
  void service.emergencyRelaysOff(CRASH_RELAY_BUDGET_MS).finally(() => process.exit(1));
});

process.on('unhandledRejection', (reason) => {
  pino.fatal({ event: 'unhandled_rejection', error: String(reason) }, 'unhandled_rejection');
  service.coordinator.failActiveCycle();
});

service.start().catch((error: unknown) => {
  pino.fatal({ event: 'start_failed', error: String(error) }, 'start_failed');
  void service.emergencyRelaysOff(CRASH_RELAY_BUDGET_MS).finally(() => process.exit(1));
});
