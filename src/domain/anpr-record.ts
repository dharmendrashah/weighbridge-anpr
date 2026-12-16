import { MAX_VEHICLE_NUMBER_LENGTH, normaliseVehicleKey } from './vehicle-number.js';

export const MAX_BACKEND_ID_LENGTH = 100;

/** What ANPR says about the backend record it matched for a plate. Both parts are optional. */
export interface AnprRecord {
  readonly backendId: string | null;
  /** The full number on that record, for example `3422YB` when the camera read `3422`. */
  readonly vehicleNumber: string | null;
}

export const NO_RECORD: AnprRecord = { backendId: null, vehicleNumber: null };

/** A usable id as trimmed text, or null. Anything odd counts as "no id", never as an error. */
export function readBackendId(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : '';
  return text === '' || text.length > MAX_BACKEND_ID_LENGTH ? null : text;
}

export function readBackendNumber(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length > MAX_VEHICLE_NUMBER_LENGTH || normaliseVehicleKey(text) === null) return null;
  return text;
}

/** The first value of each field is kept; an empty one is filled by a later request. */
export function firstWins(kept: AnprRecord, later: AnprRecord): AnprRecord {
  return {
    backendId: kept.backendId ?? later.backendId,
    vehicleNumber: kept.vehicleNumber ?? later.vehicleNumber,
  };
}
