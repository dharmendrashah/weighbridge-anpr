/** How the event file is doing, for `/status`. */
export interface LedgerStatus {
  readonly ok: boolean;
  readonly queued: number;
  readonly dropped: number;
  readonly lastErrorAt: string | null;
}
