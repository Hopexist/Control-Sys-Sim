import { type StepData, type StepFit, fitStep, parseStepData } from '../engine/fit';
import { gaussian } from '../engine/noise';
import { type TF, tf } from '../engine/tf';
import { simc } from '../engine/tuning';
import { FILTER_N, type Store } from '../state';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h } from '../ui/dom';
import { type Field, entry } from '../ui/fields';
import { figures, readout, setVerdict } from '../ui/readout';
import { type View } from './view';

/** A heater whose power goes from 0 to 10 % at 5 s, recorded with sensor noise. */
function exampleData(): string {
  const noise = gaussian(61, 0.15, 4);
  // Lags of 10 s and 1 s after 1.5 s of dead time, so one lag fits well but not perfectly.
  const y = (t: number) => (t > 0 ? 20 * (1 - (10 * Math.exp(-t / 10) - Math.exp(-t)) / 9) : 0);
  return ['time (s),temperature', ...Array.from(noise, (e, t) => `${t},${(20 + y(t - 6.5) + e).toFixed(2)}`)].join('\n');
}

const round = (x: number, digits = 3) => Number(x.toPrecision(digits));

/** Gains to start from: SIMC, or a plain first-order design when there is no dead time to work with. */
function startGains(g: TF): { kp: number; ki: number; kd: number } {
  const rule = simc(g, 'PI');
  const tau = g.den[0];
  const { kp, ki } = rule.ok ? rule.pid : { kp: 5 / g.num[0], ki: 5 / g.num[0] / tau };
  return { kp: round(kp), ki: round(ki), kd: 0 };
}

export function fitView(store: Store): View {
  // The recording stays out of the shared state, because it is too long for a link.
  let text = exampleData();
  let at = '5';
  let size = '10';
  const example = () => {
    [text, at, size] = [exampleData(), '5', '10'];
  };
  const local = (put: (v: string) => void) => (v: string) => {
    put(v);
    store.set({});
  };
  const data = entry({ label: 'Time and output, one row each', name: 'Recorded data as CSV', area: true, get: () => text, set: local((v) => (text = v)) });
  const when = entry({ label: 'Time of the step', name: 'Time of the step in seconds', unit: 's', mode: 'decimal', get: () => at, set: local((v) => (at = v)) });
  const by = entry({ label: 'Change of the input', name: 'Change of the input at the step', mode: 'text', get: () => size, set: local((v) => (size = v)) });
  const fields: (Field & { fail(m: string | null): void })[] = [data, when, by];
  const swap = h('button', {
    type: 'button', onclick: () => {
      if (text.trim()) text = '';
      else example();
      // A focused box is left alone, so empty it first.
      data.sync(store.state);
      if (!text) data.el.querySelector('textarea')!.focus();
      store.set({});
    },
  });
  const use = h('button', {
    type: 'button', class: 'main-action', onclick: () => {
      if (!fit) return;
      const m = rounded(fit);
      store.set({
        tab: 'pid', preset: 'custom', num: String(m.num[0]), den: `${m.den[0]}s+1`, delay: m.delay,
        ...startGains(m), filter: FILTER_N, tend: 0, ts: 0, maxU: 0,
      });
      document.getElementById('tab-pid')?.focus();
    },
  }, 'Use this model as the plant');
  const source = h('p', { class: 'note-text' });
  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'Recorded step'),
    h('p', { class: 'note-text' }, 'Change the input of your process once, with the controller off, and record the output until it settles. Paste the recording here.'),
    h('div', { class: 'recording' }, data.el), swap, source, when.el, by.el, use,
    h('p', { class: 'note-text' }, 'This also sets cautious PI gains by the SIMC rule. The recording stays in this browser and is not part of a copied link.'));

  const chart = new LineChart('Recording and model', '', 'tall');
  const miss = new LineChart('Recording minus model', '', 'short');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let step: StepData | null = null;
  let fit: StepFit | null = null;
  let last = '';
  const table = dataTable(() => (fit && step ? [{ name: 'Recording', t: step.t, y: step.y }, { name: 'Model', t: step.t, y: fit.yModel }] : []),
    () => step!.t[step!.t.length - 1], undefined, () => step!.t[0]);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, chart.el, status), miss.el, figures(info), table);
  const number = (s: string) => (s.trim() === '' ? NaN : Number(s.trim().replace('−', '-').replace(/^([^.,]*),([^.,]*)$/, '$1.$2')));

  return {
    controls,
    plots,
    load(values) {
      example();
      at = values.at ?? at;
    },
    diagram: () => ({ model: fit && rounded(fit), size: number(size) }),
    update(s) {
      fields.forEach((f) => f.sync(s));
      const key = JSON.stringify([text, at, size]);
      if (key === last) return;
      last = key;
      swap.textContent = text.trim() ? 'Clear the data' : 'Load the example';
      const errors: (string | null)[] = [null, null, null];
      let next: StepData | null = null;
      let result: StepFit | null = null;
      try {
        next = parseStepData(text);
        result = fitStep(next.t, next.y, number(at), number(size));
      } catch (e) {
        const m = (e as Error).message;
        errors[/time of the step/.test(m) ? 1 : /input changed/.test(m) ? 2 : 0] = m;
      }
      fields.forEach((f, i) => f.fail(errors[i]));
      const sure = result !== null && result.r2 >= 0.5;
      use.disabled = !sure;
      plots.classList.toggle('stale', !result);
      source.textContent = next
        ? `${next.t.length} rows${next.column ? `, output from “${next.column.slice(0, 40)}”` : ''}${next.skipped ? `, ${next.skipped} without a value left out` : ''}.` : '';
      if (!next || !result) {
        fit = null;
        setVerdict(status, 'warn', `No model yet. ${errors.find(Boolean)}`);
        return;
      }
      [step, fit] = [next, result];
      const f = result;
      const tEnd = next.t[next.t.length - 1];
      const share = `${fmt(f.r2 > 0.9995 ? 100 : 100 * f.r2)} %`;
      const values = `gain ${fmt(f.gain.value)}, time constant ${fmt(f.tau.value)} s, dead time ${fmt(f.delay.value)} s`;
      if (!sure) setVerdict(status, 'bad', 'This does not look like a step response. Check the time of the step and the order of the columns.');
      else if (f.settled < 0.8) setVerdict(status, 'warn', `The recording stops before the output settles, so the model is partly a guess: ${values}.`);
      else if (f.coarse) setVerdict(status, 'warn', `The output jumps between two rows, so the time constant and dead time are only rough. Record more often. The gain is ${fmt(f.gain.value)}.`);
      else if (f.r2 < 0.95) setVerdict(status, 'warn', `A rough fit. The model explains ${share} of the movement: ${values}.`);
      else setVerdict(status, 'good', `The model explains ${share} of the movement: ${values}.`);

      // A smooth curve for the model, with a point on each side of the corner.
      const from = next.t[0];
      const corner = number(at) + f.delay.value;
      const t = Array.from({ length: 401 }, (_, i) => from + ((tEnd - from) * i) / 400).concat(corner).filter((v) => v >= from && v <= tEnd).sort((a, b) => a - b);
      const curve = t.map((v) => f.base.value + (v > corner ? -Math.expm1(-(v - corner) / f.tau.value) * f.gain.value * number(size) : 0));
      const axis = { tFrom: from, tMax: tEnd, events: number(at) >= from ? [{ t: number(at), label: 'Step' }] : [] };
      chart.update({
        ...axis, free: true,
        series: [
          { id: 'd', label: 'Recording', pen: '--muted', t: next.t, y: next.y, dots: true },
          { id: 'm', label: 'Model', pen: '--pen-mine', t, y: curve },
        ],
        summary: `Recorded output and fitted model from ${fmt(from)} to ${fmt(tEnd)} seconds. ${status.dataset.text}`,
      });
      miss.update({
        ...axis, series: [{ id: 'e', label: 'Difference', pen: '--muted', t: next.t, y: next.y.map((v, i) => v - f.yModel[i]), dots: true }],
        summary: `Recording minus model. Typical size ${fmt(f.rms)}.`,
      });
      const pm = (e: { value: number; se: number }, unit = '') => `${fmt(e.value)}${Number.isFinite(e.se) ? ` ± ${fmt(2 * e.se, 2)}` : ''}${unit}`;
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Model'), readout([
          ['Gain', pm(f.gain), 'Change of the output for each unit of input'],
          ['Time constant', pm(f.tau, ' s'), 'Time to cover 63 % of the change, after the dead time'],
          ['Dead time', pm(f.delay, ' s'), 'Wait before the output starts to move'],
          ['Output before the step', pm(f.base)],
        ]), h('p', { class: 'note-text' }, 'The ± range holds the true value about 95 % of the time, if the differences are random.')),
        h('section', {}, h('h3', {}, 'Fit'), readout([
          ['Movement explained', share, 'Share of the variance (R²)'],
          ['Typical miss', fmt(f.rms), 'Root mean square of the differences'],
          ['Change seen in the recording', `${fmt(100 * f.settled)} %`, 'How much of the final change the output had time to show'],
          ['Rows', String(next.t.length)],
        ]), h('p', { class: 'note-text' }, 'A pattern in the differences, such as a wave, means that the process has more than one lag.')),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}

/** The model as shown, with three digits. */
const rounded = (f: StepFit): TF => tf([round(f.gain.value)], [round(f.tau.value), 1], round(f.delay.value));
