import { describe, expect, it } from 'vitest';
import { parsePoly } from '../../src/engine/poly';
import { closedLoopPoles, margins, pidTF, series, tf } from '../../src/engine/tf';
import { type RuleResult, cohenCoon, halfRule, simc } from '../../src/engine/tuning';

const plant = (num: string, den: string, delay = 0) => tf(parsePoly(num), parsePoly(den), delay);
/** Ideal-form settings of a result. */
const std = (r: RuleResult) => {
  if (!r.ok) throw new Error(r.reason);
  return { kc: r.pid.kp, ti: r.pid.kp / r.pid.ki, td: r.pid.kd / r.pid.kp };
};
const why = (r: RuleResult) => (r.ok ? '' : r.reason);

describe('SIMC', () => {
  it('reproduces example E1 of Skogestad (2003): Kc 5.5, Ti 0.8', () => {
    const r = std(simc(plant('1', '(s+1)(0.2s+1)'), 'PI'));
    expect(r.kc).toBeCloseTo(5.5, 6);
    expect(r.ti).toBeCloseTo(0.8, 6);
  });
  it('gives the published settings for an integrator with dead time: Kc 1/(2k\'θ), Ti 8θ', () => {
    const r = std(simc(plant('3', 's', 0.5), 'PI'));
    expect(r.kc).toBeCloseTo(1 / 3, 9);
    expect(r.ti).toBeCloseTo(4, 9);
  });
  it('gives the published margins on a first-order plant: gain margin 3.14, phase margin 61.4°', () => {
    // With Ti = τ1 the loop is e^(−θs)/(2θs), so GM = π and PM = 90° − 0.5 rad.
    const g = plant('2', '10s+1', 2);
    const r = simc(g, 'PI');
    if (!r.ok) throw new Error(r.reason);
    const m = margins(series(pidTF(r.pid), g));
    expect(m.gainMargin).toBeCloseTo(Math.PI, 3);
    expect(m.phaseMargin).toBeCloseTo(90 - 90 / Math.PI, 2);
    expect(m.ms).toBeCloseTo(1.59, 2);
  });
  it('applies the half rule to lags and inverse zeros', () => {
    // Lags 4, 2, 1, 0.5, zero at +2, dead time 0.3.
    const g = plant('1-0.5s', '(4s+1)(2s+1)(s+1)(0.5s+1)', 0.3);
    const a = halfRule(g, 1);
    const b = halfRule(g, 2);
    if ('reason' in a || 'reason' in b) throw new Error('declined');
    expect([a.tau1, a.theta]).toEqual([expect.closeTo(5, 6), expect.closeTo(0.3 + 1 + 1 + 0.5 + 0.5, 6)]);
    expect([b.tau1, b.tau2, b.theta]).toEqual([expect.closeTo(4, 6), expect.closeTo(2.5, 6), expect.closeTo(0.3 + 0.5 + 0.5 + 0.5, 6)]);
  });
  it('converts the series form exactly', () => {
    // Kc(1 + 1/(Ti s))(1 + Td s) with Kc 1, Ti 2, Td 1.5 for 1/(s+1)³.
    const r = std(simc(plant('1', '(s+1)^3'), 'PID'));
    expect([r.kc, r.ti, r.td]).toEqual([expect.closeTo(1 * 2.5, 6), expect.closeTo(2.5, 6), expect.closeTo(0.6, 6)]);
  });
  it('keeps the sign of the plant gain', () => {
    expect(std(simc(plant('-2', '10s+1', 2), 'PI')).kc).toBeCloseTo(-1.25, 6);
  });
  it('says why it does not apply', () => {
    expect(why(simc(plant('1', '(s-1)(s+5)'), 'PID'))).toContain('unstable');
    expect(why(simc(plant('1', 's^2+0.4s+1'), 'PID'))).toContain('complex');
    expect(why(simc(plant('s+2', '(s+1)^3'), 'PID'))).toContain('left half-plane');
    expect(why(simc(plant('1', '(s+1)(s+2)'), 'PID'))).toContain('no dead time');
    expect(why(simc(plant('1', 's^2(s+1)', 1), 'PID'))).toContain('integrators');
    expect(why(simc(plant('1', 's+1', 1), 'P'))).toContain('PI and PID');
  });
});

describe('Cohen–Coon', () => {
  it('matches the published table for K 2, τ 10, θ 2', () => {
    const g = plant('2', '10s+1', 2);
    const p = cohenCoon(g, 'P');
    expect(p.ok && p.pid.kp).toBeCloseTo((5 / 2) * (1 + 0.2 / 3), 2);
    const pi = std(cohenCoon(g, 'PI'));
    expect(pi.kc).toBeCloseTo((5 / 2) * (0.9 + 0.2 / 12), 2);
    expect(pi.ti).toBeCloseTo((2 * 30.6) / 13, 2);
    const pid = std(cohenCoon(g, 'PID'));
    expect(pid.kc).toBeCloseTo((5 / 2) * (4 / 3 + 0.05), 2);
    expect(pid.ti).toBeCloseTo((2 * 33.2) / 14.6, 2);
    expect(pid.td).toBeCloseTo(8 / 11.4, 2);
  });
  it('reaches its design goal: P control decays by about a quarter per cycle', () => {
    for (const L of [1, 2, 5]) {
      const g = plant('2', '10s+1', L);
      const r = cohenCoon(g, 'P');
      if (!r.ok) throw new Error(r.reason);
      const p = closedLoopPoles(series(pidTF(r.pid), g), 6).filter((z) => z.im > 0).sort((a, b) => b.re - a.re)[0];
      const decay = Math.exp((2 * Math.PI * p.re) / p.im);
      expect(decay).toBeGreaterThan(0.2);
      expect(decay).toBeLessThan(0.3);
    }
  });
  it('says why it does not apply', () => {
    expect(why(cohenCoon(plant('1', 's(s+1)', 1), 'PID'))).toContain('integrates');
    expect(why(cohenCoon(plant('1', '(s-1)(s+5)'), 'PID'))).toContain('unstable');
    expect(why(cohenCoon(plant('1', 's+1'), 'PID'))).toContain('no dead time');
    expect(why(cohenCoon(plant('1', '1e-6s+1', 1000), 'PID'))).toContain('too abrupt');
    expect(why(cohenCoon(plant('s', '(s+1)^3'), 'PI'))).not.toBe('');
  });
});
