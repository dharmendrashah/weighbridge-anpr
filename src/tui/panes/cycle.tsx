import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { age, bar, mmss, STEPS, stepOf } from '../format.js';
import { abortText, CYCLE_STATE_TEXT, deadlineText, platformOf } from '../guidance.js';

/** Always the title and four lines, so the dashboard keeps its height. */
export function CyclePane({ status }: { status: AdminStatus | null }) {
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1} width="50%">
      <Text bold>CYCLE</Text>
      {status === null ? (
        <Text>-</Text>
      ) : status.cycle === null ? (
        <Idle status={status} />
      ) : (
        <Running status={status} />
      )}
    </Box>
  );
}

function Idle({ status }: { status: AdminStatus }) {
  const platform = platformOf(status);
  const abort = status.guards.lastAbort;
  return (
    <>
      <Text bold>No cycle running</Text>
      {platform.state === 'occupied' ? (
        <Text color="yellow" bold wrap="truncate-end">
          VEHICLE ON THE PLATFORM ({platform.sensors.join(' + ')} high {age(platform.sinceMs)})
        </Text>
      ) : platform.state === 'clear' ? (
        <Text color="green">Platform clear, ready for the next truck</Text>
      ) : (
        <Text color="yellow">Platform state unknown (no sensor reading)</Text>
      )}
      <Text wrap="truncate-end">
        {status.guards.cooldownRemainingMs > 0
          ? `Cooldown: next truck in ${String(Math.ceil(status.guards.cooldownRemainingMs / 1000))}s`
          : status.mode === 'HELD'
            ? 'Admissions are on hold'
            : 'Waiting for the ANPR'}
      </Text>
      <Text dimColor wrap="truncate-end">
        {abort === null
          ? ' '
          : `Last cycle stopped ${age(abort.ageMs)} ago: ${abortText(abort.reason)}`}
      </Text>
    </>
  );
}

function Running({ status }: { status: AdminStatus }) {
  const cycle = status.cycle;
  if (cycle === null) return null;
  const step = stepOf(cycle.state);
  return (
    <>
      <Text wrap="truncate-end">
        <Text bold>{cycle.state}</Text> {cycle.side}
        {cycle.kind === 'exit_only' ? ' (exit only)' : ''} · {cycle.number}
      </Text>
      <Text wrap="truncate-end">{CYCLE_STATE_TEXT[cycle.state] ?? cycle.state}</Text>
      <Text wrap="truncate-end">
        elapsed {mmss(cycle.elapsedMs)}
        {cycle.deadline
          ? ` · ${deadlineText(cycle.deadline.kind, cycle.deadline.remainingMs)}`
          : ''}
        {cycle.kioskAttempt > 0 ? ` · kiosk try ${cycle.kioskAttempt}` : ''}
      </Text>
      <Text wrap="truncate-end">
        steps {bar(step ?? 0, STEPS.length)} {step ?? '-'} of {STEPS.length}
      </Text>
    </>
  );
}
