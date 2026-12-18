export const LEDGER_VERSION = 1;

/**
 * The log events that are also written to the event file. The checker reads these names, so a
 * rename is a new `v`. A new field is not.
 */
export const LEDGER_EVENTS: ReadonlySet<string> = new Set([
  'service_started',
  'cycle_started',
  'cycle_phase',
  'cycle_completed',
  'cycle_aborted',
  'vehicle_pass_received',
  'weighment_reported',
  'weighment_refused',
  'late_pass_accepted',
  'late_pass_refused',
  'anpr_record_changed',
  'admission_rejected',
  'operator_action',
  'operator_forced',
  'anpr_unconfirmed',
  'backend_unreachable',
  'backend_reachable',
]);
