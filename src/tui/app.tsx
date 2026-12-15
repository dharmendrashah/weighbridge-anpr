import { Box, Text, useApp, useInput } from 'ink';
import { useEffect, useState } from 'react';
import type { AdminCycleRecord, AdminSide, AdminStatus } from '../admin-contract/index.js';
import { ACTION_KEYS, HELP, READ_KEYS, skipTarget } from './actions/keys.js';
import { Confirm, Overlay, PickSide, TextPrompt, YesNo } from './actions/dialogs.js';
import { ApiError, Disconnected, type AdminApi } from './api-client.js';
import { mmss } from './format.js';
import { abortText, attention } from './guidance.js';
import { layoutFor } from './layout.js';
import { CyclePane } from './panes/cycle.js';
import { DevicesPane } from './panes/devices.js';
import { EventsPane } from './panes/events.js';
import { GuardsPane } from './panes/guards.js';
import { Header } from './panes/header.js';
import { MessagesPane } from './panes/messages.js';
import { PerformancePane } from './panes/performance.js';
import { SensorsPane } from './panes/sensors.js';
import { useEvents, usePoll } from './use-poll.js';

export const MIN_COLUMNS = 100;
export const MIN_ROWS = 30;
const FORCE_WORD = 'FORCE';

export interface AppProps {
  readonly api: AdminApi;
  readonly readonly: boolean;
  readonly size: { readonly columns: number; readonly rows: number };
  /** Poll intervals. Tests make them short. */
  readonly pollMs?: { readonly status: number; readonly stats: number; readonly events: number };
}

interface Plan {
  /** The question, and `label` names the action in the result line. */
  readonly title: string;
  readonly label: string;
  readonly danger?: boolean;
  readonly run: () => Promise<string>;
}

type Dialog =
  | { kind: 'none' }
  | { kind: 'confirm'; title: string; danger: boolean; onYes: () => void }
  | { kind: 'typed'; plan: Plan }
  | { kind: 'side'; title: string; onPick: (side: AdminSide) => void }
  | { kind: 'led'; side: AdminSide }
  | { kind: 'lateWindow' }
  | { kind: 'filter' }
  | { kind: 'help' }
  | { kind: 'cycles' }
  | { kind: 'busy'; title: string };

const MESSAGES: Record<string, string> = {
  stale_cycle: 'the cycle has changed, look again',
  no_active_cycle: 'there is no active cycle',
  not_allowed_in_state: 'not allowed in this cycle state',
  admitting: 'the cycle is still admitting, try again in a moment',
  stale_entry: 'that plate is no longer in the list, look again',
  no_waiting: 'nobody is waiting',
  middle_high: 'S2 reads HIGH: a truck may be on the platform',
  shutting_down: 'the controller is shutting down',
  invalid_request: 'the controller refused the request',
  version_mismatch: 'this TUI and the controller have different versions',
  bad_response: 'unexpected answer from the controller',
  internal: 'internal error in the controller',
};

function describe(error: unknown): string {
  if (error instanceof ApiError) return MESSAGES[error.code] ?? error.code;
  if (error instanceof Disconnected) return 'the controller is not reachable';
  return String(error);
}

const localTime = (): string => new Date().toTimeString().slice(0, 8);

export function App({ api, readonly, size, pollMs }: AppProps) {
  const { exit } = useApp();
  const every = pollMs ?? { status: 500, stats: 2000, events: 500 };

  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState('');
  const [clock, setClock] = useState(localTime);

  const status = usePoll(() => api.status(), every.status);
  const stats = usePoll(() => api.stats(), every.stats);
  const live = useEvents(api, every.events, paused);

  useEffect(() => {
    const timer = setInterval(() => {
      setClock(localTime());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  const snapshot: AdminStatus | null = status.data;
  const tooSmall = size.columns < MIN_COLUMNS || size.rows < MIN_ROWS;
  const close = (): void => {
    setDialog({ kind: 'none' });
  };

  const execute = (plan: Plan): void => {
    setDialog({ kind: 'busy', title: plan.label });
    plan.run().then(
      (text) => {
        setNotice({ ok: true, text: `${plan.label}: ${text}` });
        close();
      },
      (error: unknown) => {
        setNotice({ ok: false, text: `${plan.label}: ${describe(error)}` });
        close();
      },
    );
  };

  const ask = (plan: Plan, typed = false): void => {
    setNotice(null);
    setDialog(
      typed
        ? { kind: 'typed', plan }
        : {
            kind: 'confirm',
            title: plan.title,
            danger: plan.danger === true,
            onYes: () => {
              execute(plan);
            },
          },
    );
  };

  const start = (key: string): void => {
    const cycle = snapshot?.cycle ?? null;
    switch (key) {
      case 'l':
      case 'r': {
        const side: AdminSide = key === 'l' ? 'LEFT' : 'RIGHT';
        ask({
          title: `Open the ${side} barrier`,
          label: `Open ${side}`,
          run: async () => `pulse ${await api.openBarrier(side)}`,
        });
        return;
      }
      case 'b':
        ask({
          title: 'Open both barriers',
          label: 'Open both',
          run: async () => {
            const r = await api.openBoth();
            return `left ${r.left}, right ${r.right}`;
          },
        });
        return;
      case 'x':
        if (cycle === null) return;
        ask({
          title: `Reset cycle ${cycle.number} (${cycle.cycleId.slice(0, 4)}…)`,
          label: 'Reset cycle',
          run: async () => {
            await api.resetCycle(cycle.cycleId);
            return 'done';
          },
        });
        return;
      case 'f':
        if (cycle === null) return;
        ask(
          {
            title: `FORCE FINISH ${cycle.number}: the truck leaves unweighed. Type ${FORCE_WORD}`,
            label: 'Force finish',
            danger: true,
            run: async () => {
              await api.forceFinish(cycle.cycleId);
              return 'done';
            },
          },
          true,
        );
        return;
      case 'o': {
        const target = snapshot === null ? null : skipTarget(snapshot);
        if (target === null) return;
        ask({
          title: `Skip ${target.plate} (${target.side}): stop it and refuse it for a minute`,
          label: 'Skip',
          run: async () => {
            await api.skip(target.plate, target.side);
            return 'done';
          },
        });
        return;
      }
      case 'n': {
        const next = snapshot?.queue?.waiting[0];
        if (next === undefined) return;
        const middleHigh = snapshot?.sensors.values.S2 === 'high';
        ask(
          {
            title: middleHigh
              ? `S2 is HIGH: a truck may be on the platform. Call ${next.plate} anyway? Type ${FORCE_WORD}`
              : `Call ${next.plate} (${next.side}) now, without waiting`,
            label: 'Call next',
            danger: middleHigh,
            run: async () => {
              await api.callNext(middleHigh);
              return `${next.plate} called`;
            },
          },
          middleHigh,
        );
        return;
      }
      case 'e':
        ask({
          title: 'EMERGENCY: hold admissions, reset the cycle, open BOTH barriers',
          label: 'Emergency',
          danger: true,
          run: async () => {
            const r = await api.emergency();
            return `held, cycle ${r.cycleReset ? 'reset' : 'none'}, left ${r.left}, right ${r.right}`;
          },
        });
        return;
      case 'h': {
        const held = snapshot?.mode === 'HELD';
        ask({
          title: held ? 'Resume admissions' : 'Hold admissions (ANPR gets 409)',
          label: held ? 'Resume' : 'Hold',
          run: async () => `mode ${await api.hold(!held)}`,
        });
        return;
      }
      case 'k':
        ask({
          title: 'Force both relays OFF',
          label: 'Relays OFF',
          run: async () => `pending ${(await api.relaysOff()).join(',') || 'none'}`,
        });
        return;
      case 'g':
        setNotice(null);
        setDialog({
          kind: 'confirm',
          title: 'Clear the cooldown and the recent-vehicle list',
          danger: false,
          onYes: () => {
            setDialog({ kind: 'lateWindow' });
          },
        });
        return;
      case 't':
        setNotice(null);
        setDialog({
          kind: 'side',
          title: 'LED sign: which side?',
          onPick: (side) => {
            setDialog({ kind: 'led', side });
          },
        });
        return;
      case 's':
        setNotice(null);
        setDialog({
          kind: 'side',
          title: 'Play the speaker prompt: which side?',
          onPick: (side) => {
            execute({
              title: `Speaker ${side}`,
              label: `Speaker ${side}`,
              run: async () => {
                await api.audio(side);
                return 'played';
              },
            });
          },
        });
        return;
    }
  };

  // A dialog the operator cannot see must not wait for a key.
  useEffect(() => {
    if (tooSmall) setDialog({ kind: 'none' });
  }, [tooSmall]);

  useInput(
    (input, key) => {
      const letter = input.toLowerCase();
      if (letter === 'q') exit();
      else if (tooSmall) return;
      else if (letter === '?') setDialog({ kind: 'help' });
      else if (letter === '/') setDialog({ kind: 'filter' });
      else if (letter === 'p') setPaused((p) => !p);
      else if (key.return) setDialog({ kind: 'cycles' });
      else {
        const def = ACTION_KEYS.find((k) => k.key === letter);
        if (def === undefined) return;
        if (readonly) {
          setNotice({ ok: false, text: 'read-only mode' });
          return;
        }
        if (snapshot === null || !def.allowed(snapshot)) {
          setNotice({ ok: false, text: `${def.label}: not available now` });
          return;
        }
        start(def.key);
      }
    },
    { isActive: dialog.kind === 'none' },
  );

  if (tooSmall) {
    return (
      <Text color="yellow">
        terminal too small: {size.columns}x{size.rows}, need {MIN_COLUMNS}x{MIN_ROWS}
      </Text>
    );
  }

  const problem = status.error === null ? null : describe(status.error);
  const layout = layoutFor(size.rows, snapshot === null ? [] : attention(snapshot, problem));
  const overlay = dialog.kind === 'help' || dialog.kind === 'cycles';
  // The terminal has a fixed height and Ink cannot erase rows that scrolled off it, so a dialog
  // takes the place of the events and the key list, and help and the cycle list take the screen.
  const bottom = dialog.kind === 'none' || dialog.kind === 'busy';
  const line: { ok: boolean | null; text: string } | null =
    dialog.kind === 'busy'
      ? { ok: null, text: `${dialog.title} …` }
      : dialog.kind === 'none' && notice !== null
        ? notice
        : null;

  if (overlay) {
    return (
      <Box flexDirection="column" width={size.columns}>
        {renderDialog()}
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={size.columns}>
      <Header status={snapshot} problem={problem} clock={clock} />
      <Box>
        <CyclePane status={snapshot} />
        <SensorsPane status={snapshot} />
        <DevicesPane status={snapshot} />
      </Box>
      <GuardsPane status={snapshot} />
      <PerformancePane stats={stats.data} compact={layout.compactPerformance} />
      <MessagesPane layout={layout} />
      {bottom ? (
        <>
          <EventsPane
            events={live.events}
            filter={filter}
            paused={paused}
            rows={layout.eventRows}
            width={size.columns}
            line={line}
          />
          <Box flexWrap="wrap" columnGap={1} borderStyle="single" paddingX={1}>
            {ACTION_KEYS.map((def) => {
              const enabled = !readonly && snapshot !== null && def.allowed(snapshot);
              return (
                <Text
                  key={def.key}
                  dimColor={!enabled}
                  {...(def.key === 'e' && enabled ? { color: 'red' } : {})}
                >
                  [{def.key.toUpperCase()}]{def.label}
                </Text>
              );
            })}
            {READ_KEYS.map((def) => (
              <Text key={def.key}>
                [{def.key.length === 1 ? def.key.toUpperCase() : def.key}]{def.label}
              </Text>
            ))}
            {readonly && <Text color="yellow">READ-ONLY</Text>}
          </Box>
        </>
      ) : (
        renderDialog()
      )}
    </Box>
  );

  function renderDialog() {
    switch (dialog.kind) {
      case 'none':
        return null;
      case 'busy':
        return null;
      case 'confirm':
        return (
          <Confirm
            title={dialog.title}
            danger={dialog.danger}
            onYes={dialog.onYes}
            onCancel={close}
          />
        );
      case 'typed':
        return (
          <TextPrompt
            title={dialog.plan.title}
            hint="Enter to confirm, Esc cancels"
            danger
            accept={(text) => text === FORCE_WORD}
            onSubmit={() => {
              execute(dialog.plan);
            }}
            onCancel={close}
          />
        );
      case 'side':
        return <PickSide title={dialog.title} onPick={dialog.onPick} onCancel={close} />;
      case 'led':
        return (
          <TextPrompt
            title={`LED ${dialog.side}: text (max 20 characters, empty clears)`}
            hint="Enter sends, Esc cancels"
            onSubmit={(text) => {
              execute({
                title: `LED ${dialog.side}`,
                label: `LED ${dialog.side}`,
                run: async () => {
                  await api.led(dialog.side, text.trim().slice(0, 20));
                  return text.trim() === '' ? 'cleared' : 'written';
                },
              });
            }}
            onCancel={close}
          />
        );
      case 'lateWindow':
        return (
          <YesNo
            title="Reset the cooldown and the recent list. Also forget the late-pass memory? (it is a trapped truck's automatic way out)"
            onAnswer={(lateWindow) => {
              execute({
                title: 'Reset guards',
                label: 'Reset guards',
                run: async () => {
                  await api.resetGuards({ cooldown: true, recent: true, lateWindow });
                  return lateWindow
                    ? 'cooldown, recent and late-pass cleared'
                    : 'cooldown and recent cleared';
                },
              });
            }}
            onCancel={close}
          />
        );
      case 'filter':
        return (
          <TextPrompt
            title="Filter events: a level (debug, info, warn, error), a cycle id or any text"
            hint="Enter applies, empty clears, Esc cancels"
            onSubmit={(text) => {
              setFilter(text.trim());
              close();
            }}
            onCancel={close}
          />
        );
      case 'help':
        return <Overlay title="HELP" lines={HELP} onClose={close} />;
      case 'cycles':
        return (
          <Overlay
            title="LAST CYCLES"
            lines={cycleLines(stats.data?.last ?? [], Math.floor((size.rows - 4) / 2))}
            onClose={close}
          />
        );
    }
  }
}

/** A long line wraps, so at most `fit` records are listed to stay on the screen. */
function cycleLines(records: readonly AdminCycleRecord[], fit: number): string[] {
  if (records.length === 0) return ['no cycles since the controller started'];
  return records.slice(-Math.min(10, fit)).map((r) => {
    const phases = Object.entries(r.phases)
      .map(([name, ms]) => `${name} ${mmss(ms)}`)
      .join(' ');
    const outcome = r.outcome === 'completed' ? '✓' : `✗ ${abortText(r.reason ?? '')}`;
    return `${r.number} ${r.side} ${mmss(r.totalMs)} ${outcome}${r.forced ? ' forced' : ''}  ${phases}`;
  });
}
