import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventTail } from '../../src/camera/event-tail.js';
import { FrameGrabber, type Runner } from '../../src/camera/grabber.js';
import { CameraService } from '../../src/camera/service.js';
import { JsonlLedgerWriter } from '../../src/infrastructure/ledger/jsonl-ledger-writer.js';

/** The controller's real ledger writer on one side, the camera service on the other. */
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cam-int-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(3000, 1),
]);
const runner: Runner = {
  run: (cmd, args) => {
    const last = args[args.length - 1] ?? '';
    const gst = args.find((a) => a.startsWith('location=') && a.includes('.%d.png'));
    writeFileSync(gst !== undefined ? gst.slice(9).replace('%d', '0') : last, PNG);
    return Promise.resolve({ code: 0, timedOut: false, doneEarly: false, stderr: cmd });
  },
};

describe('camera service reading the controller ledger', () => {
  it('takes pictures for cycle_phase lines written by the real writer, across a rotation', async () => {
    const dir = join(root, 'ledger');
    const writer = new JsonlLedgerWriter({ dir, maxBytes: 600, weighbridgeId: 'wb1' });
    const now = new Date();
    const service = new CameraService({
      tail: new EventTail(dir, join(root, 'camera', 'cursor.json'), () => now),
      grabber: new FrameGrabber(runner, {
        engine: 'ffmpeg',
        skipFrames: 8,
        captureTimeoutMs: 1000,
        minFrameBytes: 1000,
      }),
      now: () => now,
      weighbridgeId: 'wb1',
      spoolDir: join(root, 'camera', 'spool'),
      cameras: {
        'lf-l': { url: 'rtsp://admin:pw@172.19.22.2:554/live/ch0' },
        'rt-r': { url: 'rtsp://admin:pw@172.19.22.5:554/live/ch0' },
      },
      spoolMaxMb: 100,
      spoolMaxHours: 72,
      concurrency: 6,
      log: () => undefined,
    });
    await service.start();

    for (const [i, phase] of (['detected', 'entering', 'exiting', 'exited'] as const).entries()) {
      writer.record('cycle_started', { padding: 'x'.repeat(200) });
      writer.record('cycle_phase', { phase, cycleId: 'cyc-1', side: 'LEFT', backendId: '9001' });
      await writer.flush();
      await service.tick();
      await service.idle();
      const taken = readdirSync(join(root, 'camera', 'spool', 'cyc-1')).filter((f) =>
        f.endsWith('.png'),
      );
      expect(taken).toHaveLength(i + 1);
    }
    expect(readdirSync(dir).filter((f) => f.startsWith('events-')).length).toBeGreaterThan(0);
    await writer.stop();
  });
});
