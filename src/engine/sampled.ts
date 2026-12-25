import { resonances, turnsAround } from './frequency';
import { type Complex, cabs, cadd, cdiv, cmul, cx, polyFromRoots, polyValC, roots } from './poly';
import { type LoopOptions, type LoopResult } from './simulate';
import { type Matrix, expm, ss2tf, tf2ss, zeros } from './statespace';
import { type PID, type TF, filterTime, freqRange, tf, timeScale } from './tf';

/*
 * PID as a computer runs it: read the output every h seconds, compute, and hold
 * the control until the next reading. Integral and derivative use backward
 * differences. The plant is propagated exactly, dead time included.
 */

/** Exact change of state over dt with a constant input: x → Φx + Γu. */
function hold(A: Matrix, B: Matrix, dt: number): { Phi: Matrix; Gam: Matrix } {
  const n = A.length;
  const M = zeros(n + 1, n + 1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) M[i][j] = A[i][j] * dt;
    M[i][n] = B[i][0] * dt;
  }
  const E = expm(M);
  return { Phi: E.slice(0, n).map((r) => r.slice(0, n)), Gam: E.slice(0, n).map((r) => [r[n]]) };
}

/** Split dead time into whole samples and a remainder below h. */
function splitDelay(L: number, h: number): { d: number; r: number } {
  const d = Math.floor(L / h + 1e-9);
  return { d, r: Math.max(0, L - d * h) };
}

const MAX_SAMPLES = 40000;

/** Simulate the loop with a controller that samples every `h` seconds. */
export function simulateSampled(o: LoopOptions, h: number): LoopResult {
  const { plant, pid, duration } = o;
  const step = o.step ?? 1;
  const { A, B, C } = tf2ss(plant);
  const n = A.length;
  const { d, r } = splitDelay(plant.delay, h);
  const distFrom = (o.disturbanceAt ?? Infinity) + plant.delay;
  const uMin = o.uMin ?? -Infinity;
  const uMax = o.uMax ?? Infinity;
  const aw = (Number.isFinite(uMin) || Number.isFinite(uMax)) && (o.antiWindup ?? true);
  const tt = pid.ki !== 0 ? Math.max(Math.abs(pid.kp / pid.ki) / 2, h) : 1;
  const tau = filterTime(pid);
  const count = Math.min(MAX_SAMPLES, Math.ceil(duration / h - 1e-9));
  const fine = Math.max(duration / (o.minSteps ?? 1500), h / 400);
  // Within a sample the delayed control changes once, after r seconds.
  const parts = [r, h - r].map((len) => {
    const steps = len > 1e-9 * h ? Math.max(1, Math.ceil(len / fine)) : 0;
    return { steps, dt: steps ? len / steps : 0, ...hold(A, B, steps ? len / steps : 0) };
  });

  const t: number[] = [];
  const y: number[] = [];
  const u: number[] = [];
  const measured: number[] = [];
  const past: number[] = []; // control at each sample
  let x = new Array<number>(n).fill(0);
  const out = () => x.reduce((s, v, i) => s + C[0][i] * v, 0);
  let sum = 0;
  let dTerm = 0;
  let dLast = 0;
  let uNow = 0;
  let noise = 0;
  let diverged = false;
  const push = (time: number) => {
    const v = out();
    t.push(time);
    y.push(v);
    u.push(uNow);
    measured.push(v + noise);
  };
  for (let k = 0; k < count && !diverged; k++) {
    const t0 = k * h;
    if (o.noise) noise = o.noise.values[Math.floor(t0 / o.noise.every + 1e-6)] ?? 0;
    const ym = out() + noise;
    const e = step - ym;
    const dIn = (o.derivativeOnMeasurement ? 0 : step) - ym;
    if (pid.kd !== 0) dTerm = (tau * dTerm + pid.kd * (dIn - dLast)) / (tau + h);
    dLast = dIn;
    sum += pid.ki * h * e;
    const raw = pid.kp * e + sum + dTerm;
    const next = Math.min(uMax, Math.max(uMin, raw));
    if (aw && pid.ki !== 0) sum += ((next - raw) * h) / tt;
    // Two points at the same time draw the jump as a vertical line.
    if (k > 0) push(t0);
    uNow = next;
    push(t0);
    past.push(uNow);
    let time = t0;
    parts.forEach((p, i) => {
      const held = past[k - d - (i === 0 ? 1 : 0)] ?? 0;
      for (let j = 0; j < p.steps && !diverged; j++) {
        const w = held + (time >= distFrom - p.dt / 2 ? (o.disturbance ?? 0) : 0);
        x = x.map((_, a) => p.Phi[a].reduce((s, v, b) => s + v * x[b], p.Gam[a][0] * w));
        time += p.dt;
        const last = i === 1 && j === p.steps - 1;
        if (!last || k === count - 1) push(last ? (k + 1) * h : time);
        if (!(Math.abs(out()) < 1e6 * Math.max(1, Math.abs(step)))) diverged = true;
      }
    });
  }
  const uArr = Float64Array.from(u);
  return {
    t: Float64Array.from(t), y: Float64Array.from(y), u: uArr, uBefore: uArr, measured: Float64Array.from(measured),
    diverged, coarse: count * h < duration * (1 - 1e-9),
  };
}

/** Loop gain that the sampled controller sees at each frequency up to half the sampling rate. */
export function sampledLoop(plant: TF, pid: PID, h: number): (w: number) => Complex {
  // Count time in samples, or in shorter units if the plant is much faster. The matrices then have entries of ordinary size.
  const n = plant.den.length - 1;
  const span = Math.sqrt(Math.max(1, h * Math.max(...roots(plant.den).map(cabs))));
  const unit = h / span;
  const lead = n - (plant.num.length - 1);
  const { A, B, C } = tf2ss(tf(plant.num.map((c, i) => c * unit ** (i + lead)), plant.den.map((c, i) => c * unit ** i)));
  const { d, r } = splitDelay(plant.delay, h);
  const whole = hold(A, B, span);
  const late = hold(A, B, span * (1 - r / h)); // new control acts for the last part of the sample
  const Ga = whole.Gam.map((v, i) => [v[0] - late.Gam[i][0]]);
  // Work in γ = z − 1. It tends to s·h as h shrinks, so nothing cancels.
  const E = whole.Phi.map((row, i) => row.map((v, j) => v - (i === j ? 1 : 0)));
  // Each integrator is a root at γ = 0 exactly. Rounding would move it a little, which matters at low frequency.
  let atOne = 0;
  while (plant.den[n - atOne] === 0) atOne++;
  const pulse = (G: Matrix) => {
    const p = ss2tf({ A: E, B: G, C, D: 0 });
    return { num: p.num, den: p.den.map((c, i) => (i > n - atOne ? 0 : c)) };
  };
  const gb = pulse(late.Gam);
  const ga = r > 1e-9 * h ? pulse(Ga) : null;
  const tau = filterTime(pid);
  return (w) => {
    const half = (w * h) / 2;
    const z = cx(Math.cos(2 * half), Math.sin(2 * half));
    const g = cmul(cx(2 * Math.sin(half)), cx(-Math.sin(half), Math.cos(half)));
    let G = cdiv(polyValC(gb.num, g), polyValC(gb.den, g));
    if (ga) G = cadd(G, cdiv(cdiv(polyValC(ga.num, g), polyValC(ga.den, g)), z));
    if (d > 0) G = cmul(G, cx(Math.cos(w * h * d), -Math.sin(w * h * d)));
    let c = cx(pid.kp);
    if (pid.ki !== 0) c = cadd(c, cdiv(cmul(cx(pid.ki * h), z), g));
    if (pid.kd !== 0) c = cadd(c, cdiv(cmul(cx(pid.kd), g), cadd(cmul(cx(tau), g), cmul(cx(h), z))));
    return cmul(c, G);
  };
}

/** Whether the sampled loop is stable, by a Nyquist count around the unit circle. */
export function isSampledStable(plant: TF, pid: PID, h: number): boolean {
  // A plant zero at the origin hides the integrator from the output, but it still drifts.
  if (pid.ki !== 0 && plant.num[plant.num.length - 1] === 0) return false;
  let poles = roots(plant.den);
  // A plant that grows this much between readings leaves no digits for the count, and no
  // margin for a controller: the gain would have to be right to better than one percent.
  if (poles.reduce((sum, p) => sum + Math.max(0, p.re), 0) * h > Math.log(1000)) return false;
  const top = Math.max(...poles.map(cabs), 1e-300);
  const atOrigin = (p: Complex) => cabs(p) <= 1e-9 * top;
  let g = plant;
  if (poles.some((p) => !atOrigin(p) && Math.abs(p.re) < 1e-9 * cabs(p))) {
    // Undamped poles sit on the contour. A trace of damping moves them off it.
    poles = poles.map((p) => (Math.abs(p.re) < 1e-9 * cabs(p) ? cx(-1e-6 * cabs(p), p.im) : p));
    g = tf(plant.num, polyFromRoots(poles).map((c) => c * plant.den[0]), plant.delay);
  }
  const open = poles.filter((p) => !atOrigin(p) && p.re > 0).length;
  const atOne = poles.filter(atOrigin).length + (pid.ki !== 0 ? 1 : 0);
  const hi = Math.PI / h;
  const lo = Math.min(freqRange(plant)[0] * 1e-3, pid.ki !== 0 && pid.kp !== 0 ? Math.abs(pid.ki / pid.kp) * 1e-3 : Infinity, hi * 1e-4);
  // Above half the sampling rate, a resonance shows up folded back.
  const fold = (w: number) => Math.abs(w - 2 * hi * Math.round(w / (2 * hi)));
  const marks = resonances(poles).flat().map(fold);
  const turns = turnsAround(sampledLoop(g, pid, h), lo, hi, atOne, 400, plant.delay, marks);
  return turns !== null && open - turns === 0;
}

/**
 * Longest sample time that keeps the loop stable: the first one, going up, where
 * stability is lost. Infinity if that never happens, 0 if fast sampling is unstable too.
 */
export function longestSampleTime(plant: TF, pid: PID): number {
  const scale = timeScale(plant) + plant.delay;
  const ok = (h: number) => isSampledStable(plant, pid, h);
  let a = scale * 1e-4;
  if (!ok(a)) return 0;
  const ratio = 1.6;
  for (let b = a * ratio; b < scale * 100; b *= ratio) {
    if (ok(b)) {
      a = b;
      continue;
    }
    for (let i = 0; i < 20; i++) {
      const m = Math.sqrt(a * b);
      if (ok(m)) a = m;
      else b = m;
    }
    return a;
  }
  return Infinity;
}

/** Margins of the sampled loop, up to half the sampling rate. */
export function sampledMargins(loop: (w: number) => Complex, lo: number, h: number): { gainMargin: number; phaseMargin: number; ms: number } {
  const hi = Math.PI / h;
  const n = 3000;
  let gainMargin = Infinity;
  let phaseMargin = Infinity;
  let ms = 0;
  const cross = (f: (l: Complex) => number, a: number, b: number) => {
    const sa = f(loop(a)) > 0;
    for (let i = 0; i < 50; i++) {
      const m = Math.sqrt(a * b);
      if (f(loop(m)) > 0 === sa) a = m;
      else b = m;
    }
    return loop(Math.sqrt(a * b));
  };
  const keep = (l: Complex) => {
    const g = 1 / cabs(l);
    if (l.re < 0 && Math.abs(Math.log(g)) < Math.abs(Math.log(gainMargin))) gainMargin = g;
  };
  let wPrev = Math.min(lo, hi * 1e-4);
  const start = wPrev;
  let prev = loop(wPrev);
  for (let i = 1; i <= n; i++) {
    const w = i === n ? hi : start * Math.pow(hi / start, i / n);
    const l = loop(w);
    ms = Math.max(ms, 1 / Math.hypot(1 + l.re, l.im));
    if (prev.im > 0 !== l.im > 0 && i < n) keep(cross((q) => q.im, wPrev, w));
    if (cabs(prev) > 1 !== cabs(l) > 1) {
      const q = cross((v) => cabs(v) - 1, wPrev, w);
      let pm = 180 + (Math.atan2(q.im, q.re) * 180) / Math.PI;
      if (pm > 180) pm -= 360;
      if (Math.abs(pm) < Math.abs(phaseMargin)) phaseMargin = pm;
    }
    prev = l;
    wPrev = w;
  }
  keep(prev); // at half the sampling rate the loop gain is real
  return { gainMargin, phaseMargin, ms };
}
