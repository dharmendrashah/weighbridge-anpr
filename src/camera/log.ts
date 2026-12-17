import { maskSecrets } from './schema.js';

export type Log = (
  level: 'info' | 'warn' | 'error',
  event: string,
  fields?: Readonly<Record<string, unknown>>,
) => void;

/** One JSON line per event. Any password in an address is hidden, wherever it is in the line. */
export function jsonLog(write: (line: string) => void, now: () => Date): Log {
  return (level, event, fields = {}) => {
    const line = JSON.stringify({
      ...fields,
      ts: now().toISOString(),
      level,
      svc: 'wb-camera',
      event,
    });
    write(maskSecrets(line));
  };
}
