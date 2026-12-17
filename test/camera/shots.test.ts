import { describe, expect, it } from 'vitest';
import { shotsFor, type Phase } from '../../src/camera/shots.js';

const cams = (phase: Phase, side: 'LEFT' | 'RIGHT'): string[] =>
  shotsFor(phase, side).map((s) => `${s.event}:${s.camera}`);

describe('shotsFor', () => {
  it('takes the two cameras at the arrival end when a truck is detected from the left', () => {
    expect(cams('detected', 'LEFT')).toEqual(['detected:lf-l', 'detected:lf-r']);
    expect(cams('entering', 'LEFT')).toEqual(['entering:lf-l', 'entering:lf-r']);
  });

  it('mirrors the choice for a truck from the right', () => {
    expect(cams('detected', 'RIGHT')).toEqual(['detected:rt-l', 'detected:rt-r']);
    expect(cams('exited', 'RIGHT')).toEqual(['exited:lf-l', 'exited:lf-r']);
  });

  it('takes the two cameras at the exit end when leaving', () => {
    expect(cams('exiting', 'LEFT')).toEqual(['exiting:rt-l', 'exiting:rt-r']);
    expect(cams('exited', 'LEFT')).toEqual(['exited:rt-l', 'exited:rt-r']);
  });

  it('takes the four side cameras and labels the two top cameras `top` when positioned', () => {
    expect(cams('positioned', 'LEFT')).toEqual([
      'positioned:lf-l',
      'positioned:lf-r',
      'positioned:rt-l',
      'positioned:rt-r',
      'top:top1',
      'top:top2',
    ]);
  });

  it('takes the top cameras and the arrival end when weighed', () => {
    expect(cams('weighed', 'LEFT')).toEqual([
      'weighed:top1',
      'weighed:top2',
      'weighed:lf-l',
      'weighed:lf-r',
    ]);
    expect(cams('weighed', 'RIGHT')).toEqual([
      'weighed:top1',
      'weighed:top2',
      'weighed:rt-l',
      'weighed:rt-r',
    ]);
  });

  it('makes 18 shots for a full cycle from either side', () => {
    const all: Phase[] = ['detected', 'entering', 'positioned', 'weighed', 'exiting', 'exited'];
    for (const side of ['LEFT', 'RIGHT'] as const) {
      expect(all.flatMap((p) => shotsFor(p, side))).toHaveLength(18);
    }
  });
});
