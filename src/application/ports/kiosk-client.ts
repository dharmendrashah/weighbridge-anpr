export interface KioskClient {
  /** One attempt. Retries live in the workflow. Never throws. */
  sendVehicleNumber(display: string): Promise<'acked' | 'failed'>;
}
