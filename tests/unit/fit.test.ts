import { describe, expect, it } from 'vitest';
import { fitStep, parseStepData } from '../../src/engine/fit';
import { gaussian } from '../../src/engine/noise';
import extra from './reference-extra.json';

describe('fit of a first-order model with dead time', () => {
  for (const r of extra.fit) {
    it(`agrees with SciPy: ${r.name}`, () => {
      const f = fitStep(r.t, r.y, r.at, r.du);
      const sse = f.rms ** 2 * r.t.length;
      expect(sse).toBeLessThan(r.sse * (1 + 1e-6));
      [f.gain, f.tau, f.delay, f.base].forEach((e, i) => {
        // Within a small part of the uncertainty that SciPy itself reports.
        expect(Math.abs(e.value - r.params[i])).toBeLessThan(0.02 * r.se[i]);
        expect(e.se / r.se[i]).toBeCloseTo(1, 1);
      });
    });
  }
  const make = (k: number, tau: number, L: number, n: number, dt: number) => {
    const t = Array.from({ length: n }, (_, i) => i * dt);
    return { t, y: t.map((v) => (v > L ? k * (1 - Math.exp(-(v - L) / tau)) : 0)) };
  };
  it('recovers clean plants exactly, across sizes', () => {
    for (const [k, tau, L] of [[2, 10, 2], [-3e-4, 0.02, 0.005], [5e5, 4000, 0], [1, 1, 8], [1, 30, 0.5]]) {
      const span = L + 4 * tau;
      const { t, y } = make(k, tau, L, 400, span / 399);
      const f = fitStep(t, y, 0, 1);
      expect(f.gain.value / k).toBeCloseTo(1, 5);
      expect(f.tau.value / tau).toBeCloseTo(1, 5);
      expect(Math.abs(f.delay.value - L)).toBeLessThan(1e-5 * span);
      expect(f.r2).toBeGreaterThan(1 - 1e-9);
    }
  });
  it('quotes standard errors that match repeated experiments', () => {
    const { t, y } = make(2, 10, 2, 60, 1);
    const runs = Array.from({ length: 60 }, (_, s) => {
      const e = gaussian(60, 0.05, s + 1);
      return fitStep(t, y.map((v, i) => v + e[i]), 0, 1);
    });
    for (const [key, truth] of [['gain', 2], ['tau', 10], ['delay', 2]] as const) {
      const spread = Math.sqrt(runs.reduce((a, r) => a + (r[key].value - truth) ** 2, 0) / runs.length);
      const said = runs.reduce((a, r) => a + r[key].se, 0) / runs.length;
      expect(spread / said).toBeGreaterThan(0.75);
      expect(spread / said).toBeLessThan(1.3);
    }
  });
  it('says when the rows are too far apart to see the rise', () => {
    const t = Array.from({ length: 20 }, (_, i) => i);
    expect(fitStep(t, t.map((v) => (v > 2 ? 1 : 0)), 0, 1).coarse).toBe(true);
    const { y } = make(1, 1, 2, 20, 1);
    expect(fitStep(t, y, 0, 1).coarse).toBe(false);
  });
  it('explains data that hold no step response', () => {
    const t = [0, 1, 2, 3, 4, 5, 6];
    expect(() => fitStep(t, t.map(() => 4), 0, 1)).toThrow('never changes');
    expect(() => fitStep(t, t, 5, 1)).toThrow('at least 5 rows');
    expect(() => fitStep(t, t, 0, 0)).toThrow('cannot be 0');
    expect(() => fitStep(t, t, NaN, 1)).toThrow('time of the step');
  });
});

describe('pasted data', () => {
  const read = (s: string) => {
    const { t, y } = parseStepData(s);
    return [t, y];
  };
  it('reads the common layouts', () => {
    const want = [[0, 0.5, 1], [20, 21.5, 23]];
    for (const s of ['0,20\n0.5,21.5\n1,23', 'Time (s),Output y\n0,20\n0.5,21.5\n1,23\n', '0\t20\r\n0.5\t21.5\r\n1\t23', '0;20\n0,5;21,5\n1;23',
      '\uFEFF"t";"y"\n0;20\n0,5;21,5\n1;23', '  0  20 \n\n# note\n0.5 21.5\n1 23', 'time,u,output\n0,1,20\n0.5,1,21.5\n1,1,23', '0,20,9\n0.5,21.5,9\n1,23,9']) {
      expect(read(s)).toEqual(want);
    }
    expect(parseStepData('t,Control u,Output y\n0,1,2').column).toBe('Output y');
    expect(parseStepData('0,1\n1,\n2,NaN\n3,4').skipped).toBe(2);
  });
  it('says what to fix', () => {
    expect(() => read(' \n')).toThrow('Paste rows');
    expect(() => read('0,1\nabc,2')).toThrow('Row 2: “abc” is not a number.');
    expect(() => read('0,1\n12:30:05,2')).toThrow('Write times in seconds');
    expect(() => read('0,1\n5')).toThrow('Row 2 needs a time and an output');
    expect(() => read('0,1\n\n2,1\n1,2')).toThrow('Row 4: time goes backwards');
    expect(() => read('1,1\n'.repeat(20001))).toThrow('at most 20000');
  });
});
