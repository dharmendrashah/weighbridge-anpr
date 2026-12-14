/** What the barrier and the sensors need from the ADAM module. Both methods reject on any failure. */
export interface AdamLink {
  readDiscreteInputs(start: number, length: number, timeoutMs?: number): Promise<boolean[]>;
  writeCoil(address: number, on: boolean, timeoutMs?: number): Promise<void>;
  /** Drops the connection. Pending requests reject. The next request reconnects. */
  destroy(): void;
}
