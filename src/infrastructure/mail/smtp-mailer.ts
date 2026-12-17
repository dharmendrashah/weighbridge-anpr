import nodemailer, { type SendMailOptions } from 'nodemailer';
import type { Logger } from '../../application/ports/logger.js';
import type { Mail } from '../../checker/report.js';

export interface SmtpSettings {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
  readonly timeoutMs: number;
}

interface Transport {
  sendMail(message: SendMailOptions): Promise<unknown>;
}

/** Sends one plain-text message with a CSV attached. The password is never logged. */
export class SmtpMailer {
  constructor(
    private readonly transport: Transport,
    private readonly route: { readonly from: string; readonly to: readonly string[] },
    private readonly logger: Logger,
  ) {}

  static create(
    smtp: SmtpSettings,
    route: { readonly from: string; readonly to: readonly string[] },
    logger: Logger,
  ): SmtpMailer {
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: { user: smtp.user, pass: smtp.password },
      connectionTimeout: smtp.timeoutMs,
      greetingTimeout: smtp.timeoutMs,
      socketTimeout: smtp.timeoutMs,
    });
    return new SmtpMailer(transport, route, logger);
  }

  async send(mail: Mail): Promise<'ok' | 'failed'> {
    try {
      await this.transport.sendMail({
        from: this.route.from,
        to: [...this.route.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html === undefined ? {} : { html: mail.html }),
        attachments: [
          {
            filename: mail.attachment.name,
            content: mail.attachment.content,
            contentType: 'text/csv',
          },
        ],
      });
      return 'ok';
    } catch (error) {
      this.logger.warn('report_email_failed', { error: String(error) });
      return 'failed';
    }
  }
}
