import { describe, expect, it } from 'vitest';
import { cabs, csub } from '../../src/engine/poly';
import { describeVariation, spreadTest, variations, varyPlant } from '../../src/engine/robust';
import { freq, tf } from '../../src/engine/tf';

const lag3 = tf([1], [1, 3, 3, 1]);
const base = { spread: 0.2, duration: 20, load: 1, criterion: 'IAE', goal: 'setpoint', derivativeOnMeasurement: true } as const;

describe('plant variation', () => {
  it('stretches time by definition: G(j·a·w), times the gain', () => {
    const g = tf([2, 3], [1, 4, 5], 0.7);
    const v = varyPlant(g, { gain: 1.3, time: 1.2, delay: 0.8 });
    for (const w of [0.1, 1, 7]) {
      const want = freq(tf(g.num, g.den), 1.2 * w);
      const got = freq(tf(v.num, v.den), w);
      expect(cabs(csub(got, { re: want.re * 1.3, im: want.im * 1.3 }))).toBeLessThan(1e-12);
    }
    expect(v.delay).toBeCloseTo(0.56);
  });
  it('keeps the integrating gain', () => {
    // 10/(s(s+10)) has integrating gain 1; stretching must give 1/(s(0.12s+1)).
    const v = varyPlant(tf([10], [1, 10, 0]), { gain: 1, time: 1.2, delay: 1 });
    const want = freq(tf([1], [0.12, 1, 0]), 3);
    expect(cabs(csub(freq(v, 3), want))).toBeLessThan(1e-12);
  });
  it('covers each combination once', () => {
    expect(variations(0.2, false)).toHaveLength(9);
    expect(variations(0.2, true)).toHaveLength(27);
    expect(variations(0, true)).toHaveLength(1);
  });
});

describe('spread test', () => {
  it('matches the exact IAE of an integrating loop: 1/Ki·|du| for the worst gain', () => {
    // First-order plant with integral action and no overshoot: IAE = Δu/Ki = 1/(K·Ki).
    const r = spreadTest({ ...base, plant: tf([1], [1, 1]), pid: { kp: 1, ki: 0.5, kd: 0, n: 10 }, duration: 60 });
    expect(r.unstable).toBe(0);
    expect(r.worstScore).toBeCloseTo(1 / (0.8 * 0.5), 2);
    expect(r.worst.gain).toBeCloseTo(0.8);
  });
  it('finds the plants that go unstable, and only those', () => {
    // P control of 1/(s+1)³ is stable up to a loop gain of 8, whatever the time scale.
    const at = (kp: number) => spreadTest({ ...base, plant: lag3, pid: { kp, ki: 0, kd: 0, n: 10 } });
    expect(at(6.5).unstable).toBe(0);
    const r = at(7);
    expect(r.unstable).toBe(3);
    expect(r.worstScore).toBe(Infinity);
    expect(r.worst.gain).toBeCloseTo(1.2);
    expect(at(9.9).unstable).toBe(6);
  });
  it('encloses the worst case in the band', () => {
    const r = spreadTest({ ...base, plant: lag3, pid: { kp: 3, ki: 1, kd: 2, n: 10 } });
    r.worstY.forEach((y, i) => {
      expect(y).toBeGreaterThanOrEqual(r.low[i]);
      expect(y).toBeLessThanOrEqual(r.high[i]);
    });
  });
  it('names a variation in words', () => {
    expect(describeVariation({ gain: 1.2, time: 0.8, delay: 1 }, lag3)).toBe('gain +20 %, time constants −20 %');
    expect(describeVariation({ gain: 1, time: 1, delay: 1 }, lag3)).toBe('the nominal plant');
  });
});
