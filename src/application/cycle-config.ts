/** Ordered waiting (15 R2). `CycleConfig.queue` is null while `queue.enabled` is false. */
export interface QueueConfig {
  readonly ttlS: number;
  readonly max: number;
  readonly skipBlockS: number;
  readonly stallS: number;
  readonly handoverS: number;
  readonly handoverMaxS: number;
  readonly sideChangeGapS: number;
  readonly weightCheckS: number;
  readonly attentionS: number;
}

export interface CycleConfig {
  readonly queue: QueueConfig | null;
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
