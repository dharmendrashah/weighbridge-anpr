import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhatsAppNotifier } from '../../src/infrastructure/notify/whatsapp-notifier.js';
import {
  inWindow,
  isTimeZone,
  minutesOfDay,
  parseClock,
} from '../../src/infrastructure/local-time.js';
import { RecordingLogger } from '../fakes/fakes.js';

const options = {
  gatewayUrl: 'https://gateway.example.com/send',
  contentSid: 'HX123',
  phoneNumbers: ['+919800000000', '+919800000001'],
  timeoutMs: 1000,
};

afterEach(() => vi.unstubAllGlobals());

describe('WhatsAppNotifier', () => {
  it('posts the template with the text as variable 1', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await new WhatsAppNotifier(options, new RecordingLogger()).send(
      'WB02 · LEFT:\n  the   sign is down',
    );
    expect(result).toBe('ok');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(options.gatewayUrl);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      content_sid: 'HX123',
      phone_numbers: options.phoneNumbers,
      content_variables: { '1': 'WB02 · LEFT: the sign is down' },
    });
  });

  it('reports a refusal without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 500 })));
    const logger = new RecordingLogger();
    expect(await new WhatsAppNotifier(options, logger).send('x')).toBe('failed');
    expect(logger.find('whatsapp_rejected')?.fields).toMatchObject({ status: 500 });
  });

  it('reports a network error without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const logger = new RecordingLogger();
    expect(await new WhatsAppNotifier(options, logger).send('x')).toBe('failed');
    expect(logger.find('whatsapp_error')).toBeDefined();
  });
});

describe('local time', () => {
  it('reads the wall clock of a time zone', () => {
    const noonUtc = new Date('2026-06-01T12:30:00Z');
    expect(minutesOfDay(noonUtc, 'UTC')).toBe(12 * 60 + 30);
    expect(minutesOfDay(noonUtc, 'Asia/Muscat')).toBe(16 * 60 + 30);
    expect(minutesOfDay(new Date('2026-06-01T20:05:00Z'), 'Asia/Muscat')).toBe(5);
  });

  it('knows a window, also across midnight', () => {
    const quiet = [parseClock('00:00'), parseClock('06:00')] as const;
    expect(inWindow(parseClock('05:59'), ...quiet)).toBe(true);
    expect(inWindow(parseClock('06:00'), ...quiet)).toBe(false);
    expect(inWindow(parseClock('00:00'), ...quiet)).toBe(true);
    const night = [parseClock('22:00'), parseClock('06:00')] as const;
    expect(inWindow(parseClock('23:30'), ...night)).toBe(true);
    expect(inWindow(parseClock('12:00'), ...night)).toBe(false);
  });

  it('tells a real time zone from a wrong one', () => {
    expect(isTimeZone('Asia/Muscat')).toBe(true);
    expect(isTimeZone('Mars/Base')).toBe(false);
  });
});
