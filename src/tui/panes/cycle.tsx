import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { age, bar, mmss, STEPS, stepOf } from '../format.js';

export function CyclePane({ status }: { status: AdminStatus | null }) {
  const cycle = status?.cycle ?? null;
  const lastAbort = status?.guards.lastAbort ?? null;
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1} width="50%">
      <Text bold>CYCLE</Text>
      {cycle === null ? (
        <Text>idle</Text>
      ) : (
        <>
          <Text>
            <Text bold>{cycle.state}</Text> {cycle.side}
            {cycle.kind === 'exit_only' ? ' (exit only)' : ''}
          </Text>
          <Text>
            {cycle.number} cycle {cycle.cycleId.slice(0, 4)}…
          </Text>
          <Text>
            elapsed {mmss(cycle.elapsedMs)}
            {cycle.deadline
              ? `  ${cycle.deadline.kind} ${mmss(cycle.deadline.remainingMs)} left`
              : ''}
          </Text>
          <Text>
            steps {bar(stepOf(cycle.state) ?? 0, STEPS.length)} {stepOf(cycle.state) ?? '-'} of{' '}
            {STEPS.length}
            {cycle.kioskAttempt > 0 ? `  kiosk try ${cycle.kioskAttempt}` : ''}
          </Text>
          {cycle.operatorRequest !== null && (
            <Text color="yellow">operator {cycle.operatorRequest} requested</Text>
          )}
        </>
      )}
      {lastAbort !== null && (
        <Text color="yellow">
          last abort {lastAbort.reason} {age(lastAbort.ageMs)} ago
        </Text>
      )}
    </Box>
  );
}
