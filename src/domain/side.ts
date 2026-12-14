export const SIDES = ['LEFT', 'RIGHT'] as const;
export type Side = (typeof SIDES)[number];

export function opposite(side: Side): Side {
  return side === 'LEFT' ? 'RIGHT' : 'LEFT';
}
