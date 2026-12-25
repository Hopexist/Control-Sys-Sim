import { cabs, degree } from './poly';
import {
  type PID, type TF, closedLoopPoles, filterTime, isStable, maxRe, pidTF, series, tf, timeScale,
} from './tf';

export interface LoopOptions {
  plant: TF;
  pid: PID;
  /** Setpoint step size, applied at t = 0. */
  step?: number;
  /** Extra plant input, added from `disturbanceAt` onward. */
  disturbance?: number;
  disturbanceAt?: number;
  duration: number;
  /** Act on the measurement instead of the error, which avoids derivative kick. */
  derivativeOnMeasurement?: boolean;
  /** Actuator limits; omit for a linear loop. */
  uMin?: number;
  uMax?: number;
  antiWindup?: boolean;
  /** Smallest number of time steps. More are used when the dynamics need it. */
  minSteps?: number;
  maxSteps?: number;
  /** Measurement noise: one value per interval of `every` seconds, held in between. */
  noise?: { every: number; values: ArrayLike<number> };
}

export interface LoopResult {
  t: Float64Array;
  y: Float64Array;
  u: Float64Array;
  /** Control just before each sample. Noise makes `u` jump there; without noise the two are equal. */
  uBefore: Float64Array;
  /** Output with the measurement noise on it. */
  measured: Float64Array;
  /** The response grew past any useful range and the run stopped early. */
  diverged: boolean;
  /** The step limit was too coarse for the fastest dynamics. */
  coarse: boolean;
}

const DIVERGED = 1e6;

/** Monic denominator, and a numerator padded to the state count (companion form). */
function companion(g: TF) {
  const n = degree(g.den);
  const a = Float64Array.from(g.den.slice(1), (c) => c / g.den[0]);
  const c = new Float64Array(n);
  g.num.forEach((v, i) => (c[n - g.num.length + i] = v / g.den[0]));
  return { n, a, c };
}

/**
 * Simulate the PID loop with fixed-step RK4.
 *
 * Dead time is exact: the time step divides it, so every delayed input the
 * integrator needs has already been computed.
 */
export function simulateLoop(o: LoopOptions): LoopResult {
  const { plant, pid, duration } = o;
  const step = o.step ?? 1;
  const dist = o.disturbance ?? 0;
  const distAt = o.disturbanceAt ?? Infinity;
  let L = plant.delay;
  const uMin = o.uMin ?? -Infinity;
  const uMax = o.uMax ?? Infinity;
  const limited = Number.isFinite(uMin) || Number.isFinite(uMax);
  const aw = limited && (o.antiWindup ?? true);
  const dKick = o.derivativeOnMeasurement ? 0 : step;

  let tau = filterTime(pid);
  const fastPlant = Math.max(0, ...closedLoopPoles(tf([0], plant.den)).map(cabs));
  const loop = series(pidTF(pid), tf(plant.num, plant.den));
  const fastParts = Math.max(fastPlant, tau > 0 ? 1 / tau : 0);
  const fastLoop = Math.max(fastParts, ...closedLoopPoles(loop).map(cabs));
  const maxSteps = o.maxSteps ?? 40000;
  const stepsFor = (speed: number) => Math.max(o.minSteps ?? 1500, Math.ceil((duration * speed) / 0.4));
  // A delay far below the step that the loop needs without it changes nothing visible, and would force millions of steps.
  if (L < duration / Math.min(stepsFor(fastLoop), maxSteps) / 20) L = 0;
  // With dead time the loop's own poles do not bound the speed; the parts do.
  const wanted = stepsFor(L === 0 ? fastLoop : fastParts);
  const coarse = wanted > maxSteps;
  let dt = duration / Math.min(wanted, maxSteps);
  // Put the noise jumps on step boundaries.
  if (o.noise && L === 0 && o.noise.every > dt) dt = o.noise.every / Math.ceil(o.noise.every / dt - 1e-9);
  let m = 0;
  if (L > 0) {
    m = Math.max(1, Math.ceil(L / dt - 1e-9));
    dt = L / m;
  }
  const steps = Math.max(2, Math.ceil(duration / dt - 1e-9));
  if (tau > 0) tau = Math.max(tau, dt / 2);
  // Back-calculation time constant for anti-windup.
  const tt = pid.ki !== 0 ? Math.max(Math.abs(pid.kp / pid.ki) / 2, 2 * dt) : 1;

  const hold = o.noise ? Math.max(1, Math.round(o.noise.every / dt)) : 1;
  const noiseAt = (k: number) => (o.noise ? (o.noise.values[Math.floor(k / hold)] ?? 0) : 0);

  const { n, a, c } = companion(plant);
  const N = n + 2; // plant states, integral term, derivative filter state
  const x = new Float64Array(N);
  const t = new Float64Array(steps + 1);
  const y = new Float64Array(steps + 1);
  const u = new Float64Array(steps + 1);
  // Control at the end of each step, before the noise jumps. Differs from u only with noise.
  const uEnd = o.noise ? new Float64Array(steps + 1) : u;
  const kDist = Number.isFinite(distAt) ? Math.round(distAt / dt) : Infinity;

  const out = (s: Float64Array) => {
    let v = 0;
    for (let i = 0; i < n; i++) v += c[i] * s[i];
    return v;
  };
  const raw = (s: Float64Array, yy: number) =>
    pid.kp * (step - yy) + s[n] + (tau > 0 ? (pid.kd / tau) * (dKick - yy - s[n + 1]) : 0);
  const clamp = (v: number) => (v < uMin ? uMin : v > uMax ? uMax : v);

  const deriv = (s: Float64Array, delayed: number, d: number, dx: Float64Array) => {
    const yy = out(s) + e;
    const ur = raw(s, yy);
    const us = clamp(ur);
    let acc = (m > 0 ? delayed : us) + d;
    for (let i = 0; i < n; i++) acc -= a[i] * s[i];
    dx[0] = acc;
    for (let i = 1; i < n; i++) dx[i] = s[i - 1];
    dx[n] = pid.ki * (step - yy) + (aw && pid.ki !== 0 ? (us - ur) / tt : 0);
    dx[n + 1] = tau > 0 ? (dKick - yy - s[n + 1]) / tau : 0;
  };

  const k1 = new Float64Array(N);
  const k2 = new Float64Array(N);
  const k3 = new Float64Array(N);
  const k4 = new Float64Array(N);
  const tmp = new Float64Array(N);
  const measured = o.noise ? new Float64Array(steps + 1) : y;
  let diverged = false;
  let used = steps;
  let e = noiseAt(0); // noise during the current step
  u[0] = clamp(raw(x, e));
  measured[0] = e;
  for (let k = 0; k < steps; k++) {
    const j = k - m;
    // The controller output jumps at t = 0, so a step that ends there sees zero.
    const w0 = m > 0 && j >= 0 ? u[j] : 0;
    const w1 = m > 0 && j >= 0 ? uEnd[j + 1] : 0;
    const wm = (w0 + w1) / 2;
    const d = k >= kDist + m ? dist : 0;
    deriv(x, w0, d, k1);
    for (let i = 0; i < N; i++) tmp[i] = x[i] + (dt / 2) * k1[i];
    deriv(tmp, wm, d, k2);
    for (let i = 0; i < N; i++) tmp[i] = x[i] + (dt / 2) * k2[i];
    deriv(tmp, wm, d, k3);
    for (let i = 0; i < N; i++) tmp[i] = x[i] + dt * k3[i];
    deriv(tmp, w1, d, k4);
    for (let i = 0; i < N; i++) x[i] += (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    const yy = out(x);
    t[k + 1] = (k + 1) * dt;
    y[k + 1] = yy;
    uEnd[k + 1] = clamp(raw(x, yy + e));
    e = noiseAt(k + 1);
    u[k + 1] = clamp(raw(x, yy + e));
    measured[k + 1] = yy + e;
    if (!(Math.abs(yy) < DIVERGED * Math.max(1, Math.abs(step)))) {
      diverged = true;
      used = Number.isFinite(yy) ? k + 1 : k;
      break;
    }
  }
  return {
    t: t.subarray(0, used + 1), y: y.subarray(0, used + 1), u: u.subarray(0, used + 1), uBefore: uEnd.subarray(0, used + 1), measured: measured.subarray(0, used + 1), diverged, coarse,
  };
}

/** Linear interpolation of samples; NaN past the end. */
export function sampleAt(t: ArrayLike<number>, y: ArrayLike<number>, x: number): number {
  const n = t.length;
  if (n === 0 || x > t[n - 1] * (1 + 1e-9)) return NaN;
  let a = 0;
  let b = n - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (t[m] <= x) a = m;
    else b = m;
  }
  const w = t[b] === t[a] ? 0 : (x - t[a]) / (t[b] - t[a]);
  return y[a] + Math.max(0, Math.min(1, w)) * (y[b] - y[a]);
}

/** Unit step response of the plant alone. */
export function stepPlant(g: TF, duration: number, minSteps = 2000): { t: Float64Array; y: Float64Array } {
  // Zero feedback gain with a unit input disturbance is exactly an open-loop step.
  const r = simulateLoop({
    plant: g, pid: { kp: 0, ki: 0, kd: 0, n: 10 }, step: 0, disturbance: 1, disturbanceAt: 0, duration, minSteps,
  });
  return { t: r.t, y: r.y };
}

export interface StepMetrics {
  /** 10 % to 90 % of the target. */
  riseTime: number;
  /** Time after which the response stays within 2 % of the target. */
  settlingTime: number;
  /** Percent beyond the target. */
  overshoot: number;
  peak: number;
  peakTime: number;
  /** Target minus the last value. */
  steadyStateError: number;
  iae: number;
  ise: number;
  itae: number;
}

/** Metrics for a step to `target` over samples up to `until`. NaN means never reached. */
export function stepMetrics(t: ArrayLike<number>, y: ArrayLike<number>, target = 1, until = Infinity): StepMetrics {
  let n = t.length;
  while (n > 2 && t[n - 1] > until + 1e-9) n--;
  const cross = (level: number) => {
    for (let i = 1; i < n; i++) {
      const a = y[i - 1] / target;
      const b = y[i] / target;
      if (b >= level && a < level) return t[i - 1] + ((level - a) / (b - a)) * (t[i] - t[i - 1]);
    }
    return NaN;
  };
  let peak = -Infinity;
  let peakTime = 0;
  let last = -1;
  let iae = 0;
  let ise = 0;
  let itae = 0;
  for (let i = 0; i < n; i++) {
    const r = y[i] / target;
    if (r > peak) {
      peak = r;
      peakTime = t[i];
    }
    if (Math.abs(r - 1) > 0.02) last = i;
    if (i > 0) {
      const h = t[i] - t[i - 1];
      const e0 = Math.abs(target - y[i - 1]);
      const e1 = Math.abs(target - y[i]);
      iae += (h * (e0 + e1)) / 2;
      ise += (h * (e0 * e0 + e1 * e1)) / 2;
      itae += (h * (t[i - 1] * e0 + t[i] * e1)) / 2;
    }
  }
  let settlingTime = NaN;
  if (last < 0) settlingTime = 0;
  else if (last < n - 1) {
    const a = Math.abs(y[last] / target - 1);
    const b = Math.abs(y[last + 1] / target - 1);
    settlingTime = t[last] + ((a - 0.02) / (a - b)) * (t[last + 1] - t[last]);
  }
  return {
    riseTime: cross(0.9) - cross(0.1),
    settlingTime,
    overshoot: Math.max(0, (peak - 1) * 100),
    peak: peak * target,
    peakTime,
    steadyStateError: target - y[n - 1],
    iae,
    ise,
    itae,
  };
}

/** Round up to 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ. */
export function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => f <= s * (1 + 1e-9)) ?? 10) * p;
}

/** A plot length that shows the whole transient of this loop. */
export function autoDuration(plant: TF, pid: PID, derivativeOnMeasurement = true): number {
  const base = timeScale(plant);
  const poles = closedLoopPoles(series(pidTF(pid), plant));
  if (!isStable(poles)) {
    const re = maxRe(poles);
    const w = Math.max(...poles.filter((p) => p.re >= re - 1e-9).map(cabs));
    // Long enough to see growth, short enough that the early shape is visible.
    const growth = re > 1e-6 ? 3 / re : Infinity;
    return niceCeil(Math.min(Math.max(growth, w > 0 ? 12 / w : 0), 40 * base));
  }
  const trial = Math.min(Math.max(10 / -maxRe(poles), 4 * base), 60 * base);
  const r = simulateLoop({ plant, pid, duration: trial, derivativeOnMeasurement, minSteps: 800, maxSteps: 8000 });
  // Settling is judged against the final value, so a loop without integral
  // action, which never reaches the setpoint, still gets a sensible length.
  const end = r.y[r.y.length - 1];
  if (Math.abs(end) < 1e-6) return niceCeil(trial);
  const ts = stepMetrics(r.t, r.y, end).settlingTime;
  return niceCeil(Math.min(Math.max((ts || trial) * 1.6, base, 4 * plant.delay), trial));
}
