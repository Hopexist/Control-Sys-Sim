import { type Candidate, type CompareRequest, type CompareResult, type MethodId, type Scores } from '../engine/compare';
import { describeVariation } from '../engine/robust';
import { type TF } from '../engine/tf';
import { FILTER_N, type State, type Store } from '../state';
import { LineChart, dataTable, penKey } from '../ui/chart';
import { fmt, h, scroller, withUnit } from '../ui/dom';
import { segmented, select, slider } from '../ui/fields';
import { METHODS } from '../ui/methods';
import { setVerdict, type Tone } from '../ui/readout';
import { pidOf } from './pid';
import { type View } from './view';

type Good = Extract<Candidate, { ok: true }>;
const meta = (id: MethodId) => METHODS.find((m) => m.id === id)!;
const GOALS = { both: 'setpoint step and load', setpoint: 'setpoint step', disturbance: 'load disturbance' } as const;

const ABOUT = {
  simc: 'SIMC, by Skogestad, shortens the plant to one or two lags with dead time, then tunes for a smooth, robust response.',
  cc: 'Cohen–Coon fits one lag with dead time to the open-loop step response. It aims for quick load recovery, so expect overshoot.',
  tl: 'Tyreus–Luyben starts from the ultimate gain like Ziegler–Nichols, with less gain and slower integral action.',
};

export function compareView(store: Store): View {
  const fields = [
    segmented(store, 'structure', 'Controller', [['PI', 'PI'], ['PID', 'PID']]),
    segmented(store, 'rule', 'Ziegler–Nichols method', [['ultimate', 'Ultimate gain'], ['reaction', 'Reaction curve']]),
    segmented(store, 'criterion', 'Minimize', [['ITAE', 'ITAE'], ['IAE', 'IAE'], ['ISE', 'ISE']]),
    select(store, 'goal', 'Judge it on', [['both', 'Setpoint step and load'], ['setpoint', 'Setpoint step only'], ['disturbance', 'Load disturbance only']]),
    slider(store, { key: 'maxMs', label: 'Sensitivity limit', name: 'Largest sensitivity peak', hint: 'Lower is more robust', min: 1.2, max: 4 }),
    slider(store, { key: 'maxU', label: 'Control limit', name: 'Largest control signal, zero for automatic', hint: '0 is automatic', min: 0.1, max: 1000, log: true, zero: true }),
  ];
  const budget = h('p', { class: 'note-text' });
  const spread = slider(store, { key: 'spread', label: 'Plant uncertainty', name: 'Plant uncertainty in percent', hint: 'Robustness test', min: 0, max: 50, zero: true, unit: '%' });
  const second = select(store, 'second', 'Second rule', [['simc', 'SIMC'], ['cc', 'Cohen–Coon'], ['tl', 'Tyreus–Luyben']]);
  const about = h('p', { class: 'note-text' });
  fields.push(spread, second);
  const controls = h('div', { class: 'controls' }, h('h2', {}, 'Optimization'), ...fields.slice(0, 1).map((f) => f.el), ...fields.slice(2, 6).map((f) => f.el), budget,
    h('h2', {}, 'Robustness'), spread.el,
    h('h2', {}, 'Classical rules'), fields[1].el, second.el, about,
    h('p', { class: 'note-text' }, 'ITAE weights the error by time, so it punishes slow tails. IAE counts all error equally. ISE punishes large errors most.'));

  const yChart = new LineChart('Step, then a load disturbance', '', 'tall');
  const uChart = new LineChart('Control signal', '', 'short');
  const status = h('div', { class: 'status' });
  const tableSlot = scroller('Scores');
  let result: CompareResult | null = null;
  const good = () => (result?.candidates.filter((c): c is Good => c.ok) ?? []);
  const robust = h('section', { class: 'stack' });
  const small = METHODS.map((m) => new LineChart(m.name, '', 'short'));
  const data = dataTable(() => good().flatMap((c) => [
    { name: `${meta(c.id).name} y`, t: c.t, y: c.y }, { name: `${meta(c.id).name} u`, t: c.t, y: c.u }]), () => (result ? 2 * result.loadAt : 1));
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, yChart.el, status), tableSlot, uChart.el, robust, data);

  let worker: Worker | null = null;
  let timer = 0;
  let sig = '';

  const request = (q: CompareRequest) => {
    // A newer request makes the running one useless, so stop it.
    worker?.terminate();
    worker = null;
    clearTimeout(timer);
    plots.setAttribute('aria-busy', 'true');
    setVerdict(status, 'warn', 'Optimizing…');
    status.classList.add('busy');
    timer = window.setTimeout(() => {
      const w = new Worker(new URL('../compare.worker.ts', import.meta.url), { type: 'module' });
      worker = w;
      w.onmessage = (e: MessageEvent<CompareResult>) => {
        w.terminate();
        worker = null;
        result = e.data;
        show(q);
      };
      w.onerror = () => {
        plots.removeAttribute('aria-busy');
        status.classList.remove('busy');
        setVerdict(status, 'bad', 'The optimizer stopped unexpectedly. Change a setting to run it again.');
        sig = '';
      };
      w.postMessage(q);
    }, 250);
  };

  const show = (q: CompareRequest) => {
    const r = result!;
    plots.removeAttribute('aria-busy');
    status.classList.remove('busy');
    const line = headline(r, q);
    setVerdict(status, line.tone, line.text);
    budget.textContent = `The control signal may reach ${fmt(r.maxU)} after the setpoint step. The search tried ${r.evaluations.toLocaleString('en')} tunings.`;
    const list = good();
    const steady = list.filter((c) => c.stable);
    const T = r.loadAt;
    const u = Math.max(1, ...steady.map((c) => c.scores.peakU));
    const chart = (get: (c: Good) => Float64Array) => list.map((c) => ({ ...meta(c.id), label: meta(c.id).name, t: c.t, y: get(c) }));
    yChart.update({
      series: chart((c) => c.y), tMax: 2 * T, refs: [{ y: 1, label: 'Setpoint 1' }], events: [{ t: T, label: `Load of ${fmt(r.load)}` }],
      clip: [-1.5, 3], summary: `Step responses of ${list.map((c) => meta(c.id).name).join(', ')}. ${line.text}`,
    });
    uChart.update({
      series: chart((c) => c.u), tMax: 2 * T, events: [{ t: T, label: '' }], clip: [-1.2 * u, 1.2 * u],
      summary: `Control signals. Largest peak ${fmt(u)}.`,
    });
    tableSlot.replaceChildren(scoreTable(r, q, store));
    robust.replaceChildren(...robustness(r, q, small));
    data.dispatchEvent(new Event('refresh'));
  };

  return {
    controls,
    plots,
    update(s: State, plant: TF) {
      fields.forEach((f) => f.sync(s));
      about.textContent = ABOUT[s.second];
      const q: CompareRequest = {
        plant, mine: pidOf(s), structure: s.structure, znRule: s.rule, second: s.second, criterion: s.criterion, goal: s.goal,
        maxMs: s.maxMs, maxU: s.maxU, derivativeOnMeasurement: s.dom, spread: s.spread / 100,
      };
      const next = JSON.stringify(q);
      if (next === sig) return;
      sig = next;
      request(q);
    },
  };
}

/** State the outcome in words, including when optimization does not win. */
export function headline(r: CompareResult, q: CompareRequest): { tone: Tone; text: string } {
  const zn = r.candidates.find((c) => c.id === 'zn')!;
  const opt = r.candidates.find((c) => c.id === 'opt')!;
  if (!opt.ok) return { tone: 'bad', text: `Optimization failed: ${opt.reason}.` };
  const limits = r.feasible ? '' : ' No tuning met both limits, so this is the closest one. Raise the sensitivity or control limit.';
  if (!zn.ok) return { tone: r.feasible ? 'good' : 'warn', text: `Ziegler–Nichols gives no answer: ${zn.reason}. Optimization does.${limits}` };
  if (!zn.stable) return { tone: r.feasible ? 'good' : 'warn', text: `The Ziegler–Nichols gains make this loop unstable. The optimized gains hold it.${limits}` };
  const change = 1 - opt.scores.score / zn.scores.score;
  const sens = `The sensitivity peak goes from ${fmt(zn.scores.ms)} to ${fmt(opt.scores.ms)}.`;
  const on = `${q.criterion} on the ${GOALS[q.goal]}`;
  if (change >= 0.01) return { tone: r.feasible ? 'good' : 'warn', text: `Optimization cuts ${on} by ${fmt(100 * change, 2)} %. ${sens}${limits}` };
  if (change > -0.01) return { tone: 'good', text: `Optimization and Ziegler–Nichols tie on ${on}. ${sens}${limits}` };
  const broken = [
    zn.scores.ms > q.maxMs * 1.01 ? 'sensitivity' : '', zn.scores.peakU > r.maxU * 1.01 ? 'control' : '',
  ].filter(Boolean).join(' and ');
  const why = broken ? `, but it breaks your ${broken} limit` : ', so the search missed a better tuning';
  return { tone: 'warn', text: `Ziegler–Nichols scores ${fmt(100 * (1 - zn.scores.score / opt.scores.score), 2)} % lower on ${on}${why}. ${sens}${limits}` };
}

/** Small multiples on one scale, one per method, with a table of worst cases. */
function robustness(r: CompareResult, q: CompareRequest, charts: LineChart[]): Node[] {
  const good = r.candidates.filter((c): c is Good => c.ok);
  if (!good.length) return [];
  const pct = Math.round(q.spread * 100);
  const cases = good[0].spread.cases;
  let [lo, hi] = [0, 1.1];
  for (const c of good) {
    c.spread.low.forEach((v) => (lo = Math.min(lo, v)));
    c.spread.high.forEach((v) => (hi = Math.max(hi, v)));
  }
  const yRange: [number, number] = [Math.max(-1.5, lo * 1.05), Math.min(3, hi * 1.05)];
  const parts = ['gain', 'time constants', ...(q.plant.delay > 0 ? ['dead time'] : [])];
  const intro = pct === 0
    ? 'Raise the plant uncertainty to test each tuning on plants that differ from the model.'
    : `Each tuning runs on ${cases} plants, with the ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]} at −${pct} %, nominal and +${pct} %. The shaded area covers every response.`;
  const grid = h('div', { class: 'multiples' }, ...good.map((c) => {
    const m = meta(c.id);
    const chart = charts[METHODS.findIndex((x) => x.id === c.id)];
    chart.update({
      series: [
        { id: 'n', label: 'Nominal', pen: m.pen, t: c.t, y: c.y },
        { id: 'w', label: 'Worst case', pen: m.pen, t: c.spread.t, y: c.spread.worstY, dash: '4 4' },
      ],
      tMax: 2 * r.loadAt, yRange, band: { t: c.spread.t, low: c.spread.low, high: c.spread.high, pen: m.pen, label: 'All plants' },
      refs: [{ y: 1, label: '' }],
      summary: `${m.name} on ${c.spread.cases} plants. ${c.spread.unstable} unstable. Worst case: ${describeVariation(c.spread.worst, q.plant)}.`,
    });
    return chart.el;
  }));
  const row = (name: string, get: (c: Good) => Node | string) =>
    h('tr', {}, h('th', { scope: 'row' }, name), ...good.map((c) => h('td', {}, get(c))));
  const worst = (v: number, unit = '') => (v === Infinity ? 'Unstable' : `${fmt(v)}${unit}`);
  const table = h('table', { class: 'scores' },
    h('caption', {}, `Worst result over ${cases} plants.`),
    h('thead', {}, h('tr', {}, h('td', {}), ...good.map((c) => h('th', { scope: 'col' }, penKey(meta(c.id)), meta(c.id).name)))),
    h('tbody', {},
      row('Unstable plants', (c) => (c.spread.unstable ? h('b', {}, `${c.spread.unstable} of ${cases}`) : 'None')),
      row(`Worst ${q.criterion}`, (c) => worst(c.spread.worstScore)),
      row('Worst overshoot', (c) => worst(c.spread.worstOvershoot, ' %')),
      row('Hardest plant', (c) => h('span', { class: 'why' }, describeVariation(c.spread.worst, q.plant)))));
  return [h('div', {}, h('h2', {}, 'When the plant is not what you modelled'), h('p', { class: 'note-text' }, intro)),
    ...(pct === 0 ? [] : [grid, scroller('Robustness scores', table)])];
}

function scoreTable(r: CompareResult, q: CompareRequest, store: Store): HTMLElement {
  const cols = r.candidates;
  const row = (name: string, get: (s: Scores) => number, text: (v: number) => string, title?: string) => {
    const vals = cols.map((c) => (c.ok && c.stable ? get(c.scores) : NaN));
    const finite = vals.filter(Number.isFinite);
    const best = finite.length > 1 ? Math.min(...finite) : NaN;
    return h('tr', {}, h('th', { scope: 'row', title }, name), ...vals.map((x) => {
      const win = Number.isFinite(x) && x <= best * 1.0005 + 1e-12;
      return h('td', { class: win ? 'best' : undefined }, text(x), win ? h('span', { class: 'sr-only' }, ' (best)') : null);
    }));
  };
  const gain = (name: string, key: 'kp' | 'ki' | 'kd') =>
    h('tr', { class: 'gain' }, h('th', { scope: 'row' }, h('i', {}, 'K'), h('sub', {}, name)), ...cols.map((c) => h('td', {}, c.ok ? fmt(c.pid[key]) : '–')));
  return h('table', { class: 'scores' },
    h('caption', {}, 'Scores. The best value in each row is bold.'),
    h('thead', {}, h('tr', {}, h('td', {}), ...cols.map((c) => h('th', { scope: 'col' }, penKey(meta(c.id)), meta(c.id).name)))),
    h('tbody', {},
      row(`${q.criterion} score`, (s) => s.score, (x) => fmt(x), `Measured on the ${GOALS[q.goal]}`),
      row('Overshoot', (s) => s.overshoot, (x) => withUnit(x, '%')),
      row('Settling time', (s) => s.settlingTime, (x) => withUnit(x, 's')),
      row('Load deviation', (s) => s.loadPeak, (x) => fmt(x), 'Largest error after the load arrives'),
      row('Sensitivity peak', (s) => s.ms, (x) => fmt(x), 'Below 2 is robust'),
      row('Peak control', (s) => s.peakU, (x) => fmt(x)),
      gain('p', 'kp'), gain('i', 'ki'), gain('d', 'kd'),
      h('tr', { class: 'gain' }, h('td', {}), ...cols.map((c) => h('td', {},
        !c.ok ? h('span', { class: 'why' }, `Not available: ${c.reason}.`)
        : c.id === 'mine' ? h('span', { class: 'why' }, c.stable ? 'Set in the PID tool' : 'Unstable')
        : h('button', {
          type: 'button', 'aria-label': `Use gains from ${meta(c.id).name} in the PID tool`,
          onclick: () => store.set({
            tab: 'pid', filter: FILTER_N, kp: Number(c.pid.kp.toPrecision(3)), ki: Number(c.pid.ki.toPrecision(3)), kd: Number(c.pid.kd.toPrecision(3)),
          }),
        }, 'Use gains'))))));
}
