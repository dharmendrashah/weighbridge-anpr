export const MAX_VEHICLE_NUMBER_LENGTH = 30;

export interface VehicleNumber {
  readonly display: string;
  readonly key: string;
}

/**
 * The match key used for admission, duplicate detection and the kiosk callback.
 * Uppercase, only A-Z and 0-9, leading zeros stripped from all-digit values.
 * Returns null when nothing usable is left.
 */
export function normaliseVehicleKey(raw: string | number): string | null {
  const cleaned = String(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (cleaned === '') return null;
  if (/^[0-9]+$/.test(cleaned)) return cleaned.replace(/^0+/, '') || '0';
  return cleaned;
}

export function createVehicleNumber(raw: string): VehicleNumber | null {
  const display = raw.trim();
  if (display.length === 0 || display.length > MAX_VEHICLE_NUMBER_LENGTH) return null;
  const key = normaliseVehicleKey(display);
  return key === null ? null : { display, key };
}
