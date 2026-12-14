import { createInterface } from 'node:readline/promises';
import { render } from 'ink';
import { useEffect, useState } from 'react';
import { OPERATOR_PATTERN } from '../admin-contract/index.js';
import { AdminClient } from './api-client.js';
import { App } from './app.js';

const USAGE = 'usage: wb-tui [--readonly] [--operator <name>] [--socket <path>]';

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

/** Reads lines until one is a valid name. `undefined` when the input ends (Ctrl+D). */
async function askOperator(): Promise<string | undefined> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write('Operator name: ');
    // An iterator, not rl.question(): lines that arrive together (a paste) must not be dropped
    for await (const line of rl) {
      const name = line.trim();
      if (OPERATOR_PATTERN.test(name)) return name;
      process.stdout.write('1-32 characters: letters, digits, space . _ -\nOperator name: ');
    }
    return undefined;
  } finally {
    rl.close();
    // rl.close() pauses stdin, and Ink then never sees a key
    process.stdin.resume();
  }
}

function Root({ api, readonly }: { api: AdminClient; readonly: boolean }) {
  const [size, setSize] = useState({ columns: process.stdout.columns, rows: process.stdout.rows });
  useEffect(() => {
    const onResize = (): void => {
      setSize({ columns: process.stdout.columns, rows: process.stdout.rows });
    };
    process.stdout.on('resize', onResize);
    return () => {
      process.stdout.off('resize', onResize);
    };
  }, []);
  return <App api={api} readonly={readonly} size={size} />;
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
if (!process.stdin.isTTY) {
  process.stderr.write('wb-tui needs a terminal (use docker compose exec -it)\n');
  process.exit(2);
}

const operator = option(args, '--operator') ?? (await askOperator());
if (operator === undefined) process.exit(130);
if (!OPERATOR_PATTERN.test(operator)) {
  process.stderr.write(`bad operator name\n${USAGE}\n`);
  process.exit(2);
}
const socket = option(args, '--socket');
const api = socket === undefined ? new AdminClient(operator) : new AdminClient(operator, socket);

const instance = render(<Root api={api} readonly={args.includes('--readonly')} />);
await instance.waitUntilExit();
