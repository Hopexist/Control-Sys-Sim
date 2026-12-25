import {
  type Complex, cabs, cdiv, csub, cx, degree, polyAdd, polyDeriv, polyMul, polyScale, polyVal, polyValC, roots,
} from './poly';
import { type TF, rational } from './tf';

export interface LocusPoint extends Complex {
  k: number;
}

export interface RootLocus {
  /** One continuous path per closed-loop pole, for K from 0 upward. */
  branches: LocusPoint[][];
  poles: Complex[];
  zeros: Complex[];
  /** Real part where the asymptotes meet; NaN when there are none. */
  centroid: number;
  /** Asymptote angles in degrees. */
  angles: number[];
  /** Real-axis points where branches meet or part. */
  breakPoints: LocusPoint[];
  /** Points where a branch crosses the imaginary axis at positive frequency. */
  crossings: LocusPoint[];
  /** Radius around the origin that contains every feature of interest. */
  extent: number;
  num: number[];
  den: number[];
}

export const polesAt = (r: { num: number[]; den: number[] }, k: number) => roots(polyAdd(r.den, polyScale(r.num, k)));

/** Reorder `next` so that each entry continues the same index in `prev`. */
function match(prev: Complex[], next: Complex[]): { order: Complex[]; move: number } {
  const pairs: { i: number; j: number; d: number }[] = [];
  prev.forEach((a, i) => next.forEach((b, j) => pairs.push({ i, j, d: cabs(csub(a, b)) })));
  pairs.sort((a, b) => a.d - b.d);
  const order = new Array<Complex>(prev.length);
  const taken = new Set<number>();
  let move = 0;
  for (const p of pairs) {
    if (order[p.i] || taken.has(p.j)) continue;
    order[p.i] = next[p.j];
    taken.add(p.j);
    move = Math.max(move, p.d);
  }
  return { order, move };
}

/** Root locus of 1 + K·L(s) = 0 for K ≥ 0. Dead time is approximated by Padé. */
export function rootLocus(loop: TF, padeOrder = 2): RootLocus {
  const g = rational(loop, padeOrder);
  const { num, den } = g;
  const poles = roots(den);
  const zeros = roots(num);
  const n = degree(den);
  const m = degree(num);
  const sys = { num, den };

  const excess = n - m;
  const positive = num[0] / den[0] > 0;
  const sum = (z: Complex[]) => z.reduce((a, c) => a + c.re, 0);
  const centroid = excess > 0 ? (sum(poles) - sum(zeros)) / excess : NaN;
  const angles = Array.from({ length: Math.max(0, excess) }, (_, i) => (((positive ? 2 * i + 1 : 2 * i) * 180) / excess) % 360);

  // dK/ds = 0 with K = −den/num, kept where s is real and K is positive.
  const breakPoints = roots(polyAdd(polyMul(polyDeriv(den), num), polyScale(polyMul(den, polyDeriv(num)), -1)))
    .filter((z) => Math.abs(z.im) < 1e-6 * Math.max(1, cabs(z)))
    .map((z) => ({ re: z.re, im: 0, k: -polyVal(den, z.re) / polyVal(num, z.re) }))
    .filter((p) => p.k > 1e-9 && Number.isFinite(p.k));

  const finite = Math.max(...[...poles, ...zeros].map(cabs), ...breakPoints.map((b) => Math.abs(b.re)), 1e-6);
  const gainAt = (r: number) => {
    let hi = 0;
    for (let a = 0; a <= 8; a++) {
      const s = cx(-r * Math.cos((a * Math.PI) / 8), r * Math.sin((a * Math.PI) / 8));
      const v = cabs(cdiv(polyValC(den, s), polyValC(num, s)));
      if (Number.isFinite(v)) hi = Math.max(hi, v);
    }
    return hi;
  };
  const kMax = Math.max(gainAt(finite * 6), ...breakPoints.map((b) => b.k * 4));
  const kMin = kMax * 1e-7;

  const branches: LocusPoint[][] = poles.map((p) => [{ ...p, k: 0 }]);
  let prev = poles;
  let kPrev = 0;
  const maxMove = finite * 0.04;
  const advance = (k: number, depth: number) => {
    const { order, move } = match(prev, polesAt(sys, k));
    const far = Math.max(...order.map(cabs)) > finite * 8;
    if (move > maxMove && depth < 12 && !far) {
      advance(kPrev === 0 ? k / 4 : (kPrev + k) / 2, depth + 1);
      advance(k, depth + 1);
      return;
    }
    order.forEach((z, i) => branches[i]?.push({ ...z, k }));
    prev = order;
    kPrev = k;
  };
  const STEPS = 140;
  for (let i = 0; i <= STEPS; i++) advance(kMin * Math.pow(kMax / kMin, i / STEPS), 0);

  const crossings: LocusPoint[] = [];
  for (const b of branches) {
    for (let i = 1; i < b.length; i++) {
      if (b[i].im <= 1e-9 * finite || b[i - 1].re <= 0 === b[i].re <= 0) continue;
      let lo = b[i - 1];
      let hi = b[i];
      for (let it = 0; it < 60; it++) {
        const k = (lo.k + hi.k) / 2;
        const target = cx((lo.re + hi.re) / 2, (lo.im + hi.im) / 2);
        const z = polesAt(sys, k).reduce((x, y) => (cabs(csub(x, target)) <= cabs(csub(y, target)) ? x : y));
        if (z.re <= 0 === lo.re <= 0) lo = { ...z, k };
        else hi = { ...z, k };
      }
      if (hi.k > 0) crossings.push({ re: 0, im: hi.im, k: hi.k });
    }
  }
  crossings.sort((a, b) => a.k - b.k);
  const extent = Math.max(finite, ...crossings.slice(0, 3).map((c) => c.im));
  return { branches, poles, zeros, centroid, angles, breakPoints, crossings, extent, num, den };
}

/** Closest computed locus point to s. */
export function nearestOnLocus(r: RootLocus, s: Complex): LocusPoint {
  let best = r.branches[0][0];
  let d = Infinity;
  for (const b of r.branches) {
    for (const p of b) {
      const e = Math.hypot(p.re - s.re, p.im - s.im);
      if (e < d) {
        d = e;
        best = p;
      }
    }
  }
  return best;
}
