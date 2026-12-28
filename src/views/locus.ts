import { cabs } from '../engine/poly';
import { leadLag, leadLagPid, phasePeak } from '../engine/leadlag';
import { type RootLocus, nearestOnLocus, polesAt, rootLocus } from '../engine/rootlocus';
import { type LoopResult, niceCeil, simulateLoop, stepMetrics } from '../engine/simulate';
import { type TF, closedLoopPoles, isStable, maxRe, pidTF, series, tf, timeScale } from '../engine/tf';
import { type State, type Store } from '../state';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h } from '../ui/dom';
import { segmented, slider } from '../ui/fields';
import { v } from '../ui/math';
import { DIVERGE_CLIP, figures, readout, setVerdict, stepRows } from '../ui/readout';
import { SPlane } from '../ui/splane';
import { pidOf } from './pid';
import { type View } from './view';

const point = (z: { re: number; im: number }) => (Math.abs(z.im) < 1e-6 * Math.max(1, cabs(z)) ? fmt(z.re) : `${fmt(z.re)} ± ${fmt(Math.abs(z.im))}j`);

export function locusView(store: Store): View {
  const shape = segmented(store, 'shape', 'Multiply the gain by', [['gain', 'Nothing'], ['pid', 'Your PID'], ['lead', 'Lead–lag']]);
  const zero = slider(store, { key: 'zc', label: 'Zero', name: 'Compensator zero, distance left of the origin', hint: 'Left of the origin', min: 0.01, max: 100, log: true });
  const pole = slider(store, { key: 'pc', label: 'Pole', name: 'Compensator pole, distance left of the origin', hint: 'Left of the origin', min: 0.01, max: 1000, log: true });
  const effect = h('p', { class: 'note-text' });
  const dragNote = h('span', {}, ' Drag the two round tags to move the compensator’s pole and zero.');
  const lead = h('div', { class: 'sub' }, zero.el, pole.el, effect);
  const gain = slider(store, { key: 'k', label: v('K'), name: 'Loop gain', hint: 'Loop gain', min: 0.001, max: 1000, log: true, zero: true });
  const facts = h('div', {});
  const approx = h('p', { class: 'note-text' }, 'Dead time has infinitely many poles. The locus uses a second-order approximation of it. The step response is exact.');
  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'Root locus'), shape.el, lead, gain.el,
    h('p', { class: 'note-text' }, 'Drag a closed-loop pole, or click the curve, to set the gain.', dragNote), approx, facts);

  let locus: RootLocus | null = null;
  let sig = '';
  const plane = new SPlane('Closed-loop poles as K grows', (s) => {
    if (!locus) return;
    const p = nearestOnLocus(locus, s);
    store.set({ k: Number(p.k.toPrecision(3)) });
  }, (id, s) => store.set({ [id]: Number(Math.max(0.01, -s.re).toPrecision(3)) }));
  const chart = new LineChart('Step response', '', 'medium');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let run: LoopResult | null = null;
  let tMax = 1;
  const table = dataTable(() => (run ? [{ name: 'Output y', t: run.t, y: run.y }] : []), () => tMax);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, plane.el, status), chart.el, figures(info), table);

  return {
    controls,
    plots,
    update(s: State, g: TF) {
      [shape, zero, pole, gain].forEach((f) => f.sync(s));
      const usePid = s.shape === 'pid';
      const pid = pidOf(s);
      const useLead = s.shape === 'lead';
      lead.hidden = dragNote.hidden = !useLead;
      effect.textContent = describeLead(s.zc, s.pc);
      const shapeTf = usePid ? pidTF(pid) : useLead ? leadLag(s.zc, s.pc) : tf([1], [1]);
      const off = usePid && shapeTf.num.every((c) => c === 0);
      const loop = off ? g : series(shapeTf, g);
      approx.hidden = g.delay === 0;
      const next = JSON.stringify(loop);
      if (next !== sig) {
        sig = next;
        locus = rootLocus(loop);
        const L = locus;
        facts.replaceChildren(h('h2', {}, 'Construction'), readout([
          ['Open-loop poles', L.poles.length ? listPoints(L.poles) : 'None'],
          ['Zeros', L.zeros.length ? listPoints(L.zeros) : 'None'],
          ['Asymptotes', L.angles.length ? L.angles.map((a) => `${fmt(a > 180 ? a - 360 : a)}°`).join(', ') : 'None'],
          ...(L.angles.length ? [['Asymptotes meet at', fmt(L.centroid)] as [string, string]] : []),
          ['Breakaway points', L.breakPoints.length ? L.breakPoints.map((b) => `${fmt(b.re)} at K = ${fmt(b.k)}`).join('; ') : 'None'],
          ['Axis crossings', L.crossings.length ? L.crossings.map((c) => `±${fmt(c.im)}j at K = ${fmt(c.k)}`).join('; ') : 'None'],
        ]));
      }
      const L = locus!;
      const closed = polesAt(L, s.k);
      // The exact loop, rather than the drawn approximation, decides stability.
      const exact = closedLoopPoles(tf(loop.num.map((c) => c * s.k), loop.den, loop.delay));
      const stable = isStable(exact);
      plane.update({
        extent: Math.max(L.extent, 1e-3), branches: L.branches, poles: L.poles, zeros: L.zeros, closed,
        asymptotes: { centroid: L.centroid, angles: L.angles },
        handles: useLead ? [
          { id: 'zc', at: -s.zc, kind: 'zero' }, { id: 'pc', at: -s.pc, kind: 'pole' },
        ] : [],
        marks: [
          ...L.crossings.slice(0, 1).map((c) => ({ at: { re: 0, im: c.im }, label: `K = ${fmt(c.k)}` })),
        ],
        summary: `Root locus. At K = ${fmt(s.k)} the closed-loop poles are ${listPoints(closed)}.`,
      });

      const scale = timeScale(g);
      const re = maxRe(exact);
      const T = niceCeil(stable
        ? Math.min(Math.max(6 / -re, scale), 40 * scale)
        : Math.min(Math.max(re > 1e-6 ? 4 / re : Infinity, scale), 40 * scale));
      tMax = T;
      run = simulateLoop({
        plant: g, duration: T, derivativeOnMeasurement: false,
        pid: usePid ? { ...pid, kp: pid.kp * s.k, ki: pid.ki * s.k, kd: pid.kd * s.k } : useLead ? leadLagPid(s.k, s.zc, s.pc) : { kp: s.k, ki: 0, kd: 0, n: pid.n },
      });
      const m = stepMetrics(run.t, run.y, 1);
      const fast = exact.filter((p) => p.re >= re - 1e-9);
      const zeta = fast.length ? -fast[0].re / cabs(fast[0]) : NaN;
      const text = s.k === 0 ? 'At K = 0 the loop is open.'
        : !stable ? (Math.abs(re) < 1e-3 * cabs(fast[0]) ? 'On the edge of instability: poles sit on the imaginary axis.' : 'Unstable. At least one closed-loop pole is in the right half-plane.')
        : `Stable. The slowest pole is at ${point(fast[0])}${fast[0].im !== 0 ? `, with damping ratio ${fmt(zeta, 2)}` : ''}.`;
      setVerdict(status, s.k === 0 ? 'warn' : !stable ? 'bad' : zeta < 0.2 ? 'warn' : 'good', text);
      chart.update({
        series: [{ id: 'y', label: 'Output', pen: '--pen-mine', t: run.t, y: run.y }], tMax: T,
        refs: [{ y: 1, label: 'Setpoint 1' }], clip: stable ? undefined : DIVERGE_CLIP,
        summary: `Closed-loop step response at K = ${fmt(s.k)}. ${text}`,
      });
      const blank = { ...m, riseTime: NaN, settlingTime: NaN, overshoot: NaN, steadyStateError: NaN };
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Step'), readout(stepRows(stable ? m : blank))),
        h('section', {}, h('h3', {}, 'Closed-loop poles'), readout(unique(closed).map((p, i) => [`Pole ${i + 1}`, point(p)]))),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}

/** What the compensator does, in words. */
export function describeLead(z: number, p: number): string {
  if (z === p) return 'The zero and pole cancel, so this changes nothing. Move them apart.';
  const { phase, w } = phasePeak(z, p);
  return p > z
    ? `Lead: adds up to ${fmt(phase, 3)}° of phase, at ${fmt(w)} rad/s. This pulls the branches left.`
    : `Lag: raises the gain ${fmt(z / p)}-fold at low frequency, which cuts the final error. It costs up to ${fmt(-phase, 3)}° of phase, at ${fmt(w)} rad/s.`;
}

/** One entry per conjugate pair. */
const unique = (z: { re: number; im: number }[]) => z.filter((p) => p.im >= 0);

export function listPoints(z: { re: number; im: number }[]): string {
  const count = new Map<string, number>();
  unique(z).forEach((p) => count.set(point(p), (count.get(point(p)) ?? 0) + 1));
  return [...count].map(([p, n]) => (n > 1 ? `${p} ×${n}` : p)).join(', ');
}
