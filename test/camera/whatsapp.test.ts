import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WhatsAppNotify } from '../../src/camera/whatsapp.js';

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const start = (status: number, seen: { body: string }[], delayMs = 0): Promise<string> =>
  new Promise((resolve) => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += String(d)));
      req.on('end', () => {
        seen.push({ body });
        setTimeout(() => res.writeHead(status).end('{}'), delayMs);
      });
    }).listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((server?.address() as { port: number }).port)}/send`);
    });
  });

const o = (
  gatewayUrl: string,
  timeoutMs = 2000,
): ConstructorParameters<typeof WhatsAppNotify>[0] => ({
  gatewayUrl,
  contentSid: 'HX123',
  phoneNumbers: ['+96800000000'],
  timeoutMs,
});

describe('WhatsAppNotify', () => {
  it('posts one template message with the text as variable 1, on one line', async () => {
    const seen: { body: string }[] = [];
    const url = await start(200, seen);
    expect(await new WhatsAppNotify(o(url)).send('CHECK: a\n  b')).toBe('ok');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({
      content_sid: 'HX123',
      phone_numbers: ['+96800000000'],
      content_variables: { '1': 'CHECK: a b' },
    });
  });

  it('says failed on a refusal, an unreachable gateway and a slow gateway', async () => {
    const url = await start(500, []);
    expect(await new WhatsAppNotify(o(url)).send('x')).toBe('failed');
    server?.close();
    expect(await new WhatsAppNotify(o(url)).send('x')).toBe('failed');
    const slow = await start(200, [], 1000);
    expect(await new WhatsAppNotify(o(slow, 200)).send('x')).toBe('failed');
  });
});
