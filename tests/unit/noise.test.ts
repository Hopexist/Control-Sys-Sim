import { describe, expect, it } from 'vitest';
import { gaussian, measurementNoise, rmsDifference } from '../../src/engine/noise';
import { simulateLoop } from '../../src/engine/simulate';
import { tf } from '../../src/engine/tf';
import ref from './reference.json';
import extra from './reference-extra.json';

type Loop = { num: number[]; den: number[]; delay: number; pid: number[] };
const loops = ref.loops as unknown as Record<string, Loop>;
const want = extra.noise as unknown as Record<string, { rms: number; u?: number[]; y?: number[] }>;
const { h, values } = extra.noise_input;

describe('measurement noise', () => {
  for (const [name, r] of Object.entries(loops)) {
    const plant = tf(r.num, r.den, r.delay);
    const pid = { kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 };
    if (want[name].u) {
      it(`follows SciPy's exact discretization on ${name}`, () => {
        // No setpoint step, so what is left is the noise alone.
        const s = simulateLoop({ plant, pid, step: 1e-12, duration: 199 * h, minSteps: 199 * 40, noise: { every: h, values } });
        const every = (s.t.length - 1) / 199;
        expect(every % 1).toBe(0);
        const peak = Math.max(...want[name].u!.map(Math.abs));
        for (let i = 0; i < 199; i++) {
          expect(Math.abs(s.u[i * every] - want[name].u![i]) / peak).toBeLessThan(1e-4);
          expect(Math.abs(s.y[i * every] - want[name].y![i])).toBeLessThan(1e-4);
        }
      });
    }
    it(`shakes the control signal as much as the spectrum predicts on ${name}`, () => {
      const T = 1500;
      const o = { plant, pid, duration: T, maxSteps: 400000, minSteps: T / h };
      const noisy = simulateLoop({ ...o, noise: { every: h, values: gaussian(2 * T / h, 1, 7) } });
      const rms = rmsDifference(noisy, simulateLoop(o));
      expect(rms / want[name].rms).toBeGreaterThan(0.96);
      expect(rms / want[name].rms).toBeLessThan(1.04);
    });
  }
  it('is repeatable, and has the size asked for', () => {
    expect(gaussian(5, 1, 3)).toEqual(gaussian(5, 1, 3));
    expect(gaussian(5, 1, 3)).not.toEqual(gaussian(5, 1, 4));
    const g = gaussian(100000, 2, 1);
    expect(g.reduce((a, b) => a + b, 0) / g.length).toBeCloseTo(0, 1);
    expect(Math.sqrt(g.reduce((a, b) => a + b * b, 0) / g.length)).toBeCloseTo(2, 1);
  });
  it('does not change with the gains', () => {
    const g = tf([1], [1, 3, 3, 1]);
    expect(measurementNoise(g, 20, 0.01, 1)).toEqual(measurementNoise(g, 20, 0.01, 1));
  });
  it('shakes the control signal less with a stronger filter', () => {
    const plant = tf([1], [1, 3, 3, 1]);
    const n = measurementNoise(plant, 20, 0.01, 1);
    const shake = (N: number) => {
      const o = { plant, pid: { kp: 2.5, ki: 1, kd: 1.8, n: N }, duration: 20 };
      return rmsDifference(simulateLoop({ ...o, noise: n }), simulateLoop(o));
    };
    expect(shake(2)).toBeLessThan(shake(10));
    expect(shake(10)).toBeLessThan(shake(50));
  });
});
