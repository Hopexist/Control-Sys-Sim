import { type LoopResult, autoDuration, simulateLoop, stepMetrics } from '../engine/simulate';
import { type PID, type TF, actionSign, closedLoopPoles, isStable, margins, maxRe, pidTF, series } from '../engine/tf';
import { scoringDisturbance, zieglerNicholsReaction, zieglerNicholsUltimate } from '../engine/tuning';
import { FILTER_N, type State, type Store } from '../state';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h, withUnit } from '../ui/dom';
import { slider, toggle } from '../ui/fields';
import { v } from '../ui/math';
import { DIVERGE_CLIP, readout, setVerdict, stepRows } from '../ui/readout';
import { type View } from './view';

export const pidOf = (s: State): PID => ({ kp: s.kp, ki: s.ki, kd: s.kd, n: FILTER_N });

/** Say in words how a stable loop behaves. */
export function describe(ms: number, settling: number, overshoot: number): { tone: 'good' | 'warn'; text: string } {
  const settle = Number.isFinite(settling) ? `Settles in ${fmt(settling)} s with ${fmt(overshoot, 2)} % overshoot` : 'Does not settle within 2 % of the setpoint';
  if (ms > 2.5) return { tone: 'warn', text: `Stable but fragile. ${settle}, and a small change in the plant could make it oscillate.` };
  if (!Number.isFinite(settling)) return { tone: 'warn', text: `Stable. ${settle} in the time shown.` };
  return { tone: 'good', text: `Stable. ${settle}.` };
}

export function pidView(store: Store): View {
  const gain = (key: 'kp' | 'ki' | 'kd', sub: string, name: string, hint: string) =>
    slider(store, { key, label: v('K', sub), name, hint, min: 0.01, max: 100, log: true, zero: true, signed: true });
  const fields = [
    gain('kp', 'p', 'Proportional gain', 'Proportional'),
    gain('ki', 'i', 'Integral gain', 'Integral'),
    gain('kd', 'd', 'Derivative gain', 'Derivative'),
  ];
  const options = [
    toggle(store, 'load', 'Add a load disturbance halfway'),
    toggle(store, 'dom', 'Derivative acts on the measurement', 'Avoids a spike when the setpoint steps'),
    toggle(store, 'limit', 'Limit the control signal'),
  ];
  const umax = slider(store, { key: 'umax', label: 'Limit', name: 'Control signal limit', min: 0.1, max: 100, log: true });
  const aw = toggle(store, 'aw', 'Anti-windup', 'Stops the integral growing while the signal is at its limit');
  const limits = h('div', { class: 'sub' }, umax.el, aw.el);
  const tend = slider(store, { key: 'tend', label: 'Plot length', name: 'Plot length in seconds, zero for automatic', hint: '0 is automatic', min: 0.1, max: 1000, log: true, zero: true, unit: 's' });

  let plant: TF | null = null;
  const znNote = h('p', { class: 'note-text' });
  const zn = h('button', {
    type: 'button',
    onclick: () => {
      if (!plant) return;
      const r = rule(plant);
      if (r.ok) store.set({ kp: round(r.pid.kp), ki: round(r.pid.ki), kd: round(r.pid.kd) });
    },
  }, 'Use Ziegler–Nichols gains');
  const rule = (g: TF) => {
    const a = zieglerNicholsUltimate(g, 'PID', FILTER_N);
    return a.ok ? a : zieglerNicholsReaction(g, 'PID', FILTER_N);
  };
  const round = (x: number) => Number(x.toPrecision(3));

  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'PID gains'), ...fields.map((f) => f.el), zn, znNote,
    h('h2', {}, 'Conditions'), ...options.map((f) => f.el), limits, tend.el);

  const yChart = new LineChart('Step response', '', 'tall');
  const uChart = new LineChart('Control signal', '', 'short');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let run: LoopResult | null = null;
  let tMax = 1;
  const table = dataTable(() => (run ? [{ name: 'Output y', t: run.t, y: run.y }, { name: 'Control u', t: run.t, y: run.u }] : []), () => tMax);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, yChart.el, status), uChart.el, info, table);
  let lastPlant = '';

  return {
    controls,
    plots,
    update(s, g) {
      plant = g;
      [...fields, ...options, umax, aw, tend].forEach((f) => f.sync(s));
      limits.hidden = !s.limit;
      const sig = JSON.stringify(g);
      if (sig !== lastPlant) {
        lastPlant = sig;
        const r = rule(g);
        zn.disabled = !r.ok;
        znNote.textContent = r.ok ? '' : `Ziegler–Nichols does not apply here: ${r.reason}.`;
        znNote.hidden = r.ok;
      }
      const pid = pidOf(s);
      const loop = series(pidTF(pid), g);
      const poles = closedLoopPoles(loop);
      const stable = isStable(poles);
      const T = s.tend > 0 ? s.tend : autoDuration(g, pid, s.dom);
      const withLoad = s.load && stable;
      tMax = withLoad ? 2 * T : T;
      const load = scoringDisturbance(g);
      run = simulateLoop({
        plant: g, pid, duration: tMax, disturbance: withLoad ? load : 0, disturbanceAt: withLoad ? T : Infinity,
        derivativeOnMeasurement: s.dom, antiWindup: s.aw, ...(s.limit ? { uMin: -s.umax, uMax: s.umax } : {}),
      });
      const m = stepMetrics(run.t, run.y, 1, T);
      const events = withLoad ? [{ t: T, label: `Load of ${fmt(load)}` }] : [];
      const mg = margins(loop);
      const off = pid.kp === 0 && pid.ki === 0 && pid.kd === 0;
      let d: { tone: 'good' | 'warn' | 'bad'; text: string };
      if (!stable) {
        const re = maxRe(poles);
        d = off
          ? { tone: 'warn', text: 'The controller is off. Raise a gain to close the loop.' }
          : { tone: 'bad', text: re < 1e-6 ? 'On the edge of instability. The loop never settles.' : `Unstable. The swing or drift doubles every ${fmt(Math.LN2 / re)} s.` };
      } else if (s.limit && run.diverged) d = { tone: 'bad', text: 'The control signal hits its limit and the plant runs away.' };
      else if (run.coarse) d = { tone: 'warn', text: 'The gains are too fast to simulate over this length. Shorten the plot.' };
      else d = off ? { tone: 'warn', text: 'The controller is off. Raise a gain to close the loop.' }
        : pid.kp * actionSign(g) < 0 ? { tone: 'warn', text: 'Stable, but the proportional gain has the wrong sign for this plant.' }
        : describe(mg.ms, m.settlingTime, m.overshoot);
      setVerdict(status, d.tone, d.text);

      yChart.update({
        series: [{ id: 'y', label: 'Output', pen: '--pen-mine', t: run.t, y: run.y }], tMax,
        refs: [{ y: 1, label: 'Setpoint 1' }], events, clip: stable && !run.diverged ? undefined : DIVERGE_CLIP,
        summary: `Step response over ${fmt(tMax)} seconds. ${d.text}`,
      });
      const u0 = Math.max(1, Math.abs(run.u[0]));
      uChart.update({
        series: [{ id: 'u', label: 'Control', pen: '--pen-mine', t: run.t, y: run.u }], tMax,
        refs: s.limit ? [{ y: s.umax, label: `Limit ${fmt(s.umax)}` }, { y: -s.umax, label: `Limit −${fmt(s.umax)}` }] : [],
        events: withLoad ? [{ t: T, label: '' }] : [], clip: stable && !run.diverged ? undefined : [-5 * u0, 5 * u0],
        summary: `Control signal, starting at ${fmt(run.u[0])}.`,
      });
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Step'), readout(stable ? stepRows(m) : stepRows({ ...m, riseTime: NaN, settlingTime: NaN, overshoot: NaN, steadyStateError: NaN }))),
        h('section', {}, h('h3', {}, 'Robustness'), readout([
          ['Gain margin', stable ? (mg.gainMargin === Infinity ? 'No limit' : `× ${fmt(mg.gainMargin)}`) : '–', 'How far the loop gain can change before the loop turns unstable'],
          ['Phase margin', stable ? withUnit(mg.phaseMargin, '°') : '–', 'Extra phase lag the loop can take'],
          ['Sensitivity peak', stable ? fmt(mg.ms) : '–', 'Below 2 is robust'],
          ['Peak control', fmt(run.u.reduce((a, b) => Math.max(a, Math.abs(b)), 0)), 'Largest control signal in the plot'],
        ])),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}
