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

/** A callback the controller refused with no visit to put it in. */
export interface Orphan {
  readonly ts: string;
  readonly why: string;
  readonly vehicleNo: string | null;
  readonly weight: string | null;
  readonly backendId: string | null;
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
export function buildDay(events: readonly LedgerEvent[]): { visits: Visit[]; orphans: Orphan[] } {
  const visits = new Map<string, Building>();
  const open = new Set<string>();
  const orphans: Orphan[] = [];

  const flag = (visit: Building | undefined, name: string): void => {
    if (visit !== undefined && !visit.flags.includes(name)) visit.flags.push(name);
  };
  const settle = (visit: Building, f: Readonly<Record<string, unknown>>): void => {
    const scan = text(f.scan);
    visit.verdict = scan !== null && PASS_RESULTS.has(scan) ? (scan as Verdict) : 'NO_EXPECTED_ID';
    visit.why = null;
    visit.scannedBackendId = text(f.backendId);
    visit.weight = text(f.weight);
  };

  for (const { ev, ts, fields: f } of events) {
    const cycleId = text(f.cycleId);
    const visit = cycleId === null ? undefined : visits.get(cycleId);
    switch (ev) {
      case 'service_started':
        for (const id of open) {
          const v = visits.get(id);
          if (v?.verdict === 'OPEN') {
            v.verdict = 'NOT_WEIGHED';
            v.why = 'restart';
          }
        }
        open.clear();
        break;
      case 'cycle_started':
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
        settle(late, f);
        flag(late, 'late_pass');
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
        orphans.push({
          ts,
          why: text(f.why) ?? 'unknown',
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
  return { visits: [...visits.values()], orphans };
}
