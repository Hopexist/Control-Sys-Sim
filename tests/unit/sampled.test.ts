import { describe, expect, it } from 'vitest';
import { cabs, csub } from '../../src/engine/poly';
import { isSampledStable, longestSampleTime, sampledLoop, sampledMargins, simulateSampled } from '../../src/engine/sampled';
import { gaussian, rmsDifference } from '../../src/engine/noise';
import { simulateLoop, sampleAt } from '../../src/engine/simulate';
import { freq, margins, pidTF, series, tf } from '../../src/engine/tf';
import ref from './reference.json';
import extra from './reference-extra.json';

type Loop = { num: number[]; den: number[]; delay: number; pid: number[] };
const loops = ref.loops as unknown as Record<string, Loop>;
type Sampled = { longest: number; runs: { h: number; radius: number; y: number[]; u: number[] }[] };
const want = extra.sampled as unknown as Record<string, Sampled>;
const setup = (name: string) => {
  const r = loops[name];
  return { plant: tf(r.num, r.den, r.delay), pid: { kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 } };
};

describe('sampled PID', () => {
  for (const name of Object.keys(loops)) {
    const { plant, pid } = setup(name);
    it(`matches the exact discretization on ${name}`, () => {
      for (const run of want[name].runs) {
        const s = simulateSampled({ plant, pid, duration: 60 * run.h }, run.h);
        // The last of the points at each sampling instant holds the new control.
        for (let k = 0; k < 60; k++) {
          let i = s.t.findIndex((t) => Math.abs(t - k * run.h) < 1e-9);
          while (Math.abs(s.t[i + 1] - k * run.h) < 1e-9) i++;
          expect(Math.abs(s.y[i] - run.y[k])).toBeLessThan(1e-7 * (1 + Math.abs(run.y[k])));
          expect(Math.abs(s.u[i] - run.u[k])).toBeLessThan(1e-6 * (1 + Math.abs(run.u[k])));
        }
        expect(isSampledStable(plant, pid, run.h)).toBe(run.radius < 1);
      }
    });
    it(`finds the longest stable sample time on ${name}`, () => {
      expect(longestSampleTime(plant, pid) / want[name].longest).toBeCloseTo(1, 5);
    });
    it(`tends to the continuous loop as sampling gets faster on ${name}`, () => {
      const loop = series(pidTF(pid), plant);
      const L = sampledLoop(plant, pid, 1e-5);
      for (const w of [0.01, 1, 10]) expect(cabs(csub(L(w), freq(loop, w))) / cabs(freq(loop, w))).toBeLessThan(1e-3);
      const m = sampledMargins(L, 1e-4, 1e-5);
      const c = margins(loop);
      expect(m.phaseMargin).toBeCloseTo(c.phaseMargin, 0);
      expect(m.ms).toBeCloseTo(c.ms, 1);
      const o = { plant, pid, duration: 4, derivativeOnMeasurement: true };
      const fast = simulateSampled(o, 5e-4);
      const smooth = simulateLoop(o);
      for (const t of [0.5, 1, 2, 4]) expect(Math.abs(sampleAt(fast.t, fast.y, t) - sampleAt(smooth.t, smooth.y, t))).toBeLessThan(5e-3);
    });
  }
  it('agrees with the eigenvalues on badly scaled loops with integrators', () => {
    for (const r of extra.sampled_odd) {
      for (const [h, radius] of r.runs) {
        const pid = { kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 };
        expect([r.den, h, isSampledStable(tf(r.num, r.den, r.delay), pid, h)]).toEqual([r.den, h, radius < 1]);
      }
    }
  });
  it('agrees with the eigenvalues on random loops', () => {
    expect(extra.sampled_random.filter((r) => r.stable).length).toBeGreaterThan(30);
    for (const r of extra.sampled_random) {
      const pid = { kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 };
      expect({ ...r, stable: isSampledStable(tf(r.num, r.den, r.delay), pid, r.h) }).toEqual(r);
    }
  });
  it('gives up quickly when a fast unstable plant overflows', () => {
    const start = performance.now();
    expect(isSampledStable(tf([49.11, 7.425], [1, -0.1298, -33.05, -70.29, -0.9895, -2.103]), { kp: 0.0106, ki: 0, kd: 0.00788, n: 10 }, 400)).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it('gives the textbook limit h < 2/K for a pure integrator under P control', () => {
    const pid = { kp: 4, ki: 0, kd: 0, n: 10 };
    expect(longestSampleTime(tf([1], [1, 0]), pid)).toBeCloseTo(0.5, 6);
    // y[k+1] = (1 − 4h) y[k], so at h = 0.1 the gain margin is 5 and the loop gain at half the rate is −0.2.
    const m = sampledMargins(sampledLoop(tf([1], [1, 0]), pid, 0.1), 1e-3, 0.1);
    expect(m.gainMargin).toBeCloseTo(5, 6);
  });
  it('has no limit when even one slow reading per response is safe', () => {
    // P control with loop gain below 1 on a stable lag.
    expect(longestSampleTime(tf([1], [1, 1]), { kp: 0.5, ki: 0, kd: 0, n: 10 })).toBe(Infinity);
  });
  it('returns 0 for a loop that is unstable however fast it samples', () => {
    expect(longestSampleTime(tf([1], [1, 3, 3, 1]), { kp: 9, ki: 0, kd: 0, n: 10 })).toBe(0);
  });
  it('handles an undamped plant', () => {
    // 1/(s²+1) with kd 1, kp 1: sampled damping holds until the hold lag eats it.
    const p = tf([1], [1, 0, 1]);
    expect(isSampledStable(p, { kp: 1, ki: 0, kd: 1, n: 10 }, 0.05)).toBe(true);
    expect(isSampledStable(p, { kp: 1, ki: 0, kd: 0, n: 10 }, 0.05)).toBe(false);
  });
  it('does not hide an integrator behind a plant zero at the origin', () => {
    expect(isSampledStable(tf([1, 0], [1, 2, 1]), { kp: 1, ki: 1, kd: 0, n: 10 }, 0.1)).toBe(false);
    expect(isSampledStable(tf([1, 0], [1, 2, 1]), { kp: 1, ki: 0, kd: 0, n: 10 }, 0.1)).toBe(true);
  });
  it('measures the noise in the control signal, not its steps', () => {
    const { plant, pid } = setup('lag3');
    const o = { plant, pid, duration: 400 };
    const clean = simulateSampled(o, 0.5);
    const small = rmsDifference(simulateSampled({ ...o, noise: { every: 0.5, values: gaussian(1000, 1e-7, 2) } }, 0.5), clean);
    const large = rmsDifference(simulateSampled({ ...o, noise: { every: 0.5, values: gaussian(1000, 1e-3, 2) } }, 0.5), clean);
    expect(large / small).toBeCloseTo(1e4, -1);
    expect(small).toBeLessThan(1e-6);
  });
  it('respects the limits and the load', () => {
    const { plant, pid } = setup('lag3');
    const s = simulateSampled({ plant, pid, duration: 40, disturbance: 1, disturbanceAt: 20, uMin: -1.5, uMax: 1.5 }, 0.2);
    expect(Math.max(...s.u)).toBe(1.5);
    expect(s.y[s.y.length - 1]).toBeCloseTo(1, 2);
    expect(s.u[s.u.length - 1]).toBeCloseTo(0, 1);
  });
});
