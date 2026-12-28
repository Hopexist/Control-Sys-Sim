import { cabs, roots } from '../engine/poly';
import { niceCeil, stepMetrics } from '../engine/simulate';
import {
  type FeedbackRun, type SS, ctrb, dominantPoles, eig, lqr, madd, matmul, mscale, obsv, parseMatrix, place,
  placeObserver, rank, referenceGain, simulateFeedback, ss2tf, ssProblem, tf2ss, transpose,
} from '../engine/statespace';
import { type TF, isStable, maxRe, rational } from '../engine/tf';
import { type State, type Store } from '../state';
import { Before } from '../ui/before';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h } from '../ui/dom';
import { entry, segmented, select, slider, toggle } from '../ui/fields';
import { v } from '../ui/math';
import { figures, readout, setVerdict, stepRows } from '../ui/readout';
import { SPlane } from '../ui/splane';
import { listPoints } from './locus';
import { type View } from './view';

const show = (m: number[][]) => m.map((r) => r.map((c) => String(Number(c.toPrecision(6)))).join(' ')).join('\n');

/** Cart of 0.5 kg with a 0.2 kg pendulum 0.3 m long. States: position, velocity, angle, angular rate. */
const PENDULUM = { A: '0 1 0 0\n0 0 -3.92 0\n0 0 0 1\n0 0 45.7333 0', B: '0\n2\n0\n-6.66667', C: '1 0 0 0', D: '0' };

export function stateSpaceView(store: Store): View {
  let current: SS | null = null;
  const source = select(store, 'source', 'Model', [
    ['plant', 'From the plant above'], ['pendulum', 'Inverted pendulum on a cart'], ['custom', 'Your own matrices'],
  ], (pick) => {
    if (pick === 'pendulum') store.set({ source: 'pendulum', ...PENDULUM, zeta: 0.8, wn: 1.5 });
    else if (pick === 'custom' && current) {
      store.set({ source: 'custom', A: show(current.A), B: show(current.B), C: show(current.C), D: String(current.D) });
    } else store.set({ source: 'plant' });
  });
  const texts = (s: State) => (s.source === 'plant' && current
    ? { A: show(current.A), B: show(current.B), C: show(current.C), D: String(current.D) }
    : s.source === 'pendulum' ? PENDULUM : s);
  const mats = (['A', 'B', 'C', 'D'] as const).map((k) => entry({
    label: v(k), name: `Matrix ${k}`, formula: true, area: k !== 'D', get: (s) => texts(s)[k],
    // Editing any matrix takes the model over from its source.
    set: (value) => store.set({ ...texts(store.state), source: 'custom', [k]: value }),
  }));
  const design = segmented(store, 'design', 'Design by', [['place', 'Pole placement'], ['lqr', 'LQR']]);
  const zeta = slider(store, { key: 'zeta', label: v('ζ'), name: 'Damping ratio', hint: 'Damping ratio', min: 0.1, max: 1.5 });
  const wn = slider(store, { key: 'wn', label: v('ω', 'n'), name: 'Natural frequency', hint: 'Natural frequency', min: 0.05, max: 50, log: true, unit: 'rad/s' });
  const q = slider(store, { key: 'q', label: v('q'), name: 'Output error weight', hint: 'Weight on output error', min: 0.01, max: 10000, log: true });
  const r = slider(store, { key: 'r', label: v('r'), name: 'Control effort weight', hint: 'Weight on control effort', min: 0.001, max: 100, log: true });
  const placeBox = h('div', {}, zeta.el, wn.el);
  const lqrBox = h('div', {}, q.el, r.el);
  const est = toggle(store, 'est', 'Estimate the states', 'Uses the output alone, and starts with a wrong guess');
  const speed = slider(store, { key: 'speed', label: 'Estimator speed', name: 'Estimator speed relative to the controller', min: 1, max: 20, log: true, unit: '×' });
  const approx = h('p', { class: 'note-text' }, 'Dead time is replaced by a second-order approximation, which adds two states.');
  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'Model'), source.el, h('div', { class: 'matrices' }, ...mats.map((m) => m.el)), approx,
    h('h2', {}, 'State feedback'), design.el, placeBox, lqrBox, est.el, speed.el);

  const yChart = new LineChart('Step response', '', 'tall');
  const uChart = new LineChart('Control signal', '', 'short');
  const plane = new SPlane('Poles before and after feedback');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let run: FeedbackRun | null = null;
  let tMax = 1;
  const table = dataTable(() => (run ? [
    { name: 'Output y', t: run.t, y: run.y }, ...(run.yHat ? [{ name: 'Estimated y', t: run.t, y: run.yHat }] : []), { name: 'Control u', t: run.t, y: run.u },
  ] : []), () => tMax);
  const before = new Before<(duration: number) => FeedbackRun>();
  const results = h('div', { class: 'stack' }, uChart.el, h('div', { class: 'pair' }, plane.el, figures(info)), table);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, yChart.el, status), results);

  /** A dead time too short to matter would only add extremely fast states, which ruin the arithmetic. */
  const negligible = (s: State, g: TF) => {
    if (g.delay === 0) return true;
    let pace = s.wn;
    if (s.design === 'lqr') {
      const { A, B, C } = tf2ss({ ...g, delay: 0 });
      const K = lqr(A, B, mscale(matmul(transpose(C), C), s.q), s.r)?.K;
      pace = K ? Math.max(...eig(madd(A, matmul(B, K), -1)).map(cabs)) : 0;
    }
    return g.delay * Math.max(pace * (s.est ? s.speed : 1), ...roots(g.den).map(cabs)) < 1e-3;
  };

  const read = (s: State, g: TF): SS | null => {
    mats.forEach((m) => m.fail(null));
    if (s.source === 'plant') return tf2ss(negligible(s, g) ? { ...g, delay: 0 } : rational(g, 2));
    const src = texts(s);
    const parsed: number[][][] = [];
    for (const [i, k] of (['A', 'B', 'C', 'D'] as const).entries()) {
      try {
        parsed.push(parseMatrix(src[k], k));
      } catch (e) {
        mats[i].fail((e as Error).message);
        return null;
      }
    }
    let [A, B, C] = parsed;
    // Accept B typed as a row, or C typed as a column.
    if (B.length === 1 && B[0].length === A.length) B = transpose(B);
    if (C[0].length === 1 && C.length === A.length) C = transpose(C);
    const out = { A, B, C, D: parsed[3][0][0] };
    const problem = ssProblem(out);
    if (problem) {
      mats['ABCD'.indexOf(problem[0]) >= 0 ? 'ABCD'.indexOf(problem[0]) : 0].fail(problem);
      return null;
    }
    return out;
  };
  const stop = (text: string) => {
    run = null;
    setVerdict(status, 'bad', text);
    yChart.el.classList.add('stale');
    results.classList.add('stale');
  };

  return {
    controls,
    plots,
    update(s, g) {
      const sys = read(s, g);
      if (sys) current = sys;
      [source, design, zeta, wn, q, r, est, speed, ...mats].forEach((f) => f.sync(s));
      approx.hidden = !(s.source === 'plant' && !negligible(s, g));
      placeBox.hidden = s.design !== 'place';
      lqrBox.hidden = s.design !== 'lqr';
      speed.el.hidden = !s.est;
      if (!sys) return stop('Fix the marked matrix to see a response.');

      const n = sys.A.length;
      const rc = rank(ctrb(sys.A, sys.B));
      const ro = rank(obsv(sys.A, sys.C));
      let K: number[][] | null;
      if (s.design === 'place') {
        K = place(sys.A, sys.B, dominantPoles(n, s.zeta, s.wn));
        if (!K) return stop(`Not controllable: the input reaches ${rc} of ${n} states, so the poles cannot be placed freely. LQR may still work.`);
      } else {
        K = lqr(sys.A, sys.B, mscale(matmul(transpose(sys.C), sys.C), s.q), s.r)?.K ?? null;
        if (!K) return stop('LQR has no stabilizing solution. A mode that does not decay is out of reach of the input or invisible in the output.');
      }
      const N = referenceGain(sys, K);
      if (N === null) return stop('The model has a zero at s = 0, so its output always returns to 0 and cannot follow a step.');
      const Acl = madd(sys.A, matmul(sys.B, K), -1);
      const closed = eig(Acl);
      let L: number[][] | undefined;
      if (s.est) {
        // Aim the estimator at the pace of the controller's dominant poles.
        const pace = Math.min(...closed.map(cabs)) * s.speed;
        const found = placeObserver(sys.A, sys.C, dominantPoles(n, 0.8, pace));
        if (!found) return stop(`Not observable: the output reveals ${ro} of ${n} states, so the rest cannot be estimated.`);
        L = found;
      }
      const slow = -maxRe(closed);
      const T = niceCeil(8 / Math.max(slow, 1e-6));
      tMax = T;
      const cc = matmul(sys.C, transpose(sys.C))[0][0];
      const guess = sys.C[0].map((c) => (0.3 * c) / cc);
      run = simulateFeedback(sys, K, N, T, L, guess);
      if (!isStable(closed) || run.diverged) return stop('The design is numerically unstable. Ask for slower poles.');
      yChart.el.classList.remove('stale');
      results.classList.remove('stale');

      const m = stepMetrics(run.t, run.y, 1);
      setVerdict(status, Number.isFinite(m.settlingTime) && m.overshoot <= 50 ? 'good' : 'warn', Number.isFinite(m.settlingTime)
        ? `Settles in ${fmt(m.settlingTime)} s with ${fmt(m.overshoot, 2)} % overshoot, and a peak control signal of ${fmt(peak(run.u))}.`
        : 'Stable, but it does not settle within 2 % in the time shown.');
      const old = before.next(JSON.stringify(sys), JSON.stringify([K, L]), (d) => simulateFeedback(sys, K, N, d, L, guess))?.(T);
      const ghost = (y: 'y' | 'u') => (old ? [{ id: 'old', label: 'Before the change', pen: '--muted', t: old.t, y: old[y], dash: '3 5', ghost: true }] : []);
      yChart.update({
        series: [
          ...ghost('y'),
          { id: 'y', label: 'Output', pen: '--pen-mine', t: run.t, y: run.y },
          ...(run.yHat ? [{ id: 'yh', label: 'Estimated output', pen: '--pen-alt', t: run.t, y: run.yHat, dash: '6 4' }] : []),
        ],
        tMax: T, refs: [{ y: 1, label: 'Setpoint 1' }], summary: `Step response under state feedback. ${status.textContent}`,
      });
      uChart.update({
        series: [...ghost('u'), { id: 'u', label: 'Control', pen: '--pen-mine', t: run.t, y: run.u }], tMax: T,
        summary: `Control signal with a peak of ${fmt(peak(run.u))}.`,
      });
      const open = eig(sys.A);
      const zeros = roots(ss2tf(sys).num);
      plane.update({
        extent: Math.max(...[...open, ...closed].map(cabs), 1e-3), poles: open, zeros, closed,
        summary: `Open-loop poles ${listPoints(open)}. Closed-loop poles ${listPoints(closed)}.`,
      });
      const row = (a: number[]) => a.map((x) => fmt(x)).join(', ');
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Step'), readout(stepRows(m))),
        h('section', {}, h('h3', {}, 'Design'), readout([
          ['Gain K', row(K[0]), 'Weight of each state in the control signal'],
          ['Reference gain N', fmt(N), 'Scales the setpoint so that the final error is zero'],
          ...(L ? [['Estimator gain L', row(L.map((x) => x[0])), 'How strongly the measured output corrects each estimated state'] as [string, string, string]] : []),
          ['Controllable', rc === n ? 'Yes' : `${rc} of ${n} states`, 'Whether the input can move every state'],
          ['Observable', ro === n ? 'Yes' : `${ro} of ${n} states`, 'Whether the output reveals every state'],
        ])),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}

const peak = (u: Float64Array) => u.reduce((a, b) => Math.max(a, Math.abs(b)), 0);
