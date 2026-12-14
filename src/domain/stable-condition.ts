/**
 * "True for N ms", fed by samples. Any sample that does not match resets it,
 * and so does a gap between samples larger than `maxGapMs`: a slow read must
 * never be credited as stable time.
 */
export class StableCondition {
  private since: number | null = null;
  private last: number | null = null;

  constructor(
    private readonly requiredMs: number,
    private readonly maxGapMs: number,
  ) {}

  feed(matches: boolean, nowMs: number): void {
    if (!matches) {
      this.reset();
      return;
    }
    if (this.since === null || (this.last !== null && nowMs - this.last > this.maxGapMs)) {
      this.since = nowMs;
    }
    this.last = nowMs;
  }

  isStable(): boolean {
    return this.since !== null && this.last !== null && this.last - this.since >= this.requiredMs;
  }

  reset(): void {
    this.since = null;
    this.last = null;
  }
}
