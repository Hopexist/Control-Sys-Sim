import { isLoopStable } from '../engine/frequency';
import { measurementNoise, rmsDifference } from '../engine/noise';
import { type LoopOptions, type LoopResult, autoDuration, simulateLoop, stepMetrics } from '../engine/simulate';
import { isSampledStable, longestSampleTime, sampledLoop, sampledMargins, simulateSampled } from '../engine/sampled';
import { type PID, type TF, actionSign, closedLoopPoles, freqRange, margins, maxRe, pidTF, series } from '../engine/tf';
import { scoringDisturbance, zieglerNicholsReaction, zieglerNicholsUltimate } from '../engine/tuning';
import { FILTER_N, PRESETS, type State, type Store } from '../state';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h, withUnit } from '../ui/dom';
import { slider, toggle } from '../ui/fields';
import { gainSliders } from '../ui/gains';
import { Before } from '../ui/before';
import { DIVERGE_CLIP, figures, phaseMarginText, readout, setVerdict, stepRows } from '../ui/readout';
import { type View } from './view';

export const pidOf = (s: State): PID => ({ kp: s.kp, ki: s.ki, kd: s.kd, n: s.filter });

/** Say in words how a stable loop behaves. */
export function describe(ms: number, settling: number, overshoot: number): { tone: 'good' | 'warn'; text: string } {
  const settle = Number.isFinite(settling) ? `Settles in ${fmt(settling)} s with ${fmt(overshoot, 2)} % overshoot` : 'Does not settle within 2 % of the setpoint';
  if (ms > 2.5) return { tone: 'warn', text: `Stable but fragile. ${settle}, and a small change in the plant could make it oscillate.` };
  if (!Number.isFinite(settling)) return { tone: 'warn', text: `Stable. ${settle} in the time shown.` };
  return { tone: 'good', text: `Stable. ${settle}.` };
}

export function pidView(store: Store): View {
  const fields = [...gainSliders(store),
    slider(store, { key: 'filter', label: 'Derivative filter N', name: 'Derivative filter N', hint: 'Lower filters more', min: 1, max: 100, log: true })];
  const noise = slider(store, { key: 'noise', label: 'Measurement noise', name: 'Measurement noise in percent of the setpoint', hint: 'Of the setpoint', min: 0, max: 10, zero: true, unit: '%' });
  const reseed = h('button', { type: 'button', onclick: () => store.set({ seed: (store.state.seed % 9999) + 1 }) }, 'Try other noise');
  const options = [
    toggle(store, 'load', 'Add a load disturbance halfway'),
    toggle(store, 'dom', 'Derivative acts on the measurement', 'Avoids a spike when the setpoint steps'),
    toggle(store, 'limit', 'Limit the control signal'),
  ];
  const umax = slider(store, { key: 'umax', label: 'Limit', name: 'Control signal limit', min: 0.1, max: 100, log: true });
  const aw = toggle(store, 'aw', 'Anti-windup', 'Stops the integral growing while the signal is at its limit');
  const limits = h('div', { class: 'sub' }, umax.el, aw.el);
  const ts = slider(store, { key: 'ts', label: 'Sample time', name: 'Sample time in seconds, zero for a continuous controller', hint: '0 is continuous', min: 0.001, max: 10, log: true, zero: true, unit: 's' });
  const tend = slider(store, { key: 'tend', label: 'Plot length', name: 'Plot length in seconds, zero for automatic', hint: '0 is automatic', min: 0.1, max: 1000, log: true, zero: true, unit: 's' });

  let plant: TF | null = null;
  const znNote = h('p', { class: 'note-text' });
  const zn = h('button', {
    type: 'button',
    onclick: () => {
      if (!plant) return;
      const r = rule(plant);
      if (r.ok) store.set({ kp: round(r.pid.kp), ki: round(r.pid.ki), kd: round(r.pid.kd), filter: FILTER_N });
    },
  }, 'Use Ziegler–Nichols gains');
  /** The gains that came with the chosen plant. */
  const original = (s: State) => PRESETS.find((p) => p.id === s.preset)?.pid ?? null;
  const reset = h('button', {
    type: 'button', class: 'quiet',
    onclick: () => {
      const p = original(store.state);
      if (p) store.set({ kp: p[0], ki: p[1], kd: p[2], filter: FILTER_N });
    },
  }, 'Reset gains');
  const rule = (g: TF) => {
    const a = zieglerNicholsUltimate(g, 'PID', FILTER_N);
    return a.ok ? a : zieglerNicholsReaction(g, 'PID', FILTER_N);
  };
  const round = (x: number) => Number(x.toPrecision(3));

  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'PID gains'), ...fields.map((f) => f.el), h('div', { class: 'row' }, zn, reset), znNote,
    h('h2', {}, 'Conditions'), ...options.map((f) => f.el), limits, ts.el, noise.el, h('div', { class: 'noise-more' }, reseed, h('p', { class: 'note-text' }, 'The step figures leave the noise out. Lower the derivative filter N to calm the control signal.')), tend.el);

  const yChart = new LineChart('Step response', '', 'tall');
  const uChart = new LineChart('Control signal', '', 'short');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let run: LoopResult | null = null;
  let measured: Float64Array | null = null;
  let tMax = 1;
  const table = dataTable(() => (run ? [{ name: 'Output y', t: run.t, y: run.y }, ...(measured ? [{ name: 'Measured', t: run.t, y: measured }] : []), { name: 'Control u', t: run.t, y: run.u }] : []), () => tMax);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, yChart.el, status), figures(info), uChart.el, table);
  const before = new Before<{ setup: LoopOptions; ts: number }>();
  /** The design from before the change, on the test that the plot shows now. */
  let oldRun: { of: LoopOptions; test: string; run: LoopResult } | null = null;
  const simulateWith = (o: LoopOptions, ts: number) => (ts > 0 ? simulateSampled(o, ts) : simulateLoop(o));
  let lastPlant = '';
  let limitKey = '';
  /** NaN while the search has not run yet. */
  let longest = 0;
  let searchTime = 0;
  let searchTimer = 0;

  return {
    controls,
    plots,
    update(s, g) {
      plant = g;
      [...fields, ...options, umax, aw, ts, noise, tend].forEach((f) => f.sync(s));
      const p = original(s);
      reset.hidden = !p;
      reset.disabled = !!p && s.kp === p[0] && s.ki === p[1] && s.kd === p[2] && s.filter === FILTER_N;
      limits.hidden = !s.limit;
      reseed.parentElement!.hidden = s.noise === 0;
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
      const sampling = s.ts > 0;
      const stable = sampling ? isSampledStable(g, pid, s.ts) : isLoopStable(loop);
      if (sampling && limitKey !== JSON.stringify([g, pid])) {
        limitKey = JSON.stringify([g, pid]);
        const search = () => {
          const start = performance.now();
          longest = longestSampleTime(g, pid);
          searchTime = performance.now() - start;
        };
        clearTimeout(searchTimer);
        // A slow search waits for a pause, so that the sliders stay quick.
        if (searchTime < 15) search();
        else {
          longest = NaN;
          searchTimer = window.setTimeout(() => {
            search();
            store.set({});
          }, 150);
        }
      }
      const simulate = (o: LoopOptions) => simulateWith(o, s.ts);
      const T = s.tend > 0 ? s.tend : autoDuration(g, pid, s.dom);
      const withLoad = s.load && stable;
      tMax = withLoad ? 2 * T : T;
      const load = scoringDisturbance(g);
      const setup: LoopOptions = {
        plant: g, pid, duration: tMax, disturbance: withLoad ? load : 0, disturbanceAt: withLoad ? T : Infinity,
        derivativeOnMeasurement: s.dom, antiWindup: s.aw, ...(s.limit ? { uMin: -s.umax, uMax: s.umax } : {}),
      };
      // The step figures describe the design, so they come from a run without noise.
      const clean = simulate(setup);
      const n = s.noise > 0 ? measurementNoise(g, tMax, s.noise / 100, s.seed) : null;
      run = n ? simulate({ ...setup, noise: n }) : clean;
      measured = n ? run.measured : null;
      const m = stepMetrics(clean.t, clean.y, 1, T);
      const events = withLoad ? [{ t: T, label: `Load of ${fmt(load)}` }] : [];
      const mg = sampling ? sampledMargins(sampledLoop(g, pid, s.ts), freqRange(loop)[0], s.ts) : margins(loop);
      const off = pid.kp === 0 && pid.ki === 0 && pid.kd === 0;
      let d: { tone: 'good' | 'warn' | 'bad'; text: string };
      if (!stable && sampling && !off) {
        d = { tone: 'bad', text: Number.isNaN(longest) ? 'Unstable at this sample time.' : longest > 0 ? `Unstable at this sample time. Sample faster than every ${fmt(longest)} s.` : 'Unstable, however fast the controller samples.' };
      } else if (!stable) {
        const re = maxRe(poles);
        d = off
          ? { tone: 'warn', text: 'The controller is off. Raise a gain to close the loop.' }
          : { tone: 'bad', text: re < -1e-6 ? 'Unstable. The dead time makes the output swing ever wider.' : re < 1e-6 ? 'On the edge of instability. The loop never settles.' : `Unstable. The swing or drift doubles every ${fmt(Math.LN2 / re)} s.` };
      } else if (s.limit && run.diverged) d = { tone: 'bad', text: 'The control signal hits its limit and the plant runs away.' };
      else if (run.coarse) d = { tone: 'warn', text: sampling ? 'The plot is too long for this sample time. Shorten the plot.' : 'The gains are too fast to simulate over this length. Shorten the plot.' };
      else d = off ? { tone: 'warn', text: 'The controller is off. Raise a gain to close the loop.' }
        : pid.kp * actionSign(g) < 0 ? { tone: 'warn', text: 'Stable, but the proportional gain has the wrong sign for this plant.' }
        : describe(mg.ms, m.settlingTime, m.overshoot);
      setVerdict(status, d.tone, d.text);

      const prior = before.next(sig, JSON.stringify([pid, s.ts, s.dom, s.limit, s.umax, s.aw]), stable && !clean.diverged ? { setup, ts: s.ts } : null);
      const test = JSON.stringify([tMax, withLoad]);
      if (prior && (oldRun?.of !== prior.setup || oldRun.test !== test)) {
        const { duration, disturbance, disturbanceAt } = setup;
        oldRun = { of: prior.setup, test, run: simulateWith({ ...prior.setup, duration, disturbance, disturbanceAt }, prior.ts) };
      }
      const old = prior && !oldRun!.run.diverged ? oldRun!.run : null;
      const ghost = (y: 'y' | 'u') => (old ? [{ id: 'old', label: 'Before the change', pen: '--muted', t: old.t, y: old[y], dash: '3 5', ghost: true }] : []);
      yChart.update({
        series: [
          ...ghost('y'),
          ...(measured ? [{ id: 'm', label: 'Measured', pen: '--muted', t: run.t, y: measured, thin: true }] : []),
          { id: 'y', label: 'Output', pen: '--pen-mine', t: run.t, y: run.y },
        ], tMax,
        refs: [{ y: 1, label: 'Setpoint 1' }], events, clip: stable && !run.diverged ? undefined : DIVERGE_CLIP,
        summary: `Step response over ${fmt(tMax)} seconds. ${d.text}`,
      });
      const u0 = Math.max(1, Math.abs(clean.u[0]));
      uChart.update({
        series: [...ghost('u'), ...(n ? [
          { id: 'n', label: 'With noise', pen: '--muted', t: run.t, y: run.u, thin: true },
          { id: 'u', label: 'Without noise', pen: '--pen-mine', t: clean.t, y: clean.u },
        ] : [{ id: 'u', label: 'Control', pen: '--pen-mine', t: run.t, y: run.u }])], tMax,
        refs: s.limit ? [{ y: s.umax, label: `Limit ${fmt(s.umax)}` }, { y: -s.umax, label: `Limit −${fmt(s.umax)}` }] : [],
        events: withLoad ? [{ t: T, label: '' }] : [], clip: stable && !run.diverged ? undefined : [-5 * u0, 5 * u0],
        summary: `Control signal, starting at ${fmt(run.u[0])}.`,
      });
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Step'), readout(stable ? stepRows(m) : stepRows({ ...m, riseTime: NaN, settlingTime: NaN, overshoot: NaN, steadyStateError: NaN }))),
        h('section', {}, h('h3', {}, 'Robustness'), readout([
          ['Gain margin', stable ? (mg.gainMargin === Infinity ? 'No limit' : `× ${fmt(mg.gainMargin)}`) : '–', 'How far the loop gain can change before the loop turns unstable'],
          ['Phase margin', stable ? phaseMarginText(mg.phaseMargin) : '–', 'Smallest phase shift that makes the loop unstable'],
          ['Sensitivity peak', stable ? fmt(mg.ms) : '–', 'Below 2 is robust'],
          ...(sampling ? [['Longest sample time', Number.isNaN(longest) ? '…' : longest === Infinity ? 'No limit' : longest > 0 ? withUnit(longest, 's') : '–', 'Slower sampling than this makes the loop unstable'] as [string, string, string]] : []),
          ['Peak control', fmt(run.u.reduce((a, b) => Math.max(a, Math.abs(b)), 0)), 'Largest control signal in the plot'],
          ...(n && stable ? [['Shake from noise', fmt(rmsDifference(run, clean)), 'Typical size (RMS) of the noise in the control signal'] as [string, string, string]] : []),
        ])),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}
