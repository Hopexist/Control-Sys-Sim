import { describe, expect, it } from 'vitest';
import { compareTunings } from '../../src/engine/compare';
import { nyquistCount } from '../../src/engine/frequency';
import { polyMul, polyVal } from '../../src/engine/poly';
import { isSampledStable } from '../../src/engine/sampled';
import { simulateLoop } from '../../src/engine/simulate';
import { pidTF, series, tf } from '../../src/engine/tf';
import { headline } from '../../src/views/compare';

/* Plants that broke something in a random search. Each one keeps its test. */

const mine = { kp: 2.5, ki: 1, kd: 1.8, n: 10 };
const compare = (plant: ReturnType<typeof tf>) => compareTunings({
  plant, mine, structure: 'PID', znRule: 'ultimate', criterion: 'ITAE', goal: 'both', maxMs: 1.8, maxU: 0, spread: 0.2, second: 'simc', derivativeOnMeasurement: true,
});

describe('unusual plants', () => {
  // The optimizer took its first guess from the plant's gain at one frequency, which is infinite or zero here.
  it.each([['an undamped spring', tf([1], [1, 0, 1])], ['a notch at its own speed', tf([1, 0, 1], [1, 3, 3, 1])]])('the optimizer beats hand tuning on %s', (_, plant) => {
    const c = compare(plant).candidates;
    const [opt, own] = [c.find((x) => x.id === 'opt')!, c.find((x) => x.id === 'mine')!];
    expect(opt.ok && own.ok && opt.stable).toBe(true);
    if (opt.ok && own.ok) expect(opt.scores.score).toBeLessThan(own.scores.score);
  }, 30000);
  // The time step used to shrink to the dead time, which gave a million steps.
  it('a dead time far below the time step neither slows nor changes the response', () => {
    const run = (delay: number) => simulateLoop({ plant: tf([1], [1, 1], delay), pid: { kp: 3, ki: 2, kd: 0, n: 10 }, duration: 10 });
    const a = run(1e-6);
    expect(a.t.length).toBeLessThan(5000);
    // Closed form, by partial fractions of (3s + 2)/(s(s² + 4s + 2)).
    const [p, q] = [-2 + Math.SQRT2, -2 - Math.SQRT2];
    const r = (s: number, o: number) => polyVal([3, 2], s) / (s * (s - o));
    a.t.forEach((t, i) => expect(a.y[i]).toBeCloseTo(1 + r(p, q) * Math.exp(p * t) + r(q, p) * Math.exp(q * t), 5));
  });
  // The first guesses came from an ultimate gain of 157 000, and every one of them failed.
  it.each(['PI', 'PID'] as const)('the optimizer finds a sensible %s tuning with a tiny dead time', (structure) => {
    const q = { plant: tf([1], [1, 1], 1e-5), mine, structure, znRule: 'ultimate' as const, criterion: 'ITAE' as const, goal: 'both' as const, maxMs: 1.8, maxU: 0, spread: 0.2, second: 'simc' as const, derivativeOnMeasurement: true };
    const r = compareTunings(q);
    const opt = r.candidates.find((x) => x.id === 'opt')!;
    expect(r.feasible).toBe(true);
    if (opt.ok) expect(opt.scores.peakU).toBeLessThan(r.maxU * 1.02);
    const said = headline(r, q).text.match(/scores ([\d.]+) % lower/);
    if (said) expect(Number(said[1])).toBeLessThanOrEqual(100);
  }, 30000);
  // The undamped pair is just unstable, and its peak is narrower than the frequency grid.
  it('counts a resonance far narrower than the frequency grid', () => {
    for (const z of [1e-7, 1e-5, 1e-3]) {
      const plant = tf([0.01], [1, -2 * z, 1]);
      const loop = series(pidTF({ kp: 0.1, ki: 0, kd: 0, n: 10 }), plant);
      expect(nyquistCount(loop)?.closed).toBe(2);
      expect(nyquistCount(series(pidTF({ kp: 0.1, ki: 0, kd: 0, n: 10 }), tf([0.01], [1, 2 * z, 1])))?.closed).toBe(0);
    }
  });
  it('calls a sampled loop unstable when the plant grows 20 000-fold between readings', () => {
    const den = polyMul(polyMul([1, -0.0077], [1, 0, 0.00116 ** 2]), [1, 0.0004]);
    expect(isSampledStable(tf([3.835e-8, 3.636e-10], den), { kp: 0.0178, ki: 0.0000383, kd: 0, n: 10 }, 1301)).toBe(false);
    // One lag alone keeps its digits. With gain k, the pole is at a − k(a − 1) for a = e^5.
    const at = (k: number) => isSampledStable(tf([1], [1, -1]), { kp: k, ki: 0, kd: 0, n: 10 }, 5);
    const a = Math.exp(5);
    expect([(a - 1.01) / (a - 1), (a - 0.99) / (a - 1), (a + 0.99) / (a - 1), (a + 1.01) / (a - 1)].map(at)).toEqual([false, true, true, false]);
  });
  it('keeps a short dead time that a fast loop feels', () => {
    // Integrator with gain 100: exact by the method of steps, so y(2L) = 100·L and y(3L) = 200·L − (100·L)²/2.
    for (const L of [0.0001, 0.003, 0.006]) {
      const r = simulateLoop({ plant: tf([1], [1, 0], L), pid: { kp: 100, ki: 0, kd: 0, n: 10 }, duration: 100, minSteps: 100 });
      expect(r.diverged).toBe(false);
      expect(r.y[r.y.length - 1]).toBeCloseTo(1, 6);
      const at = (t: number) => r.y[Math.round(t / r.t[1])];
      if (L > 0.001) expect([at(2 * L), at(3 * L)].map((v) => +v.toFixed(6))).toEqual([100 * L, 200 * L - (100 * L) ** 2 / 2].map((v) => +v.toFixed(6)));
    }
  });
  it('does not count stable lags as growth in a sampled plant', () => {
    const den = Array.from({ length: 9 }).reduce<number[]>((d) => polyMul(d, [0.01, 1]), [1, -1]);
    const at = (kp: number) => isSampledStable(tf([1], den), { kp, ki: 0, kd: 0, n: 10 }, 2.4);
    // Spectral radius from SciPy: 1.934, 1.335, 0.981, 0.986, 0.996, 1.042.
    expect([0.95, 0.99, 1.02, 1.03, 1.05, 1.15].map(at)).toEqual([false, false, true, true, true, false]);
  });
});
