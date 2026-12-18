import { dayMail } from './daily.js';
import { dayReport, digestLine, localDay, reportCsv, type Mail } from './report.js';
import { buildDay, parseEvents } from './visits.js';

export interface CheckerArgs {
  readonly day: string;
  readonly csv: boolean;
  readonly send: boolean;
  readonly email: boolean;
}

export interface CheckerDeps {
  readonly readText: () => Promise<string>;
  readonly now: Date;
  readonly timeZone: string;
  readonly weighbridgeId: string;
  /** Null when no gateway is configured. */
  readonly send: ((text: string) => Promise<'ok' | 'failed'>) | null;
  /** Null when `ledger.report` is not set. */
  readonly sendMail: ((mail: Mail) => Promise<'ok' | 'failed'>) | null;
  readonly print: (text: string) => void;
}

export const USAGE = 'usage: checker [--day today|yesterday|YYYY-MM-DD] [--csv] [--send] [--email]';

export function parseArgs(argv: readonly string[]): CheckerArgs {
  let day = 'today';
  let csv = false;
  let send = false;
  let email = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--csv') csv = true;
    else if (arg === '--send') send = true;
    else if (arg === '--email') email = true;
    else if (arg === '--day') {
      const value = argv[++i];
      if (value === undefined || !/^(today|yesterday|\d{4}-\d{2}-\d{2})$/.test(value)) {
        throw new Error(USAGE);
      }
      day = value;
    } else throw new Error(USAGE);
  }
  return { day, csv, send, email };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Reads the event files and reports one site day. Returns the exit code. */
export async function runChecker(args: CheckerArgs, d: CheckerDeps): Promise<number> {
  const day =
    args.day === 'today'
      ? localDay(d.now.toISOString(), d.timeZone)
      : args.day === 'yesterday'
        ? localDay(new Date(d.now.getTime() - DAY_MS).toISOString(), d.timeZone)
        : args.day;
  const { events, skipped } = parseEvents(await d.readText());
  const { visits, orphans, outages } = buildDay(events);
  const report = dayReport({
    visits,
    orphans,
    outages,
    day,
    timeZone: d.timeZone,
    weighbridgeId: d.weighbridgeId,
  });

  if (args.csv) {
    d.print(reportCsv(report));
    return 0;
  }
  const line = digestLine(report);
  d.print(line);
  if (skipped > 0) d.print(`${String(skipped)} lines in the event file could not be read.`);
  if (args.email) {
    if (d.sendMail === null) {
      d.print('cannot email: ledger.report is not set in config.json');
      return 1;
    }
    if ((await d.sendMail(await dayMail({ ...d, clock: d.now }, day))) !== 'ok') {
      d.print('the email was not sent, see the log');
      return 1;
    }
    d.print(`emailed the report for ${day}`);
  }
  if (!args.send) return 0;
  if (d.send === null) {
    d.print('cannot send: watchman.whatsapp is not set in config.json');
    return 1;
  }
  if ((await d.send(line)) === 'ok') return 0;
  d.print('the message was not accepted by the gateway');
  return 1;
}
