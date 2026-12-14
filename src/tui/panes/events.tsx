import { Box, Text } from 'ink';
import type { AdminEvents } from '../../admin-contract/index.js';
import { wallClock } from '../format.js';
import { eventText } from '../guidance.js';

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
  const wanted = filter.toLowerCase();
  if (wanted === event.level) return true;
  const words = `${event.event} ${compact(event.fields)} ${eventText(event) ?? ''}`;
  return words.toLowerCase().includes(wanted);
}

export function EventsPane({
  events,
  filter,
  paused,
  rows,
  width,
  line,
}: {
  events: readonly Event[];
  filter: string;
  paused: boolean;
  rows: number;
  width: number;
  /** The result of the last action, or the action in progress when `ok` is null. */
  line: { ok: boolean | null; text: string } | null;
}) {
  const shown = events.filter((e) => matchesFilter(e, filter)).slice(-rows);
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1}>
      <Box gap={2}>
        <Text bold>
          EVENTS {paused ? '(paused) ' : '(live) '}filter: {filter === '' ? 'all' : filter}
        </Text>
        {line !== null && (
          <Text color={line.ok === null ? 'yellow' : line.ok ? 'green' : 'red'} wrap="truncate-end">
            {line.text}
          </Text>
        )}
      </Box>
      {shown.map((e) => (
        <Text key={e.seq} {...colourOf(e.level)} wrap="truncate-end">
          {`${wallClock(e.ts)} ${e.level.padEnd(5)} ${eventText(e) ?? `${e.event} ${compact(e.fields)}`}`.slice(
            0,
            width - 4,
          )}
        </Text>
      ))}
    </Box>
  );
}
