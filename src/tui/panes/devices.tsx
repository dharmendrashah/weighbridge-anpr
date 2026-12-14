import { Box, Text } from 'ink';
import type { AdminStatus } from '../../admin-contract/index.js';
import { age } from '../format.js';

type Device = AdminStatus['devices']['kiosk'];

function Result({ name, device }: { name: string; device: Device }) {
  if (device === null) return <Text dimColor>{name} –</Text>;
  return (
    <Text color={device.ok ? 'green' : 'red'}>
      {name} {device.ok ? '✓' : '✗'} {age(device.ageMs)}
    </Text>
  );
}

export function DevicesPane({ status }: { status: AdminStatus | null }) {
  const d = status?.devices;
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1} width="25%">
      <Text bold>DEVICES</Text>
      {d === undefined ? (
        <Text>-</Text>
      ) : (
        <>
          <Text>
            Barrier L {d.barrier.LEFT} R {d.barrier.RIGHT}
          </Text>
          <Box gap={1}>
            <Text>LED</Text>
            <Result name="L" device={d.led.LEFT} />
            <Result name="R" device={d.led.RIGHT} />
          </Box>
          <Box gap={1}>
            <Text>Audio</Text>
            <Result name="L" device={d.audio.LEFT} />
            <Result name="R" device={d.audio.RIGHT} />
          </Box>
          <Result name="Kiosk" device={d.kiosk} />
        </>
      )}
    </Box>
  );
}
