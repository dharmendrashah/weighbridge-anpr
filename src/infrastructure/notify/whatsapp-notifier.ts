import type { Logger } from '../../application/ports/logger.js';
import type { Notifier } from '../../application/ports/notifier.js';

export interface WhatsAppOptions {
  readonly gatewayUrl: string;
  readonly contentSid: string;
  readonly phoneNumbers: readonly string[];
  readonly timeoutMs: number;
}

/** Posts one template message to the configured WhatsApp gateway. A template variable is one line. */
export class WhatsAppNotifier implements Notifier {
  constructor(
    private readonly o: WhatsAppOptions,
    private readonly logger: Logger,
  ) {}

  async send(text: string): Promise<'ok' | 'failed'> {
    const line = text.replace(/\s+/g, ' ').trim();
    try {
      const response = await fetch(this.o.gatewayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content_sid: this.o.contentSid,
          phone_numbers: this.o.phoneNumbers,
          content_variables: { '1': line },
        }),
        signal: AbortSignal.timeout(this.o.timeoutMs),
      });
      if (response.ok) return 'ok';
      this.logger.warn('whatsapp_rejected', { status: response.status });
      return 'failed';
    } catch (error) {
      this.logger.warn('whatsapp_error', { error: String(error) });
      return 'failed';
    }
  }
}
