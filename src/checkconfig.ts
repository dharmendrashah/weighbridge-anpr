import { ConfigError, loadConfig } from './infrastructure/config/load-config.js';

// Used by the installer before it starts or restarts the service. Prints the HTTP port on success.
try {
  process.stdout.write(`${loadConfig().http.port}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof ConfigError ? error.message : String(error)}\n`);
  process.exit(1);
}
