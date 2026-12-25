import { autoDuration, simulateLoop, stepMetrics } from './simulate';
import { isLoopStable } from './frequency';
import { type Spread, spreadTest } from './robust';
import { type PID, type TF, margins, pidTF, series, timeScale } from './tf';
import {
  type Criterion, type Goal, type RuleResult, type Structure, criterionCost, defaultMaxU, optimize,
  scoringDisturbance, tyreusLuyben, zieglerNicholsReaction, zieglerNicholsUltimate, cohenCoon, simc,
} from './tuning';

export type SecondRule = 'tl' | 'cc' | 'simc';
export type MethodId = 'zn' | 'opt' | SecondRule | 'mine';

export interface CompareRequest {
  plant: TF;
  mine: PID;
  structure: Structure;
  znRule: 'ultimate' | 'reaction';
  /** Classical rule shown beside Ziegler–Nichols. */
  second: SecondRule;
  criterion: Criterion;
  goal: Goal;
  maxMs: number;
  /** Zero means use the default budget. */
  maxU: number;
  derivativeOnMeasurement: boolean;
  /** Plant uncertainty as a fraction, for the robustness test. */
  spread: number;
}

export interface Scores {
  score: number;
  overshoot: number;
  settlingTime: number;
  riseTime: number;
  /** Largest deviation caused by the load disturbance. */
  loadPeak: number;
  ms: number;
  phaseMargin: number;
  peakU: number;
}

export type Candidate = { id: MethodId } & (
  | { ok: false; reason: string }
  | { ok: true; pid: PID; stable: boolean; t: Float64Array; y: Float64Array; u: Float64Array; scores: Scores; spread: Spread }
);

export interface CompareResult {
  candidates: Candidate[];
  /** The setpoint steps at 0 and the load at this time. The run lasts twice as long. */
  loadAt: number;
  load: number;
  maxU: number;
  feasible: boolean;
  evaluations: number;
}

/** Tune with every method and score them all on the same run. */
export function compareTunings(q: CompareRequest): CompareResult {
  const { plant, structure } = q;
  const dom = q.derivativeOnMeasurement;
  const maxU = q.maxU > 0 ? q.maxU : defaultMaxU(plant);
  const zn = q.znRule === 'ultimate' ? zieglerNicholsUltimate(plant, structure) : zieglerNicholsReaction(plant, structure);
  const rules = { tl: tyreusLuyben(plant, structure), cc: cohenCoon(plant, structure), simc: simc(plant, structure) };
  const stable = (p: PID) => isLoopStable(series(pidTF(p), plant));
  const starts = [zn, rules.tl, rules.cc, rules.simc].flatMap((r) => (r.ok && stable(r.pid) ? [r.pid] : []));

  const run = (duration: number) => optimize({
    plant, structure, criterion: q.criterion, goal: q.goal, maxMs: q.maxMs, maxU, duration, starts, derivativeOnMeasurement: dom,
  });
  let duration = zn.ok && stable(zn.pid) ? autoDuration(plant, zn.pid, dom) : 10 * timeScale(plant);
  let best = run(duration);
  let evaluations = best.evaluations;
  if (stable(best.pid)) {
    // Without a classical answer the first length is a guess; redo it if poor.
    const better = autoDuration(plant, best.pid, dom);
    if (better > duration || (starts.length === 0 && better < duration / 3)) {
      duration = better;
      best = run(duration);
      evaluations += best.evaluations;
    }
  }

  const load = scoringDisturbance(plant);
  const build = (id: MethodId, r: RuleResult): Candidate => {
    if (!r.ok) return { id, ...r };
    const s = simulateLoop({
      plant, pid: r.pid, duration: 2 * duration, disturbance: load, disturbanceAt: duration, derivativeOnMeasurement: dom, minSteps: 3000,
    });
    const m = stepMetrics(s.t, s.y, 1, duration);
    const g = margins(series(pidTF(r.pid), plant));
    let peakU = 0;
    let loadPeak = 0;
    for (let i = 0; i < s.t.length; i++) {
      if (s.t[i] <= duration) peakU = Math.max(peakU, Math.abs(s.u[i]));
      else loadPeak = Math.max(loadPeak, Math.abs(1 - s.y[i]));
    }
    return {
      id, ok: true, pid: r.pid, stable: stable(r.pid), t: s.t.slice(), y: s.y.slice(), u: s.u.slice(),
      scores: {
        score: s.diverged ? Infinity : criterionCost(s.t, s.y, q.criterion, duration, q.goal),
        overshoot: m.overshoot, settlingTime: m.settlingTime, riseTime: m.riseTime,
        loadPeak, ms: g.ms, phaseMargin: g.phaseMargin, peakU,
      },
      spread: spreadTest({
        plant, pid: r.pid, spread: q.spread, duration, load, criterion: q.criterion, goal: q.goal, derivativeOnMeasurement: dom,
      }),
    };
  };
  return {
    candidates: [
      build('zn', zn),
      build('opt', stable(best.pid) ? { ok: true, pid: best.pid } : { ok: false, reason: 'no stabilizing gains were found for this plant' }),
      build(q.second, rules[q.second]),
      build('mine', { ok: true, pid: q.mine }),
    ],
    loadAt: duration, load, maxU, feasible: best.feasible, evaluations,
  };
}
