import { get } from 'node:http';
import { loadConfig } from './infrastructure/config/load-config.js';

const TIMEOUT_MS = 2000;

try {
  const { port } = loadConfig().http;
  const request = get(
    { host: '127.0.0.1', port, path: '/health', timeout: TIMEOUT_MS },
    (response) => {
      response.resume();
      process.exit(response.statusCode === 200 ? 0 : 1);
    },
  );
  request.on('timeout', () => {
    request.destroy();
    process.exit(1);
  });
  request.on('error', () => process.exit(1));
} catch {
  process.exit(1);
}
