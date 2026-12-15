export const SIDES = ['LEFT', 'RIGHT'] as const;
export type Side = (typeof SIDES)[number];

/** Index in `sensors.ends` of the end a truck from `side` drives onto: ends[0] is LEFT (S1), ends[1] is RIGHT (S3). */
export function entryEndIndex(side: Side): 0 | 1 {
  return side === 'LEFT' ? 0 : 1;
}

export function exitEndIndex(side: Side): 0 | 1 {
  return side === 'LEFT' ? 1 : 0;
}

export function opposite(side: Side): Side {
  return side === 'LEFT' ? 'RIGHT' : 'LEFT';
}
