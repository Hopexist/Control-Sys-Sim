import { cabs, roots } from './poly';
import { simulateLoop, stepPlant } from './simulate';
import {
  type PID, type TF, actionSign, closedLoopPoles, dcGain, freq, isStable, maxRe, phaseCrossovers, pidTF,
  sensitivityPeak, series, tf, timeScale,
} from './tf';

export type Structure = 'P' | 'PI' | 'PID';

/** Outcome of a rule: gains, or the reason the rule does not apply. */
export type RuleResult = { ok: true; pid: PID } | { ok: false; reason: string };

export interface Ultimate {
  /** Gain at which proportional control oscillates without decay. */
  ku: number;
  /** Period of that oscillation. */
  tu: number;
}

/** Find the ultimate gain and period, or null if proportional gain never causes sustained oscillation. */
export function ultimate(g: TF): Ultimate | null {
  const sign = actionSign(g);
  const plant = tf(g.num.map((c) => c * sign), g.den, g.delay);
  const stableAt = (k: number) => isStable(closedLoopPoles(series(tf([k], [1]), plant), 6));
  const found = phaseCrossovers(plant)
    .map((w) => ({ ku: 1 / cabs(freq(plant, w)), tu: (2 * Math.PI) / w }))
    .sort((a, b) => a.ku - b.ku);
  for (const u of found) {
    if (stableAt(u.ku * 0.98) && !stableAt(u.ku * 1.02)) return { ku: u.ku * sign, tu: u.tu };
  }
  return null;
}

export interface Reaction {
  /** Apparent dead time: where the steepest tangent meets zero. */
  deadTime: number;
  /** Steepest slope of the unit step response. */
  slope: number;
}

/** Read the open-loop step response the way the reaction-curve method does. */
export function reactionCurve(g: TF): Reaction | { reason: string } {
  const poles = roots(g.den);
  const tol = 1e-9;
  if (poles.some((p) => p.re > tol)) return { reason: 'the plant is unstable, so it has no open-loop step test' };
  const atZero = poles.filter((p) => cabs(p) <= tol).length;
  if (atZero > 1 || poles.some((p) => Math.abs(p.re) <= tol && Math.abs(p.im) > tol)) {
    return { reason: 'the open-loop step response never takes a steady slope' };
  }
  const sign = actionSign(g);
  const { t, y } = stepPlant(g, 10 * timeScale(g) + g.delay, 6000);
  let slope = 0;
  let at = 0;
  let peak = 0;
  for (let i = 1; i < t.length; i++) {
    const r = (sign * (y[i] - y[i - 1])) / (t[i] - t[i - 1]);
    // Ignore changes at rounding level, so a flat slope is read where it starts.
    if (r > slope * (1 + 1e-7)) {
      slope = r;
      at = i;
    }
    peak = Math.max(peak, sign * y[i]);
  }
  if (atZero === 0 && peak > 1.05 * Math.abs(dcGain(g))) {
    return { reason: 'the open-loop step response oscillates, and the method needs an S-shaped one' };
  }
  const mid = (t[at] + t[at - 1]) / 2;
  const deadTime = mid - (sign * (y[at] + y[at - 1])) / 2 / slope;
  if (!Number.isFinite(deadTime)) return { reason: 'the open-loop step response is too abrupt to read a slope from' };
  if (deadTime < 1e-3 * timeScale(g)) {
    return { reason: 'the open-loop step response has no dead time, so the method asks for infinite gain' };
  }
  return { deadTime, slope: slope * sign };
}

/** Standard-form settings (Kp, Ti, Td) to parallel gains. */
const fromStandard = (kp: number, ti: number, td: number, n: number): PID => ({
  kp, ki: ti === Infinity ? 0 : kp / ti, kd: kp * td, n,
});

const NO_ULTIMATE = 'proportional gain alone never makes this plant oscillate steadily';

export function zieglerNicholsUltimate(g: TF, s: Structure, n = 10): RuleResult {
  const u = ultimate(g);
  if (!u) return { ok: false, reason: NO_ULTIMATE };
  const pid =
    s === 'P' ? fromStandard(0.5 * u.ku, Infinity, 0, n)
    : s === 'PI' ? fromStandard(0.45 * u.ku, u.tu / 1.2, 0, n)
    : fromStandard(0.6 * u.ku, u.tu / 2, u.tu / 8, n);
  return { ok: true, pid };
}

export function zieglerNicholsReaction(g: TF, s: Structure, n = 10): RuleResult {
  const r = reactionCurve(g);
  if ('reason' in r) return { ok: false, reason: r.reason };
  const L = r.deadTime;
  const k = 1 / (r.slope * L);
  const pid =
    s === 'P' ? fromStandard(k, Infinity, 0, n)
    : s === 'PI' ? fromStandard(0.9 * k, L / 0.3, 0, n)
    : fromStandard(1.2 * k, 2 * L, 0.5 * L, n);
  return { ok: true, pid };
}

/** A gentler variant of the ultimate-gain rule, defined for PI and PID only. */
export function tyreusLuyben(g: TF, s: Structure, n = 10): RuleResult {
  if (s === 'P') return { ok: false, reason: 'the rule covers PI and PID only' };
  const u = ultimate(g);
  if (!u) return { ok: false, reason: NO_ULTIMATE };
  const pid = s === 'PI'
    ? fromStandard(u.ku / 3.2, 2.2 * u.tu, 0, n)
    : fromStandard(u.ku / 2.2, 2.2 * u.tu, u.tu / 6.3, n);
  return { ok: true, pid };
}

/** First-order-plus-dead-time rule, aimed at a quarter-decay response to a load. */
export function cohenCoon(g: TF, s: Structure, n = 10): RuleResult {
  const r = reactionCurve(g);
  if ('reason' in r) return { ok: false, reason: r.reason };
  const gain = dcGain(g);
  if (!Number.isFinite(gain)) return { ok: false, reason: 'the plant integrates, and the rule needs one that settles' };
  if (gain === 0) return { ok: false, reason: 'the plant has no steady-state gain' };
  const L = r.deadTime;
  const x = L / (gain / r.slope); // dead time over time constant
  const k = 1 / (gain * x);
  const pid =
    s === 'P' ? fromStandard(k * (1 + x / 3), Infinity, 0, n)
    : s === 'PI' ? fromStandard(k * (0.9 + x / 12), (L * (30 + 3 * x)) / (9 + 20 * x), 0, n)
    : fromStandard(k * (4 / 3 + x / 4), (L * (32 + 6 * x)) / (13 + 8 * x), (4 * L) / (11 + 2 * x), n);
  return { ok: true, pid };
}

export interface HalfRule {
  /** k' = k/τ1, which stays finite for an integrating plant. */
  slope: number;
  /** Infinity for an integrating plant. */
  tau1: number;
  tau2: number;
  theta: number;
}

/** Reduce a plant to first (PI) or second order (PID) with Skogestad's half rule. */
export function halfRule(g: TF, order: 1 | 2): HalfRule | { reason: string } {
  const poles = roots(g.den);
  const zeros = roots(g.num);
  const tol = 1e-9;
  if (poles.some((p) => p.re > tol)) return { reason: 'the plant is unstable, and the rule covers stable ones' };
  if ([...poles, ...zeros].some((p) => Math.abs(p.im) > 1e-6 * cabs(p) && cabs(p) > tol)) {
    return { reason: 'the plant has complex poles or zeros, and the rule needs real ones' };
  }
  if (zeros.some((z) => z.re <= tol)) return { reason: 'the plant has a zero in the left half-plane, which this form of the rule leaves out' };
  const atZero = poles.filter((p) => cabs(p) <= tol).length;
  if (atZero > 1) return { reason: 'the plant has two or more integrators' };
  const lags = poles.filter((p) => cabs(p) > tol).map((p) => -1 / p.re).sort((a, b) => b - a);
  if (atZero) lags.unshift(Infinity);
  const last = (p: number[]) => [...p].reverse().find((c) => c !== 0)!;
  const k = last(g.num) / last(g.den);
  // Split the largest neglected lag between dead time and the smallest kept lag.
  const kept = lags.slice(0, order);
  const rest = lags.slice(order);
  const half = (rest[0] ?? 0) / 2;
  kept[kept.length - 1] += half;
  const theta = g.delay + half + rest.slice(1).reduce((a, b) => a + b, 0) + zeros.reduce((a, z) => a + 1 / z.re, 0);
  const tau1 = kept[0];
  return { slope: tau1 === Infinity ? k : k / tau1, tau1, tau2: kept[1] ?? 0, theta };
}

/** Skogestad's rule with the recommended closed-loop time constant, equal to the effective dead time. */
export function simc(g: TF, s: Structure, n = 10): RuleResult {
  if (s === 'P') return { ok: false, reason: 'the rule covers PI and PID only' };
  const m = halfRule(g, s === 'PI' ? 1 : 2);
  if ('reason' in m) return { ok: false, reason: m.reason };
  if (m.theta < 1e-3 * timeScale(g)) {
    return { ok: false, reason: 'the simplified plant has no dead time, so the rule asks for infinite gain' };
  }
  const kc = 1 / (m.slope * 2 * m.theta);
  const ti = Math.min(m.tau1, 8 * m.theta);
  // The rule is for the series form. Convert it to the ideal one.
  const f = 1 + m.tau2 / ti;
  return { ok: true, pid: fromStandard(kc * f, ti * f, m.tau2 / f, n) };
}

export type Criterion = 'ITAE' | 'IAE' | 'ISE';
export type Goal = 'both' | 'setpoint' | 'disturbance';

export interface OptimizeOptions {
  plant: TF;
  structure: Structure;
  criterion: Criterion;
  goal: Goal;
  /** Largest allowed sensitivity peak. */
  maxMs: number;
  /** Largest allowed |u| after a unit setpoint step. */
  maxU: number;
  duration: number;
  n?: number;
  derivativeOnMeasurement?: boolean;
  /** Extra starting points, usually the classical rules. */
  starts?: PID[];
}

export interface OptimizeResult {
  pid: PID;
  cost: number;
  /** Best cost of the starting points, for reference. */
  startCost: number;
  evaluations: number;
  /** Every constraint is met, to within 1 %. */
  feasible: boolean;
}

/** The integral criterion, with time restarting at the disturbance. */
export function criterionCost(t: ArrayLike<number>, y: ArrayLike<number>, kind: Criterion, distAt: number, goal: Goal): number {
  let sum = 0;
  for (let i = 1; i < t.length; i++) {
    const mid = (t[i] + t[i - 1]) / 2;
    const after = mid > distAt;
    if ((after && goal === 'setpoint') || (!after && goal === 'disturbance')) continue;
    const e = Math.abs(1 - (y[i] + y[i - 1]) / 2);
    const time = after ? mid - distAt : mid;
    sum += (kind === 'ITAE' ? time * e : kind === 'IAE' ? e : e * e) * (t[i] - t[i - 1]);
  }
  return sum;
}

/** Disturbance used for scoring: sized so that its steady effect is one unit, like the setpoint step. */
export function scoringDisturbance(g: TF): number {
  const k = dcGain(g);
  return Number.isFinite(k) && k !== 0 ? 1 / Math.abs(k) : 1;
}

/** Actuator budget used by default: ten times the effort that holds the setpoint. */
export function defaultMaxU(g: TF): number {
  const k = Math.abs(dcGain(g));
  return Number.isFinite(k) && k > 0 ? Number((10 / k).toPrecision(2)) : 10;
}

/**
 * Tune by direct search: score a coarse grid and the supplied starts, then run
 * Nelder–Mead on the logarithms of the gains from the best three.
 *
 * Constraints are exact penalties: far steeper than any gain in the criterion, near
 * the limit and far beyond it, where the score can fall with the square of the gain.
 * The search uses no random numbers, so the same input gives the same result.
 */
export function optimize(o: OptimizeOptions): OptimizeResult {
  const { plant, structure } = o;
  const n = o.n ?? 10;
  const sign = actionSign(plant);
  const T = o.duration;
  const dist = scoringDisturbance(plant);
  let evaluations = 0;

  const decode = (v: number[]): PID => ({
    kp: sign * Math.exp(v[0]),
    ki: structure === 'P' ? 0 : sign * Math.exp(v[1]),
    kd: structure === 'PID' ? sign * Math.exp(v[2]) : 0,
    n,
  });

  const assess = (pid: PID): { cost: number; violation: number } => {
    evaluations++;
    const loop = series(pidTF(pid), plant);
    const poles = closedLoopPoles(loop, 4);
    if (!isStable(poles)) return { cost: 1e9 * (1 + Math.min(1e3, Math.max(0, maxRe(poles)) * T)), violation: Infinity };
    const ms = sensitivityPeak(loop, 160);
    const withDist = o.goal !== 'setpoint';
    const r = simulateLoop({
      plant, pid, step: 1, duration: withDist ? 2 * T : T,
      disturbance: withDist ? dist : 0, disturbanceAt: withDist ? T : Infinity,
      derivativeOnMeasurement: o.derivativeOnMeasurement ?? true, minSteps: 500, maxSteps: 6000,
    });
    if (r.diverged) return { cost: 1e9, violation: Infinity };
    let peakU = 0;
    for (let i = 0; i < r.t.length && r.t[i] <= T; i++) peakU = Math.max(peakU, Math.abs(r.u[i]));
    const violation = Math.max(0, ms / o.maxMs - 1) + Math.max(0, peakU / o.maxU - 1);
    return { cost: criterionCost(r.t, r.y, o.criterion, T, o.goal) * (1 + 100 * violation) * (1 + violation) ** 3, violation };
  };
  const cost = (v: number[]) => (v.some((x) => Math.abs(x) > 25) ? 1e12 : assess(decode(v)).cost);

  const encode = (p: PID): number[] => {
    const kp = Math.abs(p.kp) || 1e-6;
    const v = [Math.log(kp)];
    if (structure !== 'P') v.push(Math.log(Math.abs(p.ki) || kp * 1e-3));
    if (structure === 'PID') v.push(Math.log(Math.abs(p.kd) || kp * 1e-3));
    return v;
  };

  const u = ultimate(plant);
  const ts = timeScale(plant);
  // Without an ultimate gain, start from the plant's gain near its own speed. The middle of
  // three values avoids a zero or a resonance that sits exactly there.
  const near = [0.5, 1, 2].map((x) => cabs(freq(plant, x / ts))).map((g) => (Number.isFinite(g) ? g : 1e30)); // on an undamped pole
  const middle = [...near].sort((a, b) => a - b)[1];
  const size = near[1] > middle / 10 && near[1] < middle * 10 ? near[1] : middle;
  const k0 = u ? Math.abs(u.ku) : 1 / Math.max(1e-9, size);
  const t0 = u ? u.tu : ts;
  const starts = (o.starts ?? []).map(encode);
  for (const a of [0.03, 0.1, 0.3, 0.7, 2]) {
    if (structure === 'P') {
      starts.push([Math.log(a * k0)]);
      continue;
    }
    for (const ti of [0.3, 1, 4]) {
      const base = [Math.log(a * k0), Math.log((a * k0) / (ti * t0))];
      if (structure === 'PI') starts.push(base);
      else for (const td of [0.05, 0.15, 0.5]) starts.push([...base, Math.log(a * k0 * td * t0)]);
    }
  }
  // A tiny dead time puts the ultimate gain far beyond any useful one, so also start from the plant's own gain and speed.
  if (u && k0 * size > 30 && structure !== 'P') {
    for (const a of [0.3, 1, 4]) {
      const base = [Math.log(a / size), Math.log(a / (size * ts))];
      starts.push(structure === 'PI' ? base : [...base, Math.log((a * ts * 0.05) / size)]);
    }
  }
  const scored = starts.map((v) => ({ v, f: cost(v) })).sort((a, b) => a.f - b.f);
  let best = scored[0];
  for (const s of scored.slice(0, 3)) {
    let r = nelderMead(cost, s.v, 0.35, 160);
    // A restart with a fresh simplex escapes the ridge that a constraint creates.
    r = nelderMead(cost, r.v, 0.12, 120);
    if (r.f < best.f) best = r;
  }
  const pid = decode(best.v);
  return { pid, cost: best.f, startCost: scored[0].f, evaluations, feasible: assess(pid).violation < 0.01 };
}

export function nelderMead(f: (v: number[]) => number, x0: number[], size: number, maxIter: number): { v: number[]; f: number } {
  const n = x0.length;
  let s = [x0, ...x0.map((_, i) => x0.map((x, j) => (i === j ? x + size : x)))].map((v) => ({ v, f: f(v) }));
  const mix = (a: number[], b: number[], k: number) => a.map((x, i) => x + k * (b[i] - x));
  for (let it = 0; it < maxIter; it++) {
    s.sort((a, b) => a.f - b.f);
    const spread = Math.max(...s[n].v.map((x, i) => Math.abs(x - s[0].v[i])));
    if (spread < 1e-4 && Math.abs(s[n].f - s[0].f) <= 1e-6 * Math.abs(s[0].f)) break;
    const c = x0.map((_, i) => s.slice(0, n).reduce((acc, p) => acc + p.v[i], 0) / n);
    const at = (k: number) => {
      const v = mix(c, s[n].v, k);
      return { v, f: f(v) };
    };
    const r = at(-1);
    if (r.f < s[0].f) {
      const e = at(-2);
      s[n] = e.f < r.f ? e : r;
    } else if (r.f < s[n - 1].f) s[n] = r;
    else {
      const k = r.f < s[n].f ? at(-0.5) : at(0.5);
      if (k.f < Math.min(r.f, s[n].f)) s[n] = k;
      else s = s.map((p, i) => {
        if (i === 0) return p;
        const v = mix(s[0].v, p.v, 0.5);
        return { v, f: f(v) };
      });
    }
  }
  s.sort((a, b) => a.f - b.f);
  return s[0];
}
