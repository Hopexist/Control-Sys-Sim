import { describe, expect, it } from 'vitest';
import ref from './reference.json';
import { cabs, parsePoly, polyFromRoots, polyMul, polyVal, roots } from '../../src/engine/poly';
import { nearestOnLocus, polesAt, rootLocus } from '../../src/engine/rootlocus';
import { autoDuration, niceCeil, simulateLoop, stepMetrics, stepPlant } from '../../src/engine/simulate';
import {
  ctrb, dominantPoles, eig, expm, lqr, madd, matmul, obsv, parseMatrix, place, placeObserver, rank,
  referenceGain, simulateFeedback, ss2tf, ssProblem, tf2ss,
} from '../../src/engine/statespace';
import {
  type PID, closedLoopPoles, freq, isStable, margins, pade, pidTF, plantProblem, series, tf,
} from '../../src/engine/tf';

const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);
/** Linear interpolation of a sampled response. */
const at = (t: ArrayLike<number>, y: ArrayLike<number>, x: number) => {
  let i = 1;
  while (i < t.length - 1 && t[i] < x) i++;
  return y[i - 1] + ((x - t[i - 1]) / (t[i] - t[i - 1])) * (y[i] - y[i - 1]);
};
const lag3 = tf([1], [1, 3, 3, 1]);

describe('polynomials', () => {
  it('finds simple, repeated, zero and badly scaled roots', () => {
    expect(roots([1, 3, 2]).map((r) => r.re).sort()).toEqual([-1, -2].sort());
    roots([1, 3, 3, 1]).forEach((r) => near(cabs({ re: r.re + 1, im: r.im }), 0, 1e-9));
    expect(roots([1, 1, 0, 0]).filter((r) => cabs(r) === 0)).toHaveLength(2);
    const wide = roots(polyMul(polyMul([1, 0.001], [1, 1]), [1, 1000])).map((r) => r.re).sort((a, b) => a - b);
    [-1000, -1, -0.001].forEach((v, i) => near(wide[i] / v, 1, 1e-8));
  });
  it('keeps close but distinct roots apart', () => {
    const r = roots(polyMul(polyMul([1, 1], [1, 1.01]), [1, 5])).map((z) => z.re).sort((a, b) => b - a);
    near(r[0], -1, 1e-8);
    near(r[1], -1.01, 1e-8);
  });
  it('resolves high multiplicity, beside other roots', () => {
    roots(parsePoly('(s+1)^8')).forEach((r) => near(cabs({ re: r.re + 1, im: r.im }), 0, 1e-9));
    const r = roots(parsePoly('(s+2)^3(s+2.5)(s+40)')).map((z) => z.re).sort((a, b) => a - b);
    [-40, -2.5, -2, -2, -2].forEach((v, i) => near(r[i], v, 1e-6));
    const pair = roots(parsePoly('(s^2+s+1)^3'));
    pair.forEach((z) => near(Math.hypot(z.re + 0.5, Math.abs(z.im) - Math.sqrt(0.75)), 0, 1e-8));
  });
  it('recovers random polynomials from their roots', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 200; k++) {
      const z = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ re: -5 * rnd(), im: 5 * rnd() }))
        .flatMap((c) => [c, { re: c.re, im: -c.im }]);
      const p = polyFromRoots(z);
      polyFromRoots(roots(p)).forEach((c, i) => near(c, p[i], 1e-6 * Math.max(...p.map(Math.abs))));
    }
  });
  it('parses coefficients and expressions', () => {
    expect(parsePoly('1 3, 2')).toEqual([1, 3, 2]);
    expect(parsePoly('(s+1)^3')).toEqual([1, 3, 3, 1]);
    expect(parsePoly('2s^2 + 0.4s + 1')).toEqual([2, 0.4, 1]);
    expect(parsePoly('-2(s - 1)*s')).toEqual([-2, 2, 0]);
    expect(parsePoly('1 -3 2')).toEqual([1, -3, 2]);
    expect(parsePoly('s-3')).toEqual([1, -3]);
    expect(parsePoly('1e-3s + 1')).toEqual([1e-3, 1]);
    for (const bad of ['', '(s+1', 's+', 'x+1', '(s+1)^9', 's^-1', ')', '1/s']) expect(() => parsePoly(bad), bad).toThrow();
  });
});

describe('loops against SciPy and python-control', () => {
  for (const [name, r] of Object.entries(ref.loops)) {
    const plant = tf(r.num, r.den, r.delay);
    const pid: PID = { kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 };
    const loop = series(pidTF(pid), plant);
    it(`${name}: margins and sensitivity`, () => {
      const m = margins(loop);
      near(m.ms / r.ms, 1, 1e-6);
      if (r.gm === null) expect(m.gainMargin).toBe(Infinity);
      else near(m.gainMargin / r.gm, 1, 1e-6);
      if (r.pm === null) expect(m.phaseMargin).toBe(Infinity);
      else near(m.phaseMargin, r.pm, 1e-4);
    });
    if ('y' in r) {
      it(`${name}: setpoint and load responses, closed-loop poles`, () => {
        const big = Math.max(...r.y.map(Math.abs), 1);
        const a = simulateLoop({ plant, pid, duration: 12, minSteps: 4800 });
        const b = simulateLoop({ plant, pid, duration: 12, step: 0, disturbance: 1, disturbanceAt: 0, minSteps: 4800 });
        r.t.forEach((t, i) => {
          near(at(a.t, a.y, t), r.y[i], 1e-5 * big);
          near(at(b.t, b.y, t), r.d[i], 1e-5 * big);
        });
        const p = closedLoopPoles(loop);
        expect(p).toHaveLength(r.poles.length);
        for (const [re, im] of r.poles) near(Math.min(...p.map((z) => Math.hypot(z.re - re, z.im - im))), 0, 1e-6 * (1 + Math.hypot(re, im)));
      });
    }
  }
  it('treats dead time exactly', () => {
    const r = ref.delayP;
    const s = simulateLoop({ plant: tf([r.K], [r.T, 1], r.L), pid: { kp: r.kp, ki: 0, kd: 0, n: 10 }, duration: 20 });
    r.t.forEach((t, i) => near(at(s.t, s.y, t), r.y[i], 5e-6));
    s.t.forEach((t, i) => t < r.L - 1e-9 && expect(s.y[i]).toBe(0));
  });
});

describe('loop simulation', () => {
  it('respects actuator limits, and anti-windup lowers overshoot', () => {
    const o = { plant: lag3, pid: { kp: 4, ki: 2, kd: 3, n: 10 }, duration: 40, uMin: -1.5, uMax: 1.5 };
    const on = simulateLoop({ ...o, antiWindup: true });
    const off = simulateLoop({ ...o, antiWindup: false });
    expect(Math.max(...off.u)).toBeLessThanOrEqual(1.5);
    expect(stepMetrics(on.t, on.y).overshoot).toBeLessThan(stepMetrics(off.t, off.y).overshoot - 5);
  });
  it('stops cleanly when the loop diverges', () => {
    const r = simulateLoop({ plant: lag3, pid: { kp: 100, ki: 0, kd: 0, n: 10 }, duration: 100 });
    expect(r.diverged).toBe(true);
    expect([...r.y].every(Number.isFinite)).toBe(true);
  });
  it('measures a second-order step as theory predicts', () => {
    const z = 0.5;
    const s = stepPlant(tf([1], [1, 2 * z, 1]), 20, 8000);
    const m = stepMetrics(s.t, s.y);
    near(m.overshoot, 100 * Math.exp((-Math.PI * z) / Math.sqrt(1 - z * z)), 0.01);
    near(m.peakTime, Math.PI / Math.sqrt(1 - z * z), 0.01);
    near(m.settlingTime, 8.076, 0.01);
  });
  it('reports a response that never settles as NaN', () => {
    const s = stepPlant(tf([0.5], [1, 1]), 10);
    expect(stepMetrics(s.t, s.y).settlingTime).toBeNaN();
  });
  it('picks a plot length that contains the settling', () => {
    for (const pid of [{ kp: 3, ki: 1, kd: 2, n: 10 }, { kp: 1, ki: 0.3, kd: 0, n: 10 }]) {
      const T = autoDuration(lag3, pid);
      const r = simulateLoop({ plant: lag3, pid, duration: T, derivativeOnMeasurement: true });
      expect(stepMetrics(r.t, r.y).settlingTime).toBeLessThan(T);
    }
    expect(niceCeil(0.13)).toBeCloseTo(0.15);
  });
  it('explains unusable plants', () => {
    expect(plantProblem(tf([1, 0], [1, 1]))).toMatch(/higher order/);
    expect(plantProblem(tf([0], [1, 1]))).toMatch(/numerator/);
    expect(plantProblem(tf([1], [1, 1], -1))).toMatch(/Dead time/);
    expect(plantProblem(lag3)).toBeNull();
  });
  it('approximates dead time with an all-pass', () => {
    const p = freq(pade(1, 4), 2);
    near(p.re, Math.cos(2), 1e-4);
    near(p.im, -Math.sin(2), 1e-4);
  });
});

describe('state space', () => {
  const p = ref.pendulum;
  const sys = { A: p.A, B: p.B, C: p.C, D: 0 };
  const poles = p.poles.map(([re, im]) => ({ re, im }));
  it('matches SciPy for pole placement, LQR and the closed-loop step', () => {
    const K = place(p.A, p.B, poles)!;
    K[0].forEach((k, i) => near(k / p.place[0][i], 1, 1e-6));
    const Q = matmul(p.C[0].map((c) => [c]), p.C).map((r) => r.map((v) => 5 * v));
    lqr(p.A, p.B, Q, 0.2)!.K[0].forEach((k, i) => near(k / p.lqr[0][i], 1, 1e-6));
    const N = referenceGain(sys, K)!;
    near(N / p.Nr, 1, 1e-6);
    const r = simulateFeedback(sys, K, N, 6, undefined, undefined, 600);
    p.t.forEach((t, i) => near(at(r.t, r.y, t), p.y[i], 1e-6));
  });
  it('converts between forms', () => {
    const g = ss2tf(sys);
    g.num.forEach((c, i) => near(c, p.num[i], 1e-6 * Math.abs(p.num[0]) * 100));
    const back = ss2tf(tf2ss(tf([2, 1, 5], [3, 4, 5])));
    [2 / 3, 1 / 3, 5 / 3].forEach((c, i) => near(back.num[i], c, 1e-12));
  });
  it('computes rank, and refuses what cannot be placed', () => {
    expect(rank(ctrb(p.A, p.B))).toBe(4);
    expect(rank(obsv(p.A, p.C))).toBe(4);
    const A = [[-1, 0], [0, -2]];
    expect(rank(ctrb(A, [[1], [0]]))).toBe(1);
    expect(place(A, [[1], [0]], dominantPoles(2, 0.7, 2))).toBeNull();
    expect(lqr([[1, 0], [0, -2]], [[0], [1]], [[1, 0], [0, 1]], 1)).toBeNull();
  });
  it('makes the estimate converge without changing the final value', () => {
    const K = place(p.A, p.B, poles)!;
    const L = placeObserver(p.A, p.C, dominantPoles(4, 0.8, 12))!;
    const LC = matmul(L, p.C);
    expect(isStable(eig(madd(p.A, LC, -1)))).toBe(true);
    const r = simulateFeedback(sys, K, referenceGain(sys, K)!, 10, L, [0.1, 0, 0, 0]);
    expect(r.yHat![0]).toBeCloseTo(0.1);
    near(r.yHat![1500], r.y[1500], 1e-6);
    near(r.y[1500], 1, 1e-6);
  });
  it('exponentiates a rotation', () => {
    const e = expm([[0, 3], [-3, 0]]);
    near(e[0][0], Math.cos(3), 1e-12);
    near(e[0][1], Math.sin(3), 1e-12);
  });
  it('reports a zero at the origin instead of an infinite reference gain', () => {
    const s = tf2ss(tf([1, 0], [1, 2, 3]));
    expect(referenceGain(s, [[1, 1]])).toBeNull();
  });
  it('validates typed matrices', () => {
    expect(parseMatrix('0 1; -2, -3', 'A')).toEqual([[0, 1], [-2, -3]]);
    expect(() => parseMatrix('1 2; 3', 'A')).toThrow(/same number/);
    expect(() => parseMatrix('1 x', 'A')).toThrow(/not a number/);
    expect(ssProblem({ A: [[1, 2]], B: [[1]], C: [[1]], D: 0 })).toMatch(/square/);
    expect(ssProblem({ A: [[1]], B: [[1], [2]], C: [[1]], D: 0 })).toMatch(/^B/);
  });
});

describe('root locus', () => {
  it('has the textbook features for K/(s(s+1)(s+2))', () => {
    const r = rootLocus(tf([1], [1, 3, 2, 0]));
    near(r.centroid, -1, 1e-9);
    expect(r.angles.map(Math.round).sort((a, b) => a - b)).toEqual([60, 180, 300]);
    expect(r.breakPoints).toHaveLength(1);
    near(r.breakPoints[0].re, -0.42265, 1e-5);
    near(r.breakPoints[0].k, 0.3849, 1e-4);
    expect(r.crossings).toHaveLength(1);
    near(r.crossings[0].im, Math.SQRT2, 1e-6);
    near(r.crossings[0].k, 6, 1e-6);
  });
  it('puts every point on the locus, along unbroken branches', () => {
    for (const g of [tf([1], [1, 3, 3, 1]), tf([1, 2, 5], [1, 1, 4, 0]), tf([2], [10, 1], 2), tf([-1, 1], [1, 3, 3, 1])]) {
      const r = rootLocus(g);
      for (const b of r.branches) {
        for (let i = 1; i < b.length; i++) {
          if (cabs(b[i]) < 2 * r.extent) near(cabs({ re: b[i].re - b[i - 1].re, im: b[i].im - b[i - 1].im }), 0, 0.15 * r.extent);
        }
        const q = b[Math.floor(b.length / 2)];
        near(Math.min(...polesAt(r, q.k).map((z) => Math.hypot(z.re - q.re, z.im - q.im))), 0, 1e-9);
      }
    }
  });
  it('ends branches at the zeros', () => {
    const r = rootLocus(tf([1, 2], [1, 1, 4]));
    near(Math.min(...r.branches.map((b) => Math.hypot(b[b.length - 1].re + 2, b[b.length - 1].im))), 0, 0.5);
  });
  it('snaps to the nearest gain', () => {
    const r = rootLocus(tf([1], [1, 2, 0]));
    near(nearestOnLocus(r, { re: -1, im: 1 }).k, 2, 0.15);
  });
});

it('evaluates polynomials', () => expect(polyVal([1, 2, 3], 2)).toBe(11));
