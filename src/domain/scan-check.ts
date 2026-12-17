import { readBackendId } from './anpr-record.js';
import { normaliseVehicleKey } from './vehicle-number.js';

export type ScanResult = 'SAME' | 'DIFFERENT' | 'NO_EXPECTED_ID' | 'NO_SCANNED_ID';
export type PlateAgreement = 'exact' | 'digits' | 'disagree';

/**
 * Did the kiosk weigh the backend record ANPR expected? The kiosk echoes our plate, so only the
 * two backend ids can tell. No scanned id comes first: without it nothing can be compared.
 */
export function scanCheck(expectedId: string | null, scanned: unknown): ScanResult {
  const got = readBackendId(scanned)?.toLowerCase() ?? null;
  if (got === null) return 'NO_SCANNED_ID';
  if (expectedId === null) return 'NO_EXPECTED_ID';
  return expectedId.trim().toLowerCase() === got ? 'SAME' : 'DIFFERENT';
}

/**
 * The camera plate against the backend's full number. `digits` is weaker: a camera that reads only
 * `3422` agrees with `3422YB` and `3422AB` alike. Null when the backend number holds nothing usable.
 */
export function plateAgreement(cameraKey: string, backendNumber: string): PlateAgreement | null {
  const backendKey = normaliseVehicleKey(backendNumber);
  if (backendKey === null) return null;
  if (backendKey === cameraKey) return 'exact';
  const digits = backendKey.replace(/[^0-9]/g, '').replace(/^0+/, '');
  return /^[0-9]+$/.test(cameraKey) && digits === cameraKey ? 'digits' : 'disagree';
}

/**
 * Is the plate in the kiosk callback the cycle's plate? The camera often reads only the digits (`4739`)
 * while the kiosk sends the full number (`4739MK`), so a digits-only cycle key also matches a kiosk key
 * with the same digits. A cycle key with letters must match exactly.
 */
export function samePlate(cycleKey: string, kioskKey: string): boolean {
  if (kioskKey === cycleKey) return true;
  if (!/^[0-9]+$/.test(cycleKey)) return false;
  return kioskKey.replace(/[^0-9]/g, '').replace(/^0+/, '') === cycleKey;
}
