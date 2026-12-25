import { describe, expect, it } from 'vitest';
import extra from './reference-extra.json';
import ref from './reference.json';
import { bandwidth, bode, delayMargin, gainRange, nyquistCount, phaseFunction } from '../../src/engine/frequency';
import { closedLoopPoles, freq, gainCrossovers, isStable, margins, pidTF, series, tf } from '../../src/engine/tf';
import { PRESETS, readPlant } from '../../src/state';

const near = (a: number, b: number, tol: number) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(tol);
const loopOf = (r: { num: number[]; den: number[]; delay: number; pid: number[] }) =>
  series(pidTF({ kp: r.pid[0], ki: r.pid[1], kd: r.pid[2], n: 10 }), tf(r.num, r.den, r.delay));

describe('frequency response against python-control', () => {
  for (const [name, e] of Object.entries(extra.bode)) {
    it(name, () => {
      const loop = loopOf(ref.loops[name as keyof typeof ref.loops]);
      const b = bode(loop, 0.01, 100, 9);
      e.w.forEach((w, i) => {
        near(b.w[i] / w, 1, 1e-9);
        near(b.db[i], e.db[i], 1e-6);
        const d = b.phase[i] - e.phase[i];
        near(d, 360 * Math.round(d / 360), 1e-6);
      });
      near(bandwidth(loop) / e.bandwidth, 1, 1e-6);
    });
  }
});

describe('phase', () => {
  it('starts at the textbook angle and has no jumps', () => {
    const cases: [number[], number[], number][] = [
      [[1], [1, 1], 0], [[1], [1, 0], -90], [[1], [1, 0, 0], -180], [[1], [1, 0, 0, 0], -270], [[1, 0], [1, 1], 90],
      [[-1], [1, 1], -180], [[1], [1, -1], -180], [[-1, 1], [1, 2, 1], 0], [[1], [1, -0.4, 1], 0], [[1, -0.4, 1], [1, 3, 3, 1], 0],
    ];
    for (const [num, den, want] of cases) {
      const g = tf(num, den);
      const f = phaseFunction(g);
      near(f(1e-7), want, 1e-3);
      let prev = f(1e-3);
      for (let i = 1; i <= 3000; i++) {
        const w = 1e-3 * Math.pow(1e6, i / 3000);
        const p = f(w);
        near(p, prev, 5);
        prev = p;
        const z = freq(g, w);
        const d = p - (Math.atan2(z.im, z.re) * 180) / Math.PI;
        near(d, 360 * Math.round(d / 360), 1e-6);
      }
    }
  });
});

describe('Nyquist criterion', () => {
  it('counts the same unstable poles as the closed-loop polynomial', () => {
    let unstable = 0;
    for (const p of PRESETS) {
      for (const f of [0.01, 0.1, 0.3, 1, 3, 10, 100]) {
        for (const [ki, kd] of [[0, 0], [p.pid[1] * f, 0], [p.pid[1] * f, p.pid[2] * f]]) {
          const loop = series(pidTF({ kp: p.pid[0] * f, ki, kd, n: 10 }), readPlant(p).plant!);
          const c = nyquistCount(loop);
          expect(c, `${p.id} ${f}`).not.toBeNull();
          const poles = closedLoopPoles(loop, 6);
          // Padé order limits how many unstable poles it can show, so only stability is compared with dead time.
          if (loop.delay > 0) expect(c!.closed === 0, `${p.id} ${f}`).toBe(isStable(poles));
          else expect(c!.closed, `${p.id} ${f}`).toBe(poles.filter((z) => z.re > 0).length);
          if (c!.closed > 0) unstable++;
        }
      }
    }
    expect(unstable).toBeGreaterThan(20);
  });
  it('gives both gain limits of a conditionally stable loop', () => {
    const p = PRESETS.find((x) => x.id === 'reactor')!;
    const at = (k: number) => nyquistCount(series(pidTF({ kp: p.pid[0] * k, ki: p.pid[1] * k, kd: p.pid[2] * k, n: 10 }), readPlant(p).plant!))!.closed;
    const [down, up] = gainRange(series(pidTF({ kp: p.pid[0], ki: p.pid[1], kd: p.pid[2], n: 10 }), readPlant(p).plant!));
    expect([at(down * 0.99) > 0, at(down * 1.01), at(up * 0.99), at(up * 1.01) > 0]).toEqual([true, 0, 0, true]);
  });
  it('places the edge of stability at the delay margin', () => {
    const lag = [1, 3, 3, 1];
    const c = pidTF({ kp: 2.5, ki: 1, kd: 1.8, n: 10 });
    const dm = delayMargin(series(c, tf([1], lag)));
    expect(nyquistCount(series(c, tf([1], lag, dm * 0.99)))!.closed).toBe(0);
    expect(nyquistCount(series(c, tf([1], lag, dm * 1.01)))!.closed).toBe(2);
  });
  it('takes the delay margin from the crossover that runs out of time first', () => {
    // 1/(s(s+1)) plus a resonance at 30 rad/s, which lifts the gain past 1 again.
    const g = (L: number) => tf([1.2, 2.2, 0.6, 900], [1, 1.6, 900.6, 900, 0], L);
    const loop = g(0);
    expect(gainCrossovers(loop).length).toBeGreaterThan(1);
    const dm = delayMargin(loop);
    // The smallest phase margin belongs to the slow crossover and would allow far more.
    const m = margins(loop);
    expect(dm).toBeLessThan(((m.phaseMargin * Math.PI) / 180 / m.wGain) * 0.2);
    expect([loop, g(dm * 0.99), g(dm * 1.01)].map((x) => nyquistCount(x)!.closed)).toEqual([0, 0, 2]);
  });
  it('declines undamped open-loop poles', () => expect(nyquistCount(tf([1], [1, 0, 1]))).toBeNull());
});
