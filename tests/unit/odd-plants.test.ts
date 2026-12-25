import { describe, expect, it } from 'vitest';
import { type CompareRequest, compareTunings } from '../../src/engine/compare';
import { parsePoly } from '../../src/engine/poly';
import { tf } from '../../src/engine/tf';
import { headline } from '../../src/views/compare';

const base: Omit<CompareRequest, 'plant'> = {
  mine: { kp: 1, ki: 0.1, kd: 0, n: 10 }, structure: 'PID', znRule: 'ultimate', criterion: 'ITAE', goal: 'both',
  maxMs: 1.8, maxU: 0, derivativeOnMeasurement: true, spread: 0.2, second: 'simc',
};

describe('comparison on awkward plants', () => {
  const odd: [string, string, string, number][] = [
    ['very fast', '1', '(1e-5s+1)(1e-6s+1)', 0],
    ['very slow with long dead time', '0.5', '(3000s+1)', 9000],
    ['integrator with dead time', '1', 's', 1],
    ['double integrator', '1', 's^2', 0],
    ['eighth order', '1', '(s+1)^8', 0],
    ['negative gain', '-3', '(s+1)(2s+1)(5s+1)', 0],
    ['zero at the origin', 's', '(s+1)^2', 0],
    ['widely spread poles', '1000', '(s+0.01)(s+1000)', 0],
  ];
  for (const [name, num, den, delay] of odd) {
    it(`survives a plant that is ${name}`, () => {
      const q = { ...base, plant: tf(parsePoly(num), parsePoly(den), delay) };
      const t0 = performance.now();
      const r = compareTunings(q);
      expect(performance.now() - t0).toBeLessThan(15000);
      for (const c of r.candidates) if (c.ok) expect(c.y.every(Number.isFinite), c.id).toBe(true);
      expect(headline(r, q).text).not.toMatch(/NaN|undefined/);
    }, 30000);
  }
});
