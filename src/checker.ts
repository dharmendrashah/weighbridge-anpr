import { pino } from 'pino';
import { loadConfig } from './infrastructure/config/load-config.js';
import { readLedger } from './infrastructure/ledger/read-ledger.js';
import { PinoLogger } from './infrastructure/logging/pino-logger.js';
import { WhatsAppNotifier } from './infrastructure/notify/whatsapp-notifier.js';
import { SmtpMailer } from './infrastructure/mail/smtp-mailer.js';
import { parseArgs, runChecker } from './checker/run.js';

/** Reports on the event file: `node dist/checker.js [--day ...] [--csv] [--send]`. Run by `wb-controller report`. */
try {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const whatsapp = config.watchman.whatsapp;
  const logger = new PinoLogger(pino({ level: 'warn' }, process.stderr));
  const report = config.ledger.report;
  const mailer =
    report === null
      ? null
      : SmtpMailer.create(report.smtp, { from: report.from, to: report.to }, logger);
  const notifier = whatsapp === null ? null : new WhatsAppNotifier(whatsapp, logger);
  process.exitCode = await runChecker(args, {
    readText: () => readLedger(config.ledger.path),
    now: new Date(),
    timeZone: config.ledger.timeZone,
    weighbridgeId: config.weighbridgeId,
    send: notifier === null ? null : (text) => notifier.send(text),
    sendMail: mailer === null ? null : (mail) => mailer.send(mail),
    print: (text) => {
      console.log(text);
    },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
