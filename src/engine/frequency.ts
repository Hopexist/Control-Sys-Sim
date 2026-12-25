import { type Complex, cabs, roots } from './poly';
import { type Margins, type TF, closedLoopPoles, freq, freqRange, gainCrossovers, isStable, phaseCrossovers } from './tf';

const DEG = 180 / Math.PI;

export interface Bode {
  w: Float64Array;
  /** Magnitude in decibels. */
  db: Float64Array;
  /** Continuous phase in degrees, dead time included exactly. */
  phase: Float64Array;
  re: Float64Array;
  im: Float64Array;
}

/**
 * Phase in degrees without jumps, as the sum of the angle each pole and zero
 * contributes. An integrator counts −90° and a positive constant 0°.
 */
export function phaseFunction(g: TF): (w: number) => number {
  const zeros = roots(g.num);
  const poles = roots(g.den);
  const lead = Math.sign(g.num[0]) * Math.sign(g.den[0]) < 0 ? -180 : 0;
  // Principal angle of jw − r, taken so that it is continuous in w for w > 0:
  // roots left of the axis run up to 90°, roots right of it run down to 90°.
  const angle = (w: number, r: Complex) => {
    const a = Math.atan2(w - r.im, -r.re) * DEG;
    return r.re > 0 && a < 0 ? a + 360 : a;
  };
  const raw = (w: number) =>
    lead + zeros.reduce((s, z) => s + angle(w, z), 0) - poles.reduce((s, p) => s + angle(w, p), 0) - w * g.delay * DEG;
  // Roots right of the axis can add whole turns; remove those, but keep the −90°
  // of each integrator, so that three of them read −270° and not 90°.
  const origin = (z: Complex[]) => z.filter((r) => cabs(r) <= 1e-9).length;
  const mags = [...zeros, ...poles].map(cabs).filter((m) => m > 1e-9);
  const start = raw(mags.length ? Math.min(...mags) * 1e-4 : 1e-4) + 90 * (origin(poles) - origin(zeros));
  const turns = Math.ceil((start - 91) / 360) * 360;
  return (w) => raw(w) - turns;
}

/** Whole-decade range that shows every corner and crossover. */
export function bodeRange(g: TF, m: Pick<Margins, 'wPhase' | 'wGain'>): [number, number] {
  const marks = [...roots(g.num), ...roots(g.den)].map(cabs).filter((v) => v > 1e-9);
  if (g.delay > 0) marks.push(1 / g.delay);
  for (const w of [m.wPhase, m.wGain]) if (Number.isFinite(w)) marks.push(w);
  if (!marks.length) marks.push(1);
  const lo = Math.floor(Math.log10(Math.min(...marks)) - 0.7);
  const hi = Math.ceil(Math.log10(Math.max(...marks)) + 0.7);
  return [Math.pow(10, lo), Math.pow(10, hi)];
}

export function bode(g: TF, lo: number, hi: number, points = 800): Bode {
  const make = () => new Float64Array(points);
  const out: Bode = { w: make(), db: make(), phase: make(), re: make(), im: make() };
  const phase = phaseFunction(g);
  for (let i = 0; i < points; i++) {
    const w = lo * Math.pow(hi / lo, i / (points - 1));
    const z = freq(g, w);
    out.w[i] = w;
    out.re[i] = z.re;
    out.im[i] = z.im;
    out.db[i] = 20 * Math.log10(cabs(z));
    out.phase[i] = phase(w);
  }
  return out;
}

/** Highest frequency where the closed loop still passes 70.7 % (−3 dB); NaN if it never does. */
export function bandwidth(loop: TF): number {
  const t = (w: number) => {
    const l = freq(loop, w);
    return cabs(l) / Math.hypot(1 + l.re, l.im) - Math.SQRT1_2;
  };
  const [lo, hi] = freqRange(loop);
  const n = 4000;
  const at = (i: number) => hi * Math.pow(lo / hi, i / n);
  for (let i = 1; i <= n; i++) {
    if (t(at(i)) > 0) {
      let a = at(i);
      let b = at(i - 1);
      for (let k = 0; k < 60; k++) {
        const m = Math.sqrt(a * b);
        if (t(m) > 0) a = m;
        else b = m;
      }
      return Math.sqrt(a * b);
    }
  }
  return NaN;
}

export interface NyquistCount {
  /** Unstable poles of the open loop, not counting integrators. */
  open: number;
  /** Net counterclockwise turns of the curve around −1. */
  turns: number;
  /** Unstable poles of the closed loop: open − turns. */
  closed: number;
}

/**
 * Nyquist criterion with dead time exact, so it needs no Padé approximation.
 * Null when the loop has undamped open-loop poles or passes through −1.
 */
export function nyquistCount(loop: TF): NyquistCount | null {
  const poles = roots(loop.den);
  const scale = Math.max(...poles.map(cabs), 1e-9);
  const atZero = poles.filter((p) => cabs(p) <= 1e-9 * scale).length;
  if (poles.some((p) => cabs(p) > 1e-9 * scale && Math.abs(p.re) < 1e-9 * cabs(p))) return null;
  const open = poles.filter((p) => p.re > 0 && cabs(p) > 1e-9 * scale).length;

  const [lo, hi] = freqRange(loop);
  // With integrators, start low enough that the curve is on its asymptote.
  const turns = turnsAround((w) => freq(loop, w), lo * 1e-3, hi, atZero);
  return turns === null ? null : { open, turns, closed: open - turns };
}

/**
 * Net counterclockwise turns around −1 of a curve and its mirror image, with a
 * detour around `atZero` poles where the sweep starts. Null if it meets −1.
 */
export function turnsAround(curve: (w: number) => Complex, lo: number, hi: number, atZero: number, n = 4000): number | null {
  const angle = (w: number) => {
    const l = curve(w);
    return Math.atan2(l.im, 1 + l.re);
  };
  const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  let ok = true;
  const sweep = (a: number, fa: number, b: number, fb: number, depth: number): number => {
    const d = wrap(fb - fa);
    if (Math.abs(d) < 0.4) return d;
    if (depth > 40) {
      ok = false;
      return d;
    }
    const m = Math.sqrt(a * b);
    const fm = angle(m);
    return sweep(a, fa, m, fm, depth + 1) + sweep(m, fm, b, fb, depth + 1);
  };
  let total = 0;
  let w = lo;
  let f = angle(w);
  for (let i = 1; i <= n; i++) {
    const w2 = i === n ? hi : lo * Math.pow(hi / lo, i / n);
    const f2 = angle(w2);
    total += sweep(w, f, w2, f2, 0);
    w = w2;
    f = f2;
  }
  // The detour around poles at the origin turns the curve by −180° for each.
  const exact = (2 * total - atZero * Math.PI) / (2 * Math.PI);
  const turns = Math.round(exact);
  return !ok || Math.abs(exact - turns) > 0.1 ? null : turns || 0;
}

/** Closed-loop stability, by the exact Nyquist count where it applies. */
export function isLoopStable(loop: TF): boolean {
  const c = nyquistCount(loop);
  return c ? c.closed === 0 : isStable(closedLoopPoles(loop));
}

/** Factors by which the gain can fall and rise before stability is lost: 0 and Infinity mean no limit. */
export function gainRange(loop: TF): [number, number] {
  const gms = phaseCrossovers(loop).map((w) => 1 / cabs(freq(loop, w)));
  return [Math.max(0, ...gms.filter((g) => g < 1)), Math.min(Infinity, ...gms.filter((g) => g > 1))];
}

/** Extra dead time that brings a stable loop to the edge of instability; Infinity if none does. */
export function delayMargin(loop: TF): number {
  // Every gain crossover counts: a fast one can run out of time before the one
  // with the smallest phase margin does.
  return Math.min(Infinity, ...gainCrossovers(loop).map((w) => {
    const z = freq(loop, w);
    const lag = Math.PI + Math.atan2(z.im, z.re); // turn left before −180°, in 0…2π
    return lag / w;
  }));
}
