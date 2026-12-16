import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { PinoLogger } from '../../src/infrastructure/logging/pino-logger.js';

const make = (level: string) => {
  const recorded: { event: string; fields: Record<string, unknown> }[] = [];
  const logger = new PinoLogger(
    pino({ level }, { write: () => undefined }),
    null,
    {},
    { record: (event, fields) => recorded.push({ event, fields }) },
  );
  return { logger, recorded };
};

describe('PinoLogger with an event file', () => {
  it('sends every event to the file, with the fields', () => {
    const { logger, recorded } = make('info');
    logger.info('cycle_started', { cycleId: 'c1' });
    logger.warn('weighment_refused', { why: 'x' });
    expect(recorded).toEqual([
      { event: 'cycle_started', fields: { cycleId: 'c1' } },
      { event: 'weighment_refused', fields: { why: 'x' } },
    ]);
  });

  it('still records when the log level would hide the event', () => {
    const { logger, recorded } = make('error');
    logger.info('cycle_started', { cycleId: 'c1' });
    expect(recorded).toHaveLength(1);
  });

  it('a child logger adds its fields and uses the same file', () => {
    const { logger, recorded } = make('info');
    logger.child({ side: 'LEFT' }).info('cycle_started', { cycleId: 'c1' });
    expect(recorded[0]?.fields).toEqual({ side: 'LEFT', cycleId: 'c1' });
  });

  it('does not record debug events', () => {
    const { logger, recorded } = make('debug');
    logger.debug('cycle_started');
    expect(recorded).toEqual([]);
  });
});
