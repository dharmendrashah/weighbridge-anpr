export interface CycleConfig {
  readonly pollIntervalMs: number;
  readonly positionStableMs: number;
  readonly positionTimeoutS: number;
  readonly weighmentTimeoutS: number;
  readonly clearStableMs: number;
  readonly clearTimeoutS: number;
  readonly admissionClearMs: number;
  readonly cooldownAfterReleaseS: number;
  readonly recentVehicleWindowS: number;
  readonly lateCallbackWindowS: number;
  readonly placeholderKeys: readonly string[];
  readonly kioskRetryAttempts: number;
  readonly kioskRetryBackoffMs: number;
}
