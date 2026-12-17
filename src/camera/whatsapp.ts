import type { Notify } from './watch.js';

export interface WhatsAppOptions {
  readonly gatewayUrl: string;
  readonly contentSid: string;
  readonly phoneNumbers: readonly string[];
  readonly timeoutMs: number;
}

/** The same gateway call the controller's watchman makes: one template message, the text is variable 1. */
export class WhatsAppNotify implements Notify {
  constructor(private readonly o: WhatsAppOptions) {}

  async send(text: string): Promise<'ok' | 'failed'> {
    try {
      const response = await fetch(this.o.gatewayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content_sid: this.o.contentSid,
          phone_numbers: this.o.phoneNumbers,
          content_variables: { '1': text.replace(/\s+/g, ' ').trim() },
        }),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
      return response.ok ? 'ok' : 'failed';
    } catch {
      return 'failed';
    }
  }
}
