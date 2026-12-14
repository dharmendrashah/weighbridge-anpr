import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { uptime } from '../format.js';

export function Header({
  status,
  problem,
  clock,
}: {
  status: AdminStatus | null;
  /** Why the last poll failed, or null when it worked. */
  problem: string | null;
  clock: string;
}) {
  const disconnected = problem !== null;
  if (status === null) {
    return (
      <Box borderStyle="single" paddingX={1}>
        <Text color={disconnected ? 'red' : 'yellow'} bold>
          {disconnected ? 'DISCONNECTED' : 'connecting'}
        </Text>
        <Text> {problem ?? 'waiting for the controller…'}</Text>
      </Box>
    );
  }
  const modeColor = status.mode === 'RUNNING' ? 'green' : 'red';
  const relaysSafe = status.adam.relaySafe;
  return (
    <Box borderStyle="single" paddingX={1} gap={2}>
      <Text bold>{status.weighbridgeId}</Text>
      <Text color={modeColor} bold>
        {status.mode}
      </Text>
      <Text color={status.adam.online ? 'green' : 'red'}>
        ADAM {status.adam.online ? '● online' : '○ offline'}
      </Text>
      {relaysSafe ? (
        <Text color="green">relays safe</Text>
      ) : (
        <Text color="red" bold>
          relays PENDING OFF {status.adam.pendingOff.join(',')}
        </Text>
      )}
      <Text>uptime {uptime(status.uptimeS)}</Text>
      <Text>{clock}</Text>
      {disconnected && (
        <Text color="red" bold inverse>
          {' DISCONNECTED '}
        </Text>
      )}
    </Box>
  );
}
