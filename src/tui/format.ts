const two = (n: number): string => String(n).padStart(2, '0');

/** 198000 -> "3:18" */
export function mmss(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${two(total % 60)}`;
}

/** 3000 -> "3s", 150000 -> "2m", 7200000 -> "2h" */
export function age(ms: number | null): string {
  if (ms === null) return '-';
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s`;
  if (s < 5400) return `${Math.round(s / 60)}m`;
  return `${Math.round(s / 3600)}h`;
}

/** 262320 -> "3d 04:52" */
export function uptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days}d ${two(hours)}:${two(minutes)}`;
}

/** ISO timestamp -> local "14:32:07" */
export function wallClock(iso: string): string {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

export const STEPS = [
  'ADMITTING',
  'OPENING_ENTRY',
  'AWAITING_POSITION',
  'SENDING_TO_KIOSK',
  'AWAITING_WEIGHMENT',
  'OPENING_EXIT',
  'AWAITING_CLEAR',
] as const;

/** Step number (1-based) of a cycle state, or null for a state outside the happy path. */
export function stepOf(state: string): number | null {
  const index = STEPS.indexOf(state as (typeof STEPS)[number]);
  return index === -1 ? null : index + 1;
}

export function bar(done: number, total: number): string {
  return '▓'.repeat(done) + '░'.repeat(Math.max(0, total - done));
}
