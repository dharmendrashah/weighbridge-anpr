import { Box, Text } from 'ink';
import type { AdminEvents } from '../../admin-contract/index.js';
import { wallClock } from '../format.js';

type Event = AdminEvents['events'][number];

const COLOUR = { debug: 'gray', warn: 'yellow', error: 'red' } as const;

const colourOf = (level: Event['level']) => (level === 'info' ? {} : { color: COLOUR[level] });

const compact = (fields: Event['fields']): string =>
  Object.entries(fields)
    .filter(([key]) => key !== 'event')
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' ');

export function matchesFilter(event: Event, filter: string): boolean {
  if (filter === '') return true;
  if (filter === event.level) return true;
  return `${event.event} ${compact(event.fields)}`.includes(filter);
}

export function EventsPane({
  events,
  filter,
  paused,
  rows,
  width,
}: {
  events: readonly Event[];
  filter: string;
  paused: boolean;
  rows: number;
  width: number;
}) {
  const shown = events.filter((e) => matchesFilter(e, filter)).slice(-rows);
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1}>
      <Text bold>
        EVENTS {paused ? '(paused) ' : '(live) '}filter: {filter === '' ? 'all' : filter}
      </Text>
      {shown.map((e) => (
        <Text key={e.seq} {...colourOf(e.level)} wrap="truncate-end">
          {`${wallClock(e.ts)} ${e.level.padEnd(5)} ${e.event} ${compact(e.fields)}`.slice(
            0,
            width - 4,
          )}
        </Text>
      ))}
    </Box>
  );
}
