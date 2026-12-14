import { Box, Text } from 'ink';
import type { AdminStats } from '../../admin-contract/index.js';
import { mmss } from '../format.js';

const PHASES = ['position', 'weighment', 'clear'] as const;

export function PerformancePane({
  stats,
  compact,
}: {
  stats: AdminStats | null;
  /** Drops the list of the last cycles on a short terminal. */
  compact: boolean;
}) {
  if (stats === null) {
    return (
      <Box borderStyle="single" paddingX={1}>
        <Text bold>PERFORMANCE</Text>
        <Text> -</Text>
      </Box>
    );
  }
  const { cycles, timings } = stats;
  const reasons = Object.entries(cycles.byReason)
    .map(([reason, count]) => `${reason} ${count}`)
    .join(', ');
  const avg = (key: string): string => {
    const t = timings[key];
    return t ? mmss(t.avgMs) : '-';
  };
  const http = Object.entries(stats.http)
    .map(([key, count]) => `${key.split(' ').pop() ?? key}×${count}`)
    .join(' ');
  return (
    <Box flexDirection="column" borderStyle="single" paddingX={1}>
      <Text bold>PERFORMANCE (since process start)</Text>
      <Text>
        cycles {cycles.total} ✓ {cycles.completed} ✗ {cycles.aborted}
        {reasons === '' ? '' : ` (${reasons})`}
        {cycles.forced > 0 ? ` forced ${cycles.forced}` : ''}
        {http === '' ? '' : `  replies ${http}`}
      </Text>
      <Text>
        avg total {avg('total')} │ {PHASES.map((p) => `${p} ${avg(p)}`).join(' │ ')} │ p95 total{' '}
        {timings.total ? mmss(timings.total.p95Ms) : '-'}
      </Text>
      {!compact && (
        <Text>
          last 10:{' '}
          {stats.last
            .slice(-10)
            .map((r) => `${mmss(r.totalMs)}${r.outcome === 'completed' ? '✓' : '✗'}`)
            .join(' ') || '-'}
        </Text>
      )}
    </Box>
  );
}
