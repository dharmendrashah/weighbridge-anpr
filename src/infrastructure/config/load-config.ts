import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ZodError } from 'zod';
import { normaliseVehicleKey } from '../../domain/vehicle-number.js';
import { configSchema, type AppConfig } from './schema.js';

export const CONFIG_PATH = '/app/config/config.json';

export class ConfigError extends Error {}

const SECRET_KEYS = new Set([
  'anprToken',
  'token',
  'password',
  'gatewayUrl',
  'phoneNumbers',
  'contentSid',
  'cameras',
]);

function describe(error: ZodError): string {
  return error.issues
    .map((i) => {
      const path = i.path.join('.') || '(root)';
      const unknown = i.code === 'unrecognized_keys' ? ` ${i.keys.join(', ')}` : '';
      return `  ${path}: ${i.message}${unknown}`;
    })
    .join('\n');
}

/** Parses and validates raw JSON text. `baseDir` resolves relative file paths. */
export function parseConfig(text: string, baseDir: string): AppConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`config is not valid JSON: ${String(error)}`);
  }
  let config: AppConfig;
  try {
    config = configSchema.parse(raw);
  } catch (error) {
    if (error instanceof ZodError) throw new ConfigError(`invalid config:\n${describe(error)}`);
    throw error;
  }
  const normalised = config.cycle.placeholderNumbers.flatMap((n) => {
    const key = normaliseVehicleKey(n);
    return key === null ? [] : [key];
  });
  const clips = Object.fromEntries(
    Object.entries(config.audio.clips).flatMap(([name, file]) =>
      file === undefined ? [] : [[name, resolve(baseDir, file)]],
    ),
  ) as Record<string, string>;
  if (config.audio.enabled) {
    for (const [name, file] of Object.entries(clips)) {
      if (!existsSync(file)) {
        throw new ConfigError(`invalid config:\n  audio.clips.${name}: file not found: ${file}`);
      }
    }
  }
  return {
    ...config,
    audio: { ...config.audio, clips: clips as AppConfig['audio']['clips'] },
    cycle: { ...config.cycle, placeholderNumbers: normalised },
  };
}

export function loadConfig(path = CONFIG_PATH, baseDir = '/app'): AppConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`cannot read config file ${path}: ${String(error)}`);
  }
  return parseConfig(text, baseDir);
}

/** The effective config for the boot log, secrets masked. */
export function maskSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEYS.has(k) ? '***' : maskSecrets(v)]),
    );
  }
  return value;
}
