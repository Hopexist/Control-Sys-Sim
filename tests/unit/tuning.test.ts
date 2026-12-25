import { describe, expect, it } from 'vitest';
import ref from './reference.json';
import { autoDuration, simulateLoop } from '../../src/engine/simulate';
import { type PID, closedLoopPoles, isStable, pidTF, sensitivityPeak, series, tf } from '../../src/engine/tf';
import {
  defaultMaxU, criterionCost, optimize, reactionCurve, scoringDisturbance, tyreusLuyben, ultimate,
  zieglerNicholsReaction, zieglerNicholsUltimate,
} from '../../src/engine/tuning';

const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);
const lag3 = tf([1], [1, 3, 3, 1]);

describe('tuning', () => {
  it('finds the ultimate point of 1/(s+1)³', () => {
    const u = ultimate(lag3)!;
    near(u.ku, 8, 1e-6);
    near(u.tu, (2 * Math.PI) / Math.sqrt(3), 1e-6);
    const z = zieglerNicholsUltimate(lag3, 'PID');
    expect(z.ok && z.pid.kp).toBeCloseTo(4.8);
    const t = tyreusLuyben(lag3, 'PID');
    expect(t.ok && t.pid.kp).toBeCloseTo(8 / 2.2);
  });
  it('reads the reaction curve of a first-order plant with dead time', () => {
    const r = reactionCurve(tf([2], [10, 1], 2));
    if ('reason' in r) throw new Error(r.reason);
    near(r.deadTime, 2, 0.01);
    near(r.slope, 0.2, 0.001);
    const z = zieglerNicholsReaction(tf([2], [10, 1], 2), 'PID');
    expect(z.ok && z.pid.kp).toBeCloseTo(3, 1);
  });
  it('declines plants the rules do not cover, with a reason', () => {
    expect(ultimate(tf([1], [1, 0.4, 1]))).toBeNull();
    expect(ultimate(tf([1], [1, 0, 0]))).toBeNull();
    for (const g of [tf([1], [1, 0.4, 1]), tf([1], [1, 1]), tf([1], [1, -1]), tf([1], [1, 0, 0])]) {
      expect(zieglerNicholsReaction(g, 'PID').ok).toBe(false);
    }
  });
  it('handles plants with negative gain', () => {
    const u = ultimate(tf([-1], [1, 3, 3, 1]))!;
    near(u.ku, -8, 1e-6);
  });

  const cases = {
    lag3, thermal: tf([2], [10, 1], 2), spring: tf([1], [1, 0.4, 1]), motor: tf([10], [1, 11, 10, 0]),
    unstable: tf(ref.loops.unstable.num, ref.loops.unstable.den), negative: tf([-1], [1, 3, 3, 1]),
  };
  for (const [name, plant] of Object.entries(cases)) {
    it(`optimizes ${name}: feasible, stable, and better than Ziegler–Nichols under equal limits`, () => {
      const zn = zieglerNicholsUltimate(plant, 'PID');
      const T = zn.ok ? autoDuration(plant, zn.pid) : 20;
      const run = (pid: PID) => simulateLoop({
        plant, pid, duration: 2 * T, disturbance: scoringDisturbance(plant), disturbanceAt: T, derivativeOnMeasurement: true,
      });
      // Give the optimizer at least the freedom that the classical rule used.
      let maxMs = 1.8;
      let maxU = defaultMaxU(plant);
      if (zn.ok) {
        const r = run(zn.pid);
        maxMs = Math.max(maxMs, sensitivityPeak(series(pidTF(zn.pid), plant)));
        maxU = Math.max(maxU, ...Array.from(r.u).filter((_, i) => r.t[i] <= T).map(Math.abs));
      }
      const r = optimize({ plant, structure: 'PID', criterion: 'ITAE', goal: 'both', maxMs, maxU, duration: T, starts: zn.ok ? [zn.pid] : [] });
      const loop = series(pidTF(r.pid), plant);
      expect(r.feasible).toBe(true);
      expect(isStable(closedLoopPoles(loop))).toBe(true);
      expect(sensitivityPeak(loop)).toBeLessThan(maxMs * 1.02);
      expect(r.cost).toBeLessThanOrEqual(r.startCost);
      const score = (pid: PID) => {
        const s = run(pid);
        return criterionCost(s.t, s.y, 'ITAE', T, 'both');
      };
      if (zn.ok) expect(score(r.pid)).toBeLessThan(0.9 * score(zn.pid));
    }, 30000);
  }
  it('gives the same answer every time', () => {
    const o = { plant: lag3, structure: 'PI', criterion: 'IAE', goal: 'setpoint', maxMs: 1.6, maxU: 10, duration: 20 } as const;
    expect(optimize(o)).toEqual(optimize(o));
  });
});
