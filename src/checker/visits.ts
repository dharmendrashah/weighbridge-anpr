export type Verdict =
  | 'SAME'
  | 'DIFFERENT'
  | 'NO_EXPECTED_ID'
  | 'NO_SCANNED_ID'
  | 'WEIGH_FAILED'
  | 'NOT_WEIGHED'
  | 'OPEN';

export interface LedgerEvent {
  readonly ev: string;
  readonly ts: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface Visit {
  readonly cycleId: string;
  readonly startedAt: string;
  readonly side: string;
  readonly plate: string;
  readonly expectedBackendId: string | null;
  readonly expectedVehicleNumber: string | null;
  readonly verdict: Verdict;
  /** Why nothing was weighed, for NOT_WEIGHED. */
  readonly why: string | null;
  readonly scannedBackendId: string | null;
  readonly weight: string | null;
  readonly flags: readonly string[];
}

/**
 * What a kiosk weighing with no cycle was:
 * - MISSED: ANPR sent no plate for that truck around then.
 * - NOT_ADMITTED: ANPR did send it and the controller did not start a cycle.
 * - NOT_FOUND: ANPR read the plate and the backend said it knows no such vehicle.
 * - BACKEND_ERROR: ANPR read the plate and the backend gave no usable answer.
 * - NO_CYCLE: from before the controller recorded ANPR sightings, so the cause is not known.
 * - REFUSED: a failed weighing, or a callback for a truck that had a cycle.
 */
export type OrphanKind =
  'MISSED' | 'NOT_ADMITTED' | 'NOT_FOUND' | 'BACKEND_ERROR' | 'NO_CYCLE' | 'REFUSED';

/** A callback the controller refused with no visit to put it in. */
export interface Orphan {
  readonly ts: string;
  readonly why: string;
  readonly outcome: string | null;
  readonly vehicleNo: string | null;
  readonly weight: string | null;
  readonly backendId: string | null;
  readonly kind: OrphanKind;
  /**
   * `not_detected` for MISSED, `backend_not_found` or `backend_error` for the backend groups. For NOT_ADMITTED the refusal reason, written as
   * `position_sensor_fault (reason)` when a sensor reading caused it. Else the callback's `why`.
   */
  readonly cause: string;
  readonly flags: readonly string[];
}

/** A stretch when the controller could not reach the backend. `to` is null while it goes on. */
export interface Outage {
  readonly from: string;
  readonly to: string | null;
}

/** From 0.14.0 the event file holds `admission_rejected`, so a sighting can be looked for. */
const SIGHTINGS_FROM: readonly [number, number] = [0, 14];
/** Refusals that come from what the platform sensors read, not from the queue. */
const SENSOR_REASONS: ReadonlySet<string> = new Set([
  'exit_end_high',
  'middle_high',
  'pad_occupied',
  'sensors_unknown',
  'sensors_unreadable',
]);
export const SENSOR_FAULT = 'position_sensor_fault';
const SIGHTING_WINDOW_MS = 5 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 30 * 60 * 1000;
/** The callback itself says a cycle existed for this truck, so it was not missed. */
const HAD_A_CYCLE: ReadonlySet<string> = new Set([
  'late_window_expired',
  'cycle_id_differs',
  'already_resolved',
]);

interface Sighting {
  readonly ms: number;
  readonly plate: string;
  readonly reason: string | null;
  /** Set for a read the backend did not confirm: no cycle could start from it. */
  readonly backend: 'not_found' | 'error' | null;
}
type RawOrphan = Omit<Orphan, 'kind' | 'cause' | 'flags'>;

const plateKey = (raw: string): string => {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[0-9]+$/.test(cleaned) ? cleaned.replace(/^0+/, '') || '0' : cleaned;
};

/** The kiosk sends the full number, ANPR often only its digits: `2614HM` agrees with `2614`. */
const samePlate = (camera: string, kiosk: string): boolean => {
  const cameraKey = plateKey(camera);
  const kioskKey = plateKey(kiosk);
  if (cameraKey === kioskKey) return true;
  const digits = kioskKey.replace(/[^0-9]/g, '').replace(/^0+/, '');
  return /^[0-9]+$/.test(cameraKey) && digits === cameraKey;
};

const atLeast = (version: string, [major, minor]: readonly [number, number]): boolean => {
  const [a, b] = version.split('.').map((n) => Number.parseInt(n, 10));
  return a !== undefined && b !== undefined && (a > major || (a === major && b >= minor));
};

function classify(
  raw: readonly RawOrphan[],
  sightings: readonly Sighting[],
  recordedFromMs: number | null,
): Orphan[] {
  const out: Orphan[] = [];
  for (const o of raw) {
    const ms = Date.parse(o.ts);
    const near =
      o.vehicleNo === null
        ? []
        : sightings
            .filter(
              (s) =>
                Math.abs(s.ms - ms) <= SIGHTING_WINDOW_MS && samePlate(s.plate, o.vehicleNo ?? ''),
            )
            .sort((a, b) => Math.abs(a.ms - ms) - Math.abs(b.ms - ms));
    let kind: OrphanKind;
    let cause = o.why;
    if (o.outcome !== 'pass' || HAD_A_CYCLE.has(o.why)) kind = 'REFUSED';
    else if (recordedFromMs === null || ms < recordedFromMs) kind = 'NO_CYCLE';
    else if (near.length > 0 && near.every((s) => s.backend !== null)) {
      const error = near.some((s) => s.backend === 'error');
      kind = error ? 'BACKEND_ERROR' : 'NOT_FOUND';
      cause = error ? 'backend_error' : 'backend_not_found';
    } else if (near.length > 0) {
      kind = 'NOT_ADMITTED';
      const reason = near.find((s) => s.reason !== null)?.reason ?? o.why;
      cause = SENSOR_REASONS.has(reason) ? `${SENSOR_FAULT} (${reason})` : reason;
    } else {
      kind = 'MISSED';
      cause = 'not_detected';
    }
    const repeat = out.some(
      (p) =>
        p.kind === kind &&
        p.backendId === o.backendId &&
        p.weight === o.weight &&
        ms - Date.parse(p.ts) <= DUPLICATE_WINDOW_MS,
    );
    out.push({ ...o, kind, cause, flags: repeat ? ['duplicate'] : [] });
  }
  return out;
}

const PASS_RESULTS: ReadonlySet<string> = new Set([
  'SAME',
  'DIFFERENT',
  'NO_EXPECTED_ID',
  'NO_SCANNED_ID',
]);

const text = (value: unknown): string | null =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : null;

/** One line per event. Anything that is not a `v:1` event is skipped and counted, never fatal. */
export function parseEvents(content: string): { events: LedgerEvent[]; skipped: number } {
  const events: LedgerEvent[] = [];
  let skipped = 0;
  for (const raw of content.split('\n')) {
    if (raw.trim() === '') continue;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed.v !== 1 || typeof parsed.ev !== 'string' || typeof parsed.ts !== 'string') {
        skipped += 1;
        continue;
      }
      events.push({ ev: parsed.ev, ts: parsed.ts, fields: parsed });
    } catch {
      skipped += 1;
    }
  }
  return { events, skipped };
}

type Building = { -readonly [K in Exclude<keyof Visit, 'flags'>]: Visit[K] } & { flags: string[] };

/** The events in file order, as the controller wrote them. */
export function buildDay(events: readonly LedgerEvent[]): {
  visits: Visit[];
  orphans: Orphan[];
  outages: Outage[];
} {
  const outages: { from: string; to: string | null }[] = [];
  const closeOutage = (ts: string): void => {
    const last = outages.at(-1);
    if (last?.to === null) last.to = ts;
  };
  const visits = new Map<string, Building>();
  const open = new Set<string>();
  const rawOrphans: RawOrphan[] = [];
  const sightings: Sighting[] = [];
  let recordedFromMs: number | null = null;

  const flag = (visit: Building | undefined, name: string): void => {
    if (visit !== undefined && !visit.flags.includes(name)) visit.flags.push(name);
  };
  const settle = (visit: Building, f: Readonly<Record<string, unknown>>): void => {
    const scan = text(f.scan);
    visit.verdict = scan !== null && PASS_RESULTS.has(scan) ? (scan as Verdict) : 'NO_EXPECTED_ID';
    // Another backend record of the same truck (digits only, or with letters) is not a swap.
    const scannedNo = text(f.vehicleNo);
    if (visit.verdict === 'DIFFERENT' && scannedNo !== null && samePlate(visit.plate, scannedNo)) {
      visit.verdict = 'SAME';
      flag(visit, 'duplicate_record');
    }
    visit.why = null;
    visit.scannedBackendId = text(f.backendId);
    visit.weight = text(f.weight);
  };

  for (const { ev, ts, fields: f } of events) {
    const cycleId = text(f.cycleId);
    const visit = cycleId === null ? undefined : visits.get(cycleId);
    switch (ev) {
      case 'service_started': {
        const version = text(f.version);
        if (recordedFromMs === null && version !== null && atLeast(version, SIGHTINGS_FROM)) {
          recordedFromMs = Date.parse(ts);
        }
        for (const id of open) {
          const v = visits.get(id);
          if (v?.verdict === 'OPEN') {
            v.verdict = 'NOT_WEIGHED';
            v.why = 'restart';
          }
        }
        open.clear();
        closeOutage(ts);
        break;
      }
      case 'backend_unreachable':
        if (outages.at(-1)?.to === null) break;
        outages.push({ from: text(f.since) ?? ts, to: null });
        break;
      case 'backend_reachable':
        closeOutage(ts);
        break;
      case 'admission_rejected':
        sightings.push({
          ms: Date.parse(ts),
          plate: text(f.vehicleNumber) ?? '',
          reason: text(f.reason),
          backend: null,
        });
        break;
      case 'anpr_unconfirmed':
        sightings.push({
          ms: Date.parse(ts),
          plate: text(f.vehicleNumber) ?? '',
          reason: null,
          backend: f.result === 'error' ? 'error' : 'not_found',
        });
        break;
      case 'cycle_started':
        sightings.push({
          ms: Date.parse(ts),
          plate: text(f.vehicleNumber) ?? '',
          reason: null,
          backend: null,
        });
        if (cycleId === null) break;
        visits.set(cycleId, {
          cycleId,
          startedAt: ts,
          side: text(f.side) ?? '',
          plate: text(f.vehicleNumber) ?? '',
          expectedBackendId: text(f.expectedBackendId),
          expectedVehicleNumber: text(f.expectedVehicleNumber),
          verdict: 'OPEN',
          why: null,
          scannedBackendId: null,
          weight: null,
          flags: f.plateCheck === 'disagree' ? ['plate_disagrees'] : [],
        });
        open.add(cycleId);
        break;
      case 'weighment_reported':
        if (visit === undefined) break;
        if (f.outcome === 'pass') settle(visit, f);
        else visit.verdict = 'WEIGH_FAILED';
        break;
      case 'late_pass_accepted': {
        const original = text(f.lateOf);
        const late = original === null ? undefined : visits.get(original);
        if (late === undefined) break;
        flag(late, 'late_pass');
        settle(late, f);
        break;
      }
      case 'cycle_completed':
      case 'cycle_aborted':
        if (visit === undefined) break;
        open.delete(visit.cycleId);
        if (ev === 'cycle_aborted') {
          if (visit.verdict === 'OPEN') {
            visit.verdict = 'NOT_WEIGHED';
            visit.why = text(f.reason) ?? 'unknown';
          } else if (visit.verdict !== 'WEIGH_FAILED' && visit.why === null) {
            flag(visit, 'aborted_after_pass');
          }
        }
        break;
      case 'operator_action':
      case 'operator_forced':
        flag(visit, 'operator_action');
        break;
      case 'anpr_record_changed':
        flag(visit, 'anpr_record_changed');
        break;
      case 'weighment_refused': {
        const active = text(f.activeCycleId);
        const target =
          f.why === 'already_resolved' && active !== null ? visits.get(active) : undefined;
        if (target !== undefined) {
          const sameId = text(f.backendId) === target.scannedBackendId;
          flag(target, sameId ? 'duplicate_callback' : 'multi_backend_id');
          break;
        }
        rawOrphans.push({
          ts,
          why: text(f.why) ?? 'unknown',
          outcome: text(f.outcome),
          vehicleNo: text(f.vehicleNo),
          weight: text(f.weight),
          backendId: text(f.backendId),
        });
        break;
      }
      default:
        break;
    }
  }
  return {
    visits: [...visits.values()],
    orphans: classify(rawOrphans, sightings, recordedFromMs),
    outages,
  };
}
