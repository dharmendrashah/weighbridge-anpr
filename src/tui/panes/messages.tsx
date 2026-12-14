import { Box, Text } from 'ink';
import type { Layout } from '../layout.js';

const MARK = { error: ['✗', 'red'], warn: ['!', 'yellow'], info: ['i', 'cyan'] } as const;

/** What needs the operator's attention, most urgent first. Nothing is drawn when all is well. */
export function MessagesPane({ layout }: { layout: Layout }) {
  if (layout.shown.length === 0 && layout.hidden === 0) return null;
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1}>
      {layout.shown.map((note) => (
        <Text key={note.text} color={MARK[note.level][1]} wrap="truncate-end">
          {MARK[note.level][0]} {note.text}
        </Text>
      ))}
      {layout.hidden > 0 && <Text dimColor>… and {layout.hidden} more</Text>}
    </Box>
  );
}
