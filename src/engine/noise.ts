import { type LoopResult, sampleAt } from './simulate';
import { type TF, timeScale } from './tf';

export interface Noise {
  /** Seconds between new values. */
  every: number;
  values: Float64Array;
}

/** Repeatable uniform numbers in 0…1 (mulberry32). */
export function random(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Independent normal values (Box–Muller). */
export function gaussian(count: number, sd: number, seed: number): Float64Array {
  const r = random(seed);
  return Float64Array.from({ length: count }, () => sd * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()));
}

/**
 * White noise as a sampled sensor delivers it. The interval depends on the plant
 * only, so a change of gains meets the same noise.
 */
export function measurementNoise(g: TF, duration: number, sd: number, seed: number): Noise {
  const every = Math.max(timeScale(g) / 50, duration / 5000);
  return { every, values: gaussian(2 * Math.ceil(duration / every) + 2, sd, seed) };
}

/** RMS difference between the control signals of two runs, integrated over each step between the noise jumps. */
export function rmsDifference(a: LoopResult, b: LoopResult): number {
  let sum = 0;
  let time = 0;
  // A sampled run has two points at each jump, so equal grids are compared point by point.
  const same = a.t.length === b.t.length && a.t.every((v, i) => v === b.t[i]);
  for (let i = 1; i < a.t.length; i++) {
    const p = a.u[i - 1] - (same ? b.u[i - 1] : sampleAt(b.t, b.u, a.t[i - 1]));
    const q = a.uBefore[i] - (same ? b.uBefore[i] : sampleAt(b.t, b.u, a.t[i]));
    if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
    const dt = a.t[i] - a.t[i - 1];
    sum += (dt * (p * p + p * q + q * q)) / 3;
    time += dt;
  }
  return time > 0 ? Math.sqrt(sum / time) : NaN;
}
