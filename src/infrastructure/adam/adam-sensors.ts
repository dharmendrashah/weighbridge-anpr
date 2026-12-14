import type {
  PlatformSensors,
  SensorSnapshot,
  SensorValue,
} from '../../application/ports/platform-sensors.js';
import type { AdamLink } from './adam-link.js';

/** One atomic read over `min..max` of the configured inputs. A failed read is `unknown`, never `low`. */
export class AdamSensors implements PlatformSensors {
  private readonly start: number;
  private readonly length: number;

  constructor(
    private readonly link: AdamLink,
    private readonly middle: number,
    private readonly ends: readonly number[],
  ) {
    const all = [middle, ...ends];
    this.start = Math.min(...all);
    this.length = Math.max(...all) - this.start + 1;
  }

  async read(): Promise<SensorSnapshot> {
    try {
      const bits = await this.link.readDiscreteInputs(this.start, this.length);
      const at = (address: number): SensorValue => {
        const bit = bits[address - this.start];
        return bit === undefined ? 'unknown' : bit ? 'high' : 'low';
      };
      return { middle: at(this.middle), ends: this.ends.map(at) };
    } catch {
      return { middle: 'unknown', ends: this.ends.map(() => 'unknown') };
    }
  }
}
