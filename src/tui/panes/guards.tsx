import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { mmss } from '../format.js';

export function GuardsPane({ status }: { status: AdminStatus | null }) {
  if (status === null) {
    return (
      <Box borderStyle="single" paddingX={1}>
        <Text bold>GUARDS</Text>
      </Box>
    );
  }
  const { guards } = status;
  const recent = guards.recent.map((r) => `${r.number} (${mmss(r.remainingMs)} left)`).join(', ');
  return (
    <Box borderStyle="single" paddingX={1} gap={2}>
      <Text bold>GUARDS</Text>
      <Text>cooldown {Math.ceil(guards.cooldownRemainingMs / 1000)}s</Text>
      <Text>recent: {recent === '' ? 'none' : recent}</Text>
      <Text>
        late-pass:{' '}
        {guards.lateWindow
          ? `${guards.lateWindow.number} (${mmss(guards.lateWindow.remainingMs)} left)`
          : 'none'}
      </Text>
    </Box>
  );
}
