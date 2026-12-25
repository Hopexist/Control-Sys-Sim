import { describe, expect, it } from 'vitest';
import { cabs, csub } from '../../src/engine/poly';
import { leadLag, leadLagPid, phasePeak } from '../../src/engine/leadlag';
import { polesAt, rootLocus } from '../../src/engine/rootlocus';
import { sampleAt, simulateLoop } from '../../src/engine/simulate';
import { closedLoopPoles, freq, pidTF, series, tf } from '../../src/engine/tf';
import extra from './reference-extra.json';

describe('lead–lag compensator', () => {
  extra.leadlag.forEach((r) => {
    const plant = tf(r.num, r.den);
    const name = `k ${r.k}, zero ${r.z}, pole ${r.p}`;
    it(`matches python-control: ${name}`, () => {
      const s = simulateLoop({ plant, pid: leadLagPid(r.k, r.z, r.p), duration: 8, minSteps: 4000 });
      r.t.forEach((t, i) => expect(sampleAt(s.t, s.y, t)).toBeCloseTo(r.y[i], 4));
      const locus = polesAt(rootLocus(series(leadLag(r.z, r.p), plant)), r.k);
      for (const [re, im] of r.poles) {
        expect(Math.min(...locus.map((q) => cabs(csub(q, { re, im }))))).toBeLessThan(1e-5 * (1 + Math.hypot(re, im)));
      }
      const peak = phasePeak(r.z, r.p);
      expect(peak.phase).toBeCloseTo(r.peak[0], 3);
      if (r.z !== r.p) expect(peak.w / r.peak[1]).toBeCloseTo(1, 1);
    });
    it(`has the PD form ready for the simulator: ${name}`, () => {
      for (const w of [0.01, 1, 30]) {
        const a = freq(leadLag(r.z, r.p), w);
        const b = freq(pidTF(leadLagPid(r.k, r.z, r.p)), w);
        expect(cabs(csub(b, { re: a.re * r.k, im: a.im * r.k }))).toBeLessThan(1e-9 * r.k * cabs(a) + 1e-12);
      }
    });
  });
  it('stabilizes the double integrator, which no gain can', () => {
    const g = tf([1], [1, 0, 0]);
    expect(Math.max(...closedLoopPoles(series(leadLag(1, 10), tf([40], [1, 0, 0]))).map((p) => p.re))).toBeLessThan(-0.5);
    expect(Math.max(...closedLoopPoles(g).map((p) => p.re))).toBeCloseTo(0, 6);
  });
});
