export type SensorValue = 'high' | 'low' | 'unknown';

export interface SensorSnapshot {
  readonly middle: SensorValue;
  readonly ends: readonly SensorValue[];
}

export interface PlatformSensors {
  /** One attempt, never throws. An unreadable sensor is `unknown`, never `low`. */
  read(): Promise<SensorSnapshot>;
}

export function sensorValues(s: SensorSnapshot): SensorValue[] {
  return [s.middle, ...s.ends];
}
export const allLow = (s: SensorSnapshot): boolean => sensorValues(s).every((v) => v === 'low');
export const anyHigh = (s: SensorSnapshot): boolean => sensorValues(s).includes('high');
export const allUnknown = (s: SensorSnapshot): boolean =>
  sensorValues(s).every((v) => v === 'unknown');
