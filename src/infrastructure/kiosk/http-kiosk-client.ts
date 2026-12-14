import type { KioskClient } from '../../application/ports/kiosk-client.js';
import type { Logger } from '../../application/ports/logger.js';

/** One POST per call. HTTP 200 is the ACK. Retries belong to the workflow. */
export class HttpKioskClient implements KioskClient {
  constructor(
    private readonly url: string,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
  ) {}

  async sendVehicleNumber(display: string, cycleId: string): Promise<'acked' | 'failed'> {
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vehicleNo: display, cycleId }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      await response.body?.cancel();
      if (response.status === 200) return 'acked';
      this.logger.warn('kiosk_rejected', { status: response.status });
      return 'failed';
    } catch (error) {
      this.logger.warn('kiosk_error', { error: String(error) });
      return 'failed';
    }
  }
}
