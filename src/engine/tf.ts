import {
  type Complex, type Poly, cabs, cdiv, cmul, cx, degree, isZero, polyAdd, polyMul, polyScale, polyValC, roots, trim,
} from './poly';

/** num(s)/den(s) · e^(−delay·s) */
export interface TF {
  num: Poly;
  den: Poly;
  delay: number;
}

/**
 * Parallel PID with a filtered derivative: C(s) = Kp + Ki/s + Kd·s/(Tf·s + 1),
 * where Tf = Kd/(Kp·N).
 */
export interface PID {
  kp: number;
  ki: number;
  kd: number;
  /** Derivative filter ratio. Larger is closer to a pure derivative. */
  n: number;
}

export const tf = (num: Poly, den: Poly, delay = 0): TF => ({ num: trim(num), den: trim(den), delay });

/** Returns a message for a plant the simulator cannot take, or null. */
export function plantProblem(g: TF): string | null {
  if (isZero(g.num)) return 'The numerator cannot be zero.';
  if (isZero(g.den)) return 'The denominator cannot be zero.';
  if (degree(g.num) >= degree(g.den)) return 'The denominator needs a higher order than the numerator.';
  if (!Number.isFinite(g.delay) || g.delay < 0) return 'Dead time must be zero or more.';
  return null;
}

/** Derivative filter time constant. With no Kp to scale from, Kd itself sets it. */
export function filterTime(c: PID): number {
  if (c.kd === 0) return 0;
  return Math.abs(c.kd) / ((Math.abs(c.kp) || 1) * c.n);
}

export function pidTF(c: PID): TF {
  const tau = filterTime(c);
  const filt: Poly = c.kd === 0 ? [1] : [tau, 1];
  const hasI = c.ki !== 0;
  let num = polyScale(filt, c.kp);
  let den = filt;
  if (hasI) {
    num = polyAdd(polyMul(num, [1, 0]), polyScale(filt, c.ki));
    den = polyMul(den, [1, 0]);
  }
  if (c.kd !== 0) num = polyAdd(num, polyMul([c.kd, 0], hasI ? [1, 0] : [1]));
  return tf(num, den);
}

export const series = (a: TF, b: TF): TF => tf(polyMul(a.num, b.num), polyMul(a.den, b.den), a.delay + b.delay);

/** Diagonal Padé approximation of e^(−L·s). */
export function pade(L: number, order: number): TF {
  if (L === 0) return tf([1], [1]);
  const den: number[] = [];
  let c = 1;
  for (let k = 0; k <= order; k++) {
    den.unshift(c * Math.pow(L, k));
    c *= (order - k) / ((2 * order - k) * (k + 1));
  }
  const num = den.map((v, i) => ((order - i) % 2 ? -v : v));
  return tf(num, den);
}

/** Replace dead time by a Padé approximation, giving a purely rational system. */
export function rational(g: TF, order = 3): TF {
  return g.delay === 0 ? g : series(tf(g.num, g.den), pade(g.delay, order));
}

/** Closed-loop poles under unity negative feedback. Dead time is approximated. */
export function closedLoopPoles(loop: TF, order = 5): Complex[] {
  const r = rational(loop, order);
  return roots(polyAdd(r.num, r.den));
}

export const maxRe = (p: Complex[]) => p.reduce((m, z) => Math.max(m, z.re), -Infinity);

/** Tolerant of rounding: a pole within 1e-9 of the axis counts as unstable. */
export const isStable = (p: Complex[]) => p.every((z) => z.re < -1e-9 * Math.max(1, cabs(z)));

export function freq(g: TF, w: number): Complex {
  const s = cx(0, w);
  const r = cdiv(polyValC(g.num, s), polyValC(g.den, s));
  return g.delay === 0 ? r : cmul(r, cx(Math.cos(w * g.delay), -Math.sin(w * g.delay)));
}

/** Steady-state gain; ±Infinity for an integrating system. */
export function dcGain(g: TF): number {
  const n = g.num[g.num.length - 1];
  const d = g.den[g.den.length - 1];
  return d === 0 ? Infinity * Math.sign(n || 1) : n / d;
}

/** Sign a controller gain needs so that feedback acts against the error. */
export function actionSign(g: TF): 1 | -1 {
  let i = g.num.length - 1;
  while (g.num[i] === 0) i--;
  return Math.sign(g.num[i]) * Math.sign(g.den[0]) >= 0 ? 1 : -1;
}

/** A representative time: the slowest pole, or the dead time if longer. */
export function timeScale(g: TF): number {
  const mags = roots(g.den).map(cabs).filter((m) => m > 1e-9);
  const slow = mags.length ? 1 / Math.min(...mags) : 1;
  return Math.max(slow, g.delay);
}

export interface Margins {
  /** Factor by which the gain can change before instability; Infinity if none. */
  gainMargin: number;
  /** Degrees; Infinity when the gain never crosses 1. */
  phaseMargin: number;
  /** Peak of |1/(1+L)|. Below about 2 is robust. */
  ms: number;
  wPhase: number;
  wGain: number;
}

export function freqRange(g: TF): [number, number] {
  const mags = [...roots(g.num), ...roots(g.den)].map(cabs).filter((m) => m > 1e-9);
  if (g.delay > 0) mags.push(1 / g.delay);
  if (!mags.length) mags.push(1);
  // High loop gain moves the crossover beyond the poles, so widen the top end.
  const rel = Math.max(1, degree(g.den) - degree(g.num));
  const hi = Math.max(...mags, Math.pow(Math.abs(g.num[0] / g.den[0]), 1 / rel));
  const lo = Math.min(...mags, hi);
  return [lo / 300, hi * 100];
}

function logGrid(lo: number, hi: number, n: number): number[] {
  const r = Math.log(hi / lo);
  return Array.from({ length: n }, (_, i) => lo * Math.exp((r * i) / (n - 1)));
}

function bisect(f: (w: number) => number, a: number, b: number): number {
  let fa = f(a);
  for (let i = 0; i < 80; i++) {
    const m = Math.sqrt(a * b);
    const fm = f(m);
    if (fa <= 0 === fm <= 0) {
      a = m;
      fa = fm;
    } else b = m;
  }
  return Math.sqrt(a * b);
}

/** Frequencies where the response crosses the negative real axis. */
export function phaseCrossovers(g: TF, points = 3000): number[] {
  const [lo, hi] = freqRange(g);
  const ws = logGrid(lo, hi, points);
  const found: number[] = [];
  let prev = freq(g, ws[0]);
  for (let i = 1; i < ws.length; i++) {
    const cur = freq(g, ws[i]);
    // The relative floor stops rounding noise on ±180° asymptotes from counting.
    const real = (z: Complex) => Math.abs(z.im) > 1e-9 * cabs(z);
    if (prev.re < 0 && cur.re < 0 && prev.im * cur.im < 0 && real(prev) && real(cur)) {
      found.push(bisect((w) => freq(g, w).im, ws[i - 1], ws[i]));
      if (found.length >= 40) break;
    }
    prev = cur;
  }
  return found;
}

export function sensitivityPeak(loop: TF, points = 1500): number {
  const s = (w: number) => {
    const l = freq(loop, w);
    return 1 / Math.hypot(1 + l.re, l.im);
  };
  const [lo, hi] = freqRange(loop);
  const ws = logGrid(lo, hi, points);
  let best = 0;
  let at = 0;
  ws.forEach((w, i) => {
    const v = s(w);
    if (v > best) {
      best = v;
      at = i;
    }
  });
  let a = ws[Math.max(0, at - 1)];
  let b = ws[Math.min(ws.length - 1, at + 1)];
  for (let i = 0; i < 40; i++) {
    const m1 = a + (b - a) / 3;
    const m2 = b - (b - a) / 3;
    if (s(m1) < s(m2)) a = m1;
    else b = m2;
  }
  return Math.max(best, s((a + b) / 2));
}

/** Frequencies where the gain is 1. */
export function gainCrossovers(g: TF, points = 3000): number[] {
  const [lo, hi] = freqRange(g);
  const ws = logGrid(lo, hi, points);
  const f = (w: number) => Math.log(cabs(freq(g, w)));
  const found: number[] = [];
  let prev = f(ws[0]);
  for (let i = 1; i < ws.length; i++) {
    const cur = f(ws[i]);
    if (prev <= 0 !== cur <= 0) found.push(bisect(f, ws[i - 1], ws[i]));
    prev = cur;
  }
  return found;
}

export function margins(loop: TF): Margins {
  let gainMargin = Infinity;
  let wPhase = NaN;
  for (const w of phaseCrossovers(loop)) {
    const gm = 1 / cabs(freq(loop, w));
    if (Math.abs(Math.log(gm)) < Math.abs(Math.log(gainMargin))) {
      gainMargin = gm;
      wPhase = w;
    }
  }
  let phaseMargin = Infinity;
  let wGain = NaN;
  for (const w of gainCrossovers(loop)) {
    const z = freq(loop, w);
    let pm = 180 + (Math.atan2(z.im, z.re) * 180) / Math.PI;
    if (pm > 180) pm -= 360;
    if (Math.abs(pm) < Math.abs(phaseMargin)) {
      phaseMargin = pm;
      wGain = w;
    }
  }
  return { gainMargin, phaseMargin, ms: sensitivityPeak(loop), wPhase, wGain };
}
