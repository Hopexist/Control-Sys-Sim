/** Changes closer together than this, in milliseconds, count as one, such as one drag of a slider. */
const PAUSE = 700;

/**
 * Remembers the result from before the latest change, so a chart can show what
 * the change did. `scope` names what must stay the same for the two to compare.
 */
export class Before<T> {
  private scope = '';
  private design = '';
  private last: T | null = null;
  private kept: T | null = null;
  private keptDesign = '';
  private changed = -Infinity;

  /** Record the current result, or null if it is not worth showing later. Returns the earlier one. */
  next(scope: string, design: string, now: T | null, time = performance.now()): T | null {
    if (scope !== this.scope) {
      this.kept = null;
      this.changed = -Infinity;
    } else if (design !== this.design) {
      if (time - this.changed > PAUSE) {
        this.kept = this.last;
        this.keptDesign = this.design;
      }
      this.changed = time;
    }
    this.scope = scope;
    this.design = design;
    this.last = now;
    return design === this.keptDesign ? null : this.kept;
  }
}
