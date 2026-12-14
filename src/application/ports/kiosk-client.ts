export interface KioskClient {
  /** One attempt. Retries live in the workflow. Never throws. `cycleId` names the visit the number belongs to. */
  sendVehicleNumber(display: string, cycleId: string): Promise<'acked' | 'failed'>;
}
