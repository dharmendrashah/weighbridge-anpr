import type { Clock } from './ports/clock.js';
import type { Logger } from './ports/logger.js';
import { allLow, allUnknown, anyHigh, type PlatformSensors } from './ports/platform-sensors.js';

/**
 * When no cycle runs, reads the sensors every `intervalMs` and logs state
 * changes only. It never changes behaviour. It is how an operator notices an
 * ADAM that has been offline for hours.
 */
export class IdleMonitor {
  private adam: 'online' | 'offline' | null = null;
  private platform: 'occupied' | 'clear' | 'unknown' | null = null;

  constructor(
    private readonly d: {
      sensors: PlatformSensors;
      isCycleActive: () => boolean;
      clock: Clock;
      logger: Logger;
      intervalMs: number;
    },
  ) {}

  async tick(): Promise<void> {
    if (this.d.isCycleActive()) return;
    const snapshot = await this.d.sensors.read();
    const adam = allUnknown(snapshot) ? 'offline' : 'online';
    if (adam !== this.adam) {
      this.adam = adam;
      if (adam === 'offline') this.d.logger.error('adam_offline');
      else this.d.logger.info('adam_online');
    }
    const platform = anyHigh(snapshot) ? 'occupied' : allLow(snapshot) ? 'clear' : 'unknown';
    if (platform !== this.platform) {
      this.platform = platform;
      if (platform === 'occupied') this.d.logger.warn('platform_occupied', { sensors: snapshot });
      else if (platform === 'clear') this.d.logger.info('platform_clear', { idle: true });
      else if (adam === 'online') this.d.logger.warn('sensors_unknown', { sensors: snapshot });
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      await this.tick();
      await this.d.clock.sleep(this.d.intervalMs, signal);
    }
  }
}
