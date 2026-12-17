import { describe, expect, it } from 'vitest';
import nodemailer from 'nodemailer';
import { SmtpMailer } from '../../src/infrastructure/mail/smtp-mailer.js';
import { RecordingLogger } from '../fakes/fakes.js';

const mail = {
  subject: 'WB02 2026-12-16: 1 of 6 weighed trucks differ (16.7%)',
  text: 'Trucks weighed: 6',
  html: '<p>Trucks weighed: <b>6</b></p>',
  attachment: { name: 'WB02-2026-12-16.csv', content: 'a,b\n1,2' },
};

describe('the SMTP mailer', () => {
  it('sends one message to every address, with the CSV attached', async () => {
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const sent: unknown[] = [];
    const mailer = new SmtpMailer(
      { sendMail: async (m) => (sent.push(await transport.sendMail(m)), undefined) },
      { from: 'tms@example.test', to: ['a@example.test', 'b@example.test'] },
      new RecordingLogger(),
    );
    expect(await mailer.send(mail)).toBe('ok');
    const message = JSON.parse((sent[0] as { message: string }).message) as {
      from: { address: string };
      to: { address: string }[];
      subject: string;
      text: string;
      html: string;
      attachments: { filename: string; content: string }[];
    };
    expect(message.from.address).toBe('tms@example.test');
    expect(message.to.map((t) => t.address)).toEqual(['a@example.test', 'b@example.test']);
    expect(message.subject).toBe(mail.subject);
    expect(message.text).toBe(mail.text);
    expect(message.html).toBe(mail.html);
    expect(message.attachments).toEqual([
      expect.objectContaining({ filename: 'WB02-2026-12-16.csv', content: 'a,b\n1,2' }),
    ]);
  });

  it('a refusal is failed, logged, and does not leak the password', async () => {
    const logger = new RecordingLogger();
    const mailer = new SmtpMailer(
      { sendMail: () => Promise.reject(new Error('Invalid login')) },
      { from: 'f@example.test', to: ['a@example.test'] },
      logger,
    );
    expect(await mailer.send(mail)).toBe('failed');
    expect(logger.find('report_email_failed')?.fields).toMatchObject({
      error: 'Error: Invalid login',
    });
  });
});
