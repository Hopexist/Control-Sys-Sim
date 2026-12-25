import { describe, expect, it } from 'vitest';
import { type CompareRequest, compareTunings } from '../../src/engine/compare';
import { DEFAULTS, PRESETS, decodeState, encodeState, readPlant } from '../../src/state';
import { ticks } from '../../src/ui/chart';
import { fmt } from '../../src/ui/dom';
import { headline } from '../../src/views/compare';

const base: Omit<CompareRequest, 'plant'> = {
  mine: { kp: 1, ki: 0.1, kd: 0, n: 10 }, structure: 'PID', znRule: 'ultimate', criterion: 'ITAE', goal: 'both',
  maxMs: 1.8, maxU: 0, derivativeOnMeasurement: true, spread: 0.2, second: 'simc',
};
const get = (r: ReturnType<typeof compareTunings>, id: string) => r.candidates.find((c) => c.id === id)!;

describe('comparison', () => {
  for (const p of PRESETS) {
    it(`${p.name}: finds a stable tuning and says what happened`, () => {
      const q = { ...base, plant: readPlant(p).plant!, maxMs: p.id === 'reactor' ? 2.5 : 1.8 };
      const r = compareTunings(q);
      const opt = get(r, 'opt');
      expect(opt.ok && opt.stable).toBe(true);
      expect(headline(r, q).text).toMatch(/Ziegler–Nichols|Optimization/);
      for (const c of r.candidates) {
        // The nominal plant is one of the cases, so the worst can never beat it.
        if (c.ok && c.stable) expect(c.spread.worstScore).toBeGreaterThanOrEqual(c.scores.score * 0.995);
      }
      if (opt.ok) expect(Math.abs(1 - opt.y[opt.y.length - 1])).toBeLessThan(0.05);
    }, 30000);
  }
});

describe('interface helpers', () => {
  it('round-trips state through a link', () => {
    const s = { ...DEFAULTS, tab: 'ss' as const, A: '0 1\n-2 -3', kp: -4.5, est: true, den: '(s+1)^2 & x=1#' };
    expect(decodeState(`#${encodeState(s)}`)).toEqual(s);
    expect(encodeState(DEFAULTS)).toBe('');
  });
  it('rejects unusable link values', () => {
    expect(decodeState('#kp=abc&wn=0&tab=zzz&delay=-1&kd=1e99&q=')).toEqual(DEFAULTS);
  });
  it('formats numbers', () => {
    expect([fmt(1234.5), fmt(-0.12345), fmt(1.2e-7), fmt(NaN), fmt(Infinity), fmt(100)]).toEqual(['1235', '−0.123', '1.2×10⁻⁷', '–', '∞', '100']);
  });
  it('gives at least three round ticks for any range', () => {
    for (const [a, b] of [[0, 1], [-3.2, 7.7], [0, 0.0013], [-2200, 3082], [0.98, 1.01]]) {
      const t = ticks(a, b, 3);
      expect(t.length).toBeGreaterThanOrEqual(3);
      expect(t.length).toBeLessThanOrEqual(12);
    }
  });
});
