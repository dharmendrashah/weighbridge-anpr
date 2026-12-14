import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { age } from '../format.js';

const LABELS = ['S1', 'S2', 'S3'];

export function SensorsPane({ status }: { status: AdminStatus | null }) {
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1} width="25%">
      <Text bold>SENSORS</Text>
      {status === null ? (
        <Text>-</Text>
      ) : (
        <>
          {LABELS.filter((label) => label in status.sensors.values).map((label) => {
            const value = status.sensors.values[label];
            const since = status.sensors.sinceChangeMs[label];
            return (
              <Text key={label} {...(value === 'unknown' ? { color: 'yellow' } : {})}>
                {label} {value === 'high' ? '● HIGH' : value === 'low' ? '○ low' : '? unknown'}
                {since !== undefined && value !== 'unknown' ? `  ${age(since)}` : ''}
              </Text>
            );
          })}
          <Text dimColor>read age {age(status.sensors.readAgeMs)}</Text>
        </>
      )}
    </Box>
  );
}
