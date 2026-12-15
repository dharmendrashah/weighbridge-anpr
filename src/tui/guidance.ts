import type { AdminEvents, AdminStatus } from '../admin-contract/index.js';
import { age, mmss } from './format.js';

/**
 * Plain words for what the controller reports, and what to do about it.
 * Every sentence here is shown on one line of a 100 column terminal.
 */

export type Level = 'error' | 'warn' | 'info';
export interface Note {
  readonly level: Level;
  readonly text: string;
}

export type Platform =
  | { readonly state: 'occupied'; readonly sensors: readonly string[]; readonly sinceMs: number }
  | { readonly state: 'clear' }
  | { readonly state: 'unknown' };

/** Same rule as the controller: any sensor high means a vehicle is there. */
export function platformOf(status: AdminStatus): Platform {
  const entries = Object.entries(status.sensors.values);
  const high = entries.filter(([, value]) => value === 'high').map(([label]) => label);
  if (high.length > 0) {
    const since = high.map((label) => status.sensors.sinceChangeMs[label] ?? 0);
    return { state: 'occupied', sensors: high.sort(), sinceMs: Math.max(...since) };
  }
  if (entries.length > 0 && entries.every(([, value]) => value === 'low'))
    return { state: 'clear' };
  return { state: 'unknown' };
}

export const CYCLE_STATE_TEXT: Record<string, string> = {
  ADMITTING: 'Checking the truck can enter',
  OPENING_ENTRY: 'Opening the entry barrier',
  AWAITING_POSITION: 'Waiting for the truck to stop',
  SENDING_TO_KIOSK: 'Sending the truck to the kiosk',
  AWAITING_WEIGHMENT: 'Waiting for the weighment',
  OPENING_EXIT: 'Opening the exit barrier',
  AWAITING_CLEAR: 'Waiting for the truck to leave',
  COMPLETED: 'Finished',
  ABORTED: 'Stopped',
};

export const DEADLINE_TEXT: Record<string, string> = {
  position: 'to stop',
  weighment: 'to weigh',
  clear: 'to leave',
};

export const ABORT_TEXT: Record<string, string> = {
  entry_barrier_fault: 'the entry barrier did not open',
  position_timeout: 'the truck did not stop in time',
  vehicle_left: 'the truck left before weighing',
  kiosk_unreachable: 'the kiosk could not be reached',
  weighment_failed: 'the kiosk reported a failed weighment',
  weighment_timeout: 'the weighment took too long',
  exit_barrier_fault: 'the exit barrier did not open',
  internal_error: 'internal error, see the events',
  shutdown: 'the controller was stopped',
  operator_reset: 'an operator reset it',
};

export const REJECT_TEXT: Record<string, string> = {
  admitting: 'another request is still being checked',
  busy: 'a cycle is already running',
  side_mismatch: 'a cycle is running on the other side',
  relay_unsafe: 'a barrier relay may still be ON',
  cooldown: 'the cooldown after the last cycle has not ended',
  recent: 'this truck was weighed a moment ago',
  pad_occupied: 'a sensor still reads a vehicle on the platform',
  sensors_unknown: 'the sensors cannot be read',
  held: 'admissions are on hold',
  bridge_busy: 'the bridge is still in use',
  handover: 'the last truck is still driving off',
  side_change: 'the last truck must clear before one from the other side',
  middle_high: 'S2 reads a vehicle on the platform',
  exit_end_high: 'a truck is on the exit end',
  sensors_unreadable: 'the sensors cannot be read',
  waiting_turn: 'another truck is first in line',
};

export const abortText = (reason: string): string => ABORT_TEXT[reason] ?? reason;

/** A stuck-looking end sensor is only worth a note after this long. */
const SUSPECT_NOTE_S = 300;

/** What the operator should look at first, most urgent first. */
export function attention(status: AdminStatus, problem: string | null): Note[] {
  const notes: Note[] = [];
  const add = (level: Level, text: string): void => {
    notes.push({ level, text });
  };

  if (problem !== null) {
    add('error', `Lost contact with the controller: what is shown is the last data received.`);
  }
  if (status.mode === 'SHUTTING_DOWN') add('error', 'The controller is shutting down.');
  if (!status.adam.online) {
    add(
      'error',
      'ADAM unreachable: check its power and network cable. Sensors and barriers are down.',
    );
  }
  if (!status.adam.relaySafe) {
    add(
      'error',
      `A barrier relay may still be ON (${status.adam.pendingOff.join(', ')}). New trucks are refused. Press K to force it OFF.`,
    );
  }
  for (const sensor of status.sensors.faulty) {
    add(
      'error',
      `${sensor} is being IGNORED: it stayed HIGH with no truck. Booms must stay OFF. Repair the sensor.`,
    );
  }
  for (const s of status.sensors.suspect.filter((x) => x.highForS >= SUSPECT_NOTE_S)) {
    add(
      'warn',
      `${s.sensor} has read HIGH for ${age(s.highForS * 1000)} with no truck: check or clean it.`,
    );
  }
  for (const p of status.watchman) {
    if (p.kind === 'adam' || p.kind === 'end_stuck') continue;
    add(p.level === 'stop' ? 'error' : 'warn', p.message);
  }
  if (status.mode === 'HELD')
    add('warn', 'Admissions are on HOLD: the ANPR is refused. Press H to resume.');

  const queue = status.queue;
  if (queue !== null) {
    if (queue.alerts.includes('bridge_not_clearing')) {
      add(
        'error',
        'The bridge is not clearing: the last truck has not left. Look at the platform.',
      );
    }
    if (queue.alerts.includes('check_weight')) {
      add('warn', 'CHECK THE WEIGHT: the truck left the bridge before the weighment was in.');
    }
    if (queue.stalled !== null) {
      add(
        'error',
        `The line is stuck (${REJECT_TEXT[queue.stalled.cause] ?? queue.stalled.cause}). Press N to call the first truck or O to skip it.`,
      );
    } else if (queue.waiting.length > 0 && queue.blocked !== null && status.cycle === null) {
      add(
        'info',
        `${queue.waiting[0]?.plate ?? 'The first truck'} is waiting: ${REJECT_TEXT[queue.blocked.reason] ?? queue.blocked.reason}.`,
      );
    }
  }

  const platform = platformOf(status);
  if (status.cycle === null && status.adam.online) {
    if (platform.state === 'occupied') {
      const where = platform.sensors.join(' + ');
      if (platform.sinceMs > 120_000) {
        add(
          'warn',
          `${where} has read HIGH for ${age(platform.sinceMs)} with no cycle. If the platform is empty, check or clean the sensor.`,
        );
      } else {
        add('warn', `Vehicle on the platform (${where}): new trucks are refused until it leaves.`);
      }
    } else if (platform.state === 'unknown') {
      add('warn', 'No sensor reading: check the ADAM input wiring and power.');
    }
  }
  const readAge = status.sensors.readAgeMs;
  if (status.adam.online && readAge !== null && readAge > 30_000) {
    add('warn', `Sensor readings are ${age(readAge)} old: the ADAM is slow or the link is flaky.`);
  }

  const cycle = status.cycle;
  if (cycle?.operatorRequest) {
    add('info', `Operator ${cycle.operatorRequest} requested: waiting for the cycle to stop.`);
  }
  if (cycle === null && status.guards.cooldownRemainingMs > 0) {
    add(
      'info',
      `Cooldown: the next truck is accepted in ${String(Math.ceil(status.guards.cooldownRemainingMs / 1000))}s.`,
    );
  }

  for (const s of ['LEFT', 'RIGHT'] as const) {
    const led = status.devices.led[s];
    if (led !== null && !led.ok) {
      add(
        'warn',
        `${s} LED sign did not answer (${age(led.ageMs)} ago): check its power, cable and IP. Press T to test.`,
      );
    }
  }
  for (const s of ['LEFT', 'RIGHT'] as const) {
    const audio = status.devices.audio[s];
    if (audio !== null && !audio.ok) {
      add(
        'warn',
        `${s} speaker could not play (${age(audio.ageMs)} ago): check the sound output. Press S to test.`,
      );
    }
  }
  const kiosk = status.devices.kiosk;
  if (kiosk !== null && !kiosk.ok) {
    add(
      'warn',
      `Kiosk refused or did not answer (${age(kiosk.ageMs)} ago): check it is on and its address in the config.`,
    );
  }
  return notes;
}

type Event = AdminEvents['events'][number];
const text = (fields: Event['fields'], key: string): string => {
  const value = fields[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '?';
};
const seconds = (fields: Event['fields'], key: string): string => {
  const value = fields[key];
  return typeof value === 'number' ? `${Math.round(value / 1000)} s` : '?';
};
const barrier = (fields: Event['fields']): string => `${text(fields, 'side')} barrier`;

const EVENT_TEXT: Record<string, (fields: Event['fields']) => string> = {
  boot: (f) => `Controller started (version ${text(f, 'version')})`,
  listening: () => 'Controller is ready for the ANPR and the kiosk',
  shutdown_started: () => 'Controller is stopping',
  shutdown_done: () => 'Controller stopped',
  relays_reset: (f) =>
    Array.isArray(f.pendingOff) && f.pendingOff.length > 0
      ? `Could not switch relay ${f.pendingOff.join(', ')} OFF at start: check the ADAM`
      : 'Both barrier relays switched OFF at start',
  adam_online: () => 'ADAM is reachable',
  adam_offline: () => 'ADAM is NOT reachable: check its power and network cable',
  platform_occupied: () => 'A sensor reads a vehicle on the platform',
  platform_clear: () => 'The platform is clear',
  sensors_unknown: () => 'The sensors cannot be read: check the ADAM input wiring',
  cycle_started: (f) => `Cycle started for ${text(f, 'vehicleNumber')} (${text(f, 'side')})`,
  barrier_opened: (f) =>
    text(f, 'which') === 'exit'
      ? `Exit barrier opened for ${text(f, 'vehicleNumber')}`
      : `${text(f, 'vehicleNumber')} may drive in (entry barrier opened)`,
  positioned: (f) =>
    `${text(f, 'vehicleNumber')} is in position (waited ${seconds(f, 'waitedMs')})`,
  kiosk_sent: (f) =>
    text(f, 'result') === 'acked'
      ? `Number ${text(f, 'vehicleNumber')} sent to the kiosk, it acknowledged`
      : `Kiosk did not acknowledge ${text(f, 'vehicleNumber')} (try ${text(f, 'attempt')})`,
  vehicle_pass: (f) =>
    `Kiosk answered for ${text(f, 'vehicleNumber')}: weighment ${text(f, 'outcome') === 'failed' ? 'FAILED' : 'passed'}`,
  led_show_ok: (f) => `${text(f, 'side')} LED sign shows ${text(f, 'vehicleNumber')}`,
  led_show_failed: (f) =>
    `${text(f, 'side')} LED sign could not show the number: check its power, cable and IP`,
  audio_play_ok: (f) => `${text(f, 'side')} speaker played the message`,
  audio_play_failed: (f) => `${text(f, 'side')} speaker could not play: check the sound output`,
  cycle_forced: (f) => `Cycle for ${text(f, 'vehicleNumber')} continued by an operator`,
  clear_timeout: (f) =>
    `Platform did not clear after ${seconds(f, 'waitedMs')}: released anyway, check the sensors`,
  cycle_completed: (f) =>
    `Cycle finished for ${text(f, 'vehicleNumber')} in ${seconds(f, 'totalMs')}`,
  cycle_aborted: (f) =>
    `Cycle STOPPED for ${text(f, 'vehicleNumber')} after ${seconds(f, 'totalMs')}: ${abortText(text(f, 'reason'))}`,
  admission_rejected: (f) => {
    const reason = text(f, 'reason');
    return `Truck refused: ${REJECT_TEXT[reason] ?? reason}`;
  },
  barrier_pulse: (f) => `${barrier(f)} opened`,
  barrier_fault: (f) =>
    `${barrier(f)} did NOT open: the relay command failed, check the ADAM and wiring`,
  barrier_error: (f) => `${barrier(f)} error: check the ADAM and wiring`,
  relay_write_failed: (f) => `Relay ${text(f, 'coil')} command failed (try ${text(f, 'attempt')})`,
  relay_off_failed: (f) => `Relay ${text(f, 'coil')} could not be switched OFF`,
  relay_guard_started: () => 'A relay may be ON: new trucks are refused until it is OFF',
  relay_guard_cleared: () => 'All relays are OFF again',
  led_error: (f) => `${text(f, 'side')} LED sign did not answer: check its power, cable and IP`,
  audio_failed: (f) => `${text(f, 'side')} speaker could not play: check the sound output`,
  kiosk_rejected: (f) => `Kiosk refused the truck (HTTP ${text(f, 'status')})`,
  kiosk_error: () => 'Kiosk did not answer: check it is on and its address in the config',
  weighment_reported: (f) => `Kiosk reported the weighment: ${text(f, 'outcome')}`,
  late_pass_accepted: (f) => `Late weighment accepted: ${text(f, 'vehicleNumber')} is let out`,
  late_pass_refused: (f) =>
    `Late weighment refused for ${text(f, 'vehicleNumber')}: no vehicle on the platform`,
  vehicle_pass_forbidden: (f) =>
    `Refused a request from ${text(f, 'ip')}: not in http.vehiclePassAllowFrom`,
  vehicle_pass_unprotected: () => 'WARNING: /vehicle-pass accepts requests from any address',
  operator_action: (f) => `${text(f, 'operator')} did: ${text(f, 'action')}`,
  operator_forced: (f) => `${text(f, 'operator')} force-finished a cycle`,
  workflow_error: () => 'Internal error while running a cycle, see the details',
  release_error: () => 'Internal error while ending a cycle, see the details',
};

/** A sentence for a known event, or null (the raw event is shown). */
export function eventText(event: Event): string | null {
  return EVENT_TEXT[event.event]?.(event.fields) ?? null;
}

export function deadlineText(kind: string, remainingMs: number): string {
  return `${mmss(remainingMs)} left ${DEADLINE_TEXT[kind] ?? kind}`;
}
