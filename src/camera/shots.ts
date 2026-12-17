export const PHASES = [
  'detected',
  'entering',
  'positioned',
  'weighed',
  'exiting',
  'exited',
] as const;
export type Phase = (typeof PHASES)[number];
export type Side = 'LEFT' | 'RIGHT';

export const CAMERA_NAMES = ['lf-l', 'lf-r', 'top1', 'top2', 'rt-l', 'rt-r'] as const;
export type CameraName = (typeof CAMERA_NAMES)[number];

export interface Shot {
  readonly camera: CameraName;
  /** The word in the file name. The top cameras use `top` at the `positioned` moment. */
  readonly event: string;
}

const LEFT_END: readonly CameraName[] = ['lf-l', 'lf-r'];
const RIGHT_END: readonly CameraName[] = ['rt-l', 'rt-r'];
const TOP: readonly CameraName[] = ['top1', 'top2'];

const shot =
  (event: string) =>
  (camera: CameraName): Shot => ({ camera, event });

/** Which cameras to use at each moment (19 §7). The arrival end is the end the truck drives on from. */
export function shotsFor(phase: Phase, side: Side): readonly Shot[] {
  const arrival = side === 'LEFT' ? LEFT_END : RIGHT_END;
  const leaving = side === 'LEFT' ? RIGHT_END : LEFT_END;
  switch (phase) {
    case 'detected':
    case 'entering':
      return arrival.map(shot(phase));
    case 'positioned':
      return [...LEFT_END, ...RIGHT_END].map(shot(phase)).concat(TOP.map(shot('top')));
    case 'weighed':
      return [...TOP, ...arrival].map(shot(phase));
    case 'exiting':
    case 'exited':
      return leaving.map(shot(phase));
  }
}
