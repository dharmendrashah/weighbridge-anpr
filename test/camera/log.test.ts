import { describe, expect, it } from 'vitest';
import { jsonLog } from '../../src/camera/log.js';

describe('jsonLog', () => {
  it('writes one JSON line with the time, level and event', () => {
    const lines: string[] = [];
    jsonLog(
      (l) => lines.push(l),
      () => new Date('2026-12-17T10:00:00Z'),
    )('info', 'shot_taken', { camera: 'lf-l' });
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      ts: '2026-12-17T10:00:00.000Z',
      level: 'info',
      svc: 'wb-camera',
      event: 'shot_taken',
      camera: 'lf-l',
    });
  });

  it('hides a password wherever it appears (CM-N35)', () => {
    const lines: string[] = [];
    jsonLog(
      (l) => lines.push(l),
      () => new Date(),
    )('warn', 'x', {
      nested: { url: 'rtsp://admin:s3cret@172.19.22.2:554/live/ch0' },
      text: 'could not open rtsp://admin:s3cret@172.19.22.2:554/live/ch0',
    });
    expect(lines[0]).not.toContain('s3cret');
    expect(lines[0]).toContain('admin:***@');
  });

  it('a field can never replace the event name, level or time', () => {
    const lines: string[] = [];
    jsonLog(
      (l) => lines.push(l),
      () => new Date('2026-12-17T10:00:00Z'),
    )('info', 'shot_taken', {
      event: 'exited',
      level: 'error',
      ts: 'x',
    });
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      event: 'shot_taken',
      level: 'info',
      ts: '2026-12-17T10:00:00.000Z',
    });
  });
});
