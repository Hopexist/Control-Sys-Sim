import { isLoopStable } from './frequency';
import { sampleAt, simulateLoop, stepMetrics } from './simulate';
import { type PID, type TF, dcGain, pidTF, series, tf } from './tf';
import { type Criterion, type Goal, criterionCost } from './tuning';

/** Factors that multiply the plant's gain, time constants and dead time. */
export interface Variation {
  gain: number;
  time: number;
  delay: number;
}

/** Scale the plant. Stretching time keeps the low-frequency gain, integrators included. */
export function varyPlant(g: TF, v: Variation): TF {
  const stretch = (p: number[]) => p.map((c, i) => c * Math.pow(v.time, p.length - 1 - i));
  const atZero = (p: number[]) => p.length - 1 - p.reduce((last, c, i) => (c !== 0 ? i : last), 0);
  const keep = Math.pow(v.time, atZero(g.den) - atZero(g.num));
  return tf(stretch(g.num).map((c) => c * v.gain * keep), stretch(g.den), g.delay * v.delay);
}

/** Every combination of low, nominal and high. Dead time is varied only if there is some. */
export function variations(spread: number, hasDelay: boolean): Variation[] {
  const f = spread === 0 ? [1] : [1 - spread, 1, 1 + spread];
  return f.flatMap((gain) => f.flatMap((time) => (hasDelay ? f : [1]).map((delay) => ({ gain, time, delay }))));
}

export interface Spread {
  cases: number;
  unstable: number;
  /** Infinity when some variation is unstable. */
  worstScore: number;
  worstOvershoot: number;
  worst: Variation;
  t: Float64Array;
  /** Response of the hardest variation. */
  worstY: Float64Array;
  /** Lowest and highest output over all variations. */
  low: Float64Array;
  high: Float64Array;
}

export interface SpreadOptions {
  plant: TF;
  pid: PID;
  spread: number;
  /** Length of the setpoint part; the load part is as long again. */
  duration: number;
  load: number;
  criterion: Criterion;
  goal: Goal;
  derivativeOnMeasurement: boolean;
}

/** Run one tuning on every variation of the plant. */
export function spreadTest(o: SpreadOptions, points = 400): Spread {
  const list = variations(o.spread, o.plant.delay > 0);
  const t = Float64Array.from({ length: points + 1 }, (_, i) => (2 * o.duration * i) / points);
  const low = new Float64Array(points + 1).fill(Infinity);
  const high = new Float64Array(points + 1).fill(-Infinity);
  let unstable = 0;
  let worstScore = -1;
  let worstOvershoot = 0;
  let worst = list[0];
  let worstY = new Float64Array(points + 1);
  let hardest = -1;
  for (const v of list) {
    const plant = varyPlant(o.plant, v);
    const r = simulateLoop({
      plant, pid: o.pid, duration: 2 * o.duration, disturbance: o.load, disturbanceAt: o.duration,
      derivativeOnMeasurement: o.derivativeOnMeasurement, minSteps: 1200, maxSteps: 12000,
    });
    const stable = isLoopStable(series(pidTF(o.pid), plant));
    // A run cut short by divergence holds its last value, which is off the chart.
    const end = r.y[r.y.length - 1];
    const y = t.map((x) => (x > r.t[r.t.length - 1] ? end : sampleAt(r.t, r.y, x)));
    y.forEach((value, i) => {
      low[i] = Math.min(low[i], value);
      high[i] = Math.max(high[i], value);
    });
    const raw = criterionCost(r.t, r.y, o.criterion, o.duration, o.goal);
    if (stable) worstOvershoot = Math.max(worstOvershoot, stepMetrics(r.t, r.y, 1, o.duration).overshoot);
    else {
      unstable++;
      worstOvershoot = Infinity;
    }
    worstScore = Math.max(worstScore, stable ? raw : Infinity);
    // Rank unstable cases above stable ones, and by size among themselves.
    const rank = r.diverged ? 1e30 + Math.abs(end) / r.t[r.t.length - 1] : stable ? raw : 1e15 + raw;
    if (rank > hardest) {
      hardest = rank;
      worst = v;
      worstY = y;
    }
  }
  return { cases: list.length, unstable, worstScore, worstOvershoot, worst, t, worstY, low, high };
}

/** Name a variation, such as "gain +20 %, time constants −20 %". */
export function describeVariation(v: Variation, g: TF): string {
  const pct = (f: number) => `${f > 1 ? '+' : '−'}${Math.round(Math.abs(f - 1) * 100)} %`;
  const parts = [
    v.gain !== 1 ? `gain ${pct(v.gain)}` : '',
    v.time !== 1 ? `${Number.isFinite(dcGain(g)) ? 'time constants' : 'lags'} ${pct(v.time)}` : '',
    v.delay !== 1 ? `dead time ${pct(v.delay)}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'the nominal plant';
}
