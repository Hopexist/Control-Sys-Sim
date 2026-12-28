import { type Bode, bandwidth, bode, bodeRange, delayMargin, gainRange, nyquistCount } from '../engine/frequency';
import { sampleAt } from '../engine/simulate';
import { type TF, closedLoopPoles, freq, isStable, margins, pidTF, series } from '../engine/tf';
import { type State, type Store } from '../state';
import { LineChart, dataTable } from '../ui/chart';
import { fmt, h, withUnit } from '../ui/dom';
import { segmented } from '../ui/fields';
import { gainSliders } from '../ui/gains';
import { NyquistPlot } from '../ui/nyquist';
import { type Tone, figures, phaseMarginText, readout, setVerdict } from '../ui/readout';
import { pidOf } from './pid';
import { type View } from './view';

export function frequencyView(store: Store): View {
  const which = segmented(store, 'view', 'Curve to draw', [['loop', 'PID × plant'], ['plant', 'Plant alone']]);
  const gains = gainSliders(store);
  const gainBox = h('div', {}, ...gains.map((g) => g.el));
  const controls = h('div', { class: 'controls' },
    h('h2', {}, 'Frequency response'), which.el, gainBox,
    h('p', { class: 'note-text' }, 'The curves show the loop before it is closed. The gain margin is read where the phase crosses −180°, and the phase margin where the gain is 1 (0 dB).'),
    h('p', { class: 'note-text' }, 'On the Nyquist plot, the shaded circle around −1 just touches the curve. A larger circle means a more robust loop. The dashed half is the mirror image for negative frequency.'));

  const mag = new LineChart('Gain in decibels', ' dB', 'medium');
  const pha = new LineChart('Phase in degrees', '°', 'medium');
  const nyq = new NyquistPlot('Nyquist curve');
  const status = h('div', { class: 'status' });
  const info = h('div', { class: 'readouts' });
  let b: Bode | null = null;
  let range: [number, number] = [0.1, 10];
  const table = dataTable(() => (b ? [{ name: 'Gain (dB)', t: b.w, y: b.db }, { name: 'Phase (°)', t: b.w, y: b.phase }] : []), () => range[1], () => range[0]);
  const plots = h('div', { class: 'plots' }, h('div', { class: 'lead' }, mag.el, status), pha.el,
    h('div', { class: 'pair' }, nyq.el, figures(info)), table);

  return {
    controls,
    plots,
    update(s: State, g: TF) {
      [which, ...gains].forEach((f) => f.sync(s));
      gainBox.hidden = s.view === 'plant';
      const c = pidTF(pidOf(s));
      const off = s.view === 'loop' && c.num.every((v) => v === 0);
      const loop = s.view === 'plant' || off ? g : series(c, g);
      const m = margins(loop);
      const [down, up] = gainRange(loop);
      const count = nyquistCount(loop);
      const stable = count ? count.closed === 0 : isStable(closedLoopPoles(loop));
      range = bodeRange(loop, m);
      b = bode(loop, ...range);

      const name = s.view === 'plant' ? 'The plant under plain feedback' : 'The loop';
      let tone: Tone = 'good';
      let text: string;
      if (off) {
        tone = 'warn';
        text = 'The controller is off, so this shows the plant alone. Raise a gain to include it.';
      } else if (!stable) {
        tone = 'bad';
        text = count
          ? `${name} is unstable when closed: ${count.closed} ${count.closed === 1 ? 'pole' : 'poles'} in the right half-plane, by the Nyquist count.`
          : `${name} is unstable when closed, or on the edge of it.`;
      } else {
        const gm = up === Infinity ? (down === 0 ? 'no gain limit' : `gain must stay above ${fmt(down)} of its value`)
          : down === 0 ? `gain can rise ${fmt(up)}-fold` : `gain can change by a factor of ${fmt(down)} to ${fmt(up)}`;
        const pm = m.phaseMargin === Infinity ? 'gain never reaches 1' : `${fmt(Math.abs(m.phaseMargin))}° of phase to spare`;
        tone = m.ms > 2.5 ? 'warn' : 'good';
        text = `${name} is ${m.ms > 2.5 ? 'stable but fragile' : 'stable'} when closed: ${gm}, ${pm}.`;
      }
      setVerdict(status, tone, text);

      const gm = Number.isFinite(m.wPhase) ? { t: m.wPhase, y0: -20 * Math.log10(m.gainMargin), y1: 0, label: `Gain margin × ${fmt(m.gainMargin)}` } : null;
      const at = Number.isFinite(m.wGain) ? sampleAt(b.w, b.phase, m.wGain) : NaN;
      const pm = Number.isFinite(m.wGain) ? { t: m.wGain, y0: at, y1: at - m.phaseMargin, label: `Phase margin ${fmt(stable ? Math.abs(m.phaseMargin) : m.phaseMargin)}°`, left: true } : null;
      const axis = { tMax: range[1], logFrom: range[0] };
      mag.update({
        ...axis, series: [{ id: 'm', label: 'Gain', pen: '--pen-mine', t: b.w, y: b.db }], yStep: 20,
        refs: [{ y: 0, label: '' }], spans: gm ? [gm] : [], clip: [-100, 100],
        summary: `Gain in decibels against frequency. ${gm?.label ?? 'No gain margin limit'}.`,
      });
      const floor = Math.max(-720, Math.min(-200, (pm ? pm.y1 : -180) - 100));
      pha.update({
        ...axis, series: [{ id: 'p', label: 'Phase', pen: '--pen-mine', t: b.w, y: b.phase }], yStep: 45,
        refs: [{ y: pm ? pm.y1 : -180, label: `${fmt(pm ? pm.y1 : -180)}°` }], spans: pm ? [pm] : [], clip: [floor, 200],
        summary: `Phase in degrees against frequency. ${pm?.label ?? 'The gain never reaches 1'}.`,
      });
      nyq.update({
        curve: b, ms: m.ms,
        gainPoint: Number.isFinite(m.wGain) ? freq(loop, m.wGain) : undefined,
        phasePoint: Number.isFinite(m.wPhase) ? freq(loop, m.wPhase) : undefined,
        summary: `Nyquist curve. ${text} The closest approach to −1 is ${fmt(1 / m.ms)}.`,
      });
      const show = (v: string) => (stable ? v : '–');
      const dm = delayMargin(loop);
      info.replaceChildren(
        h('section', {}, h('h3', {}, 'Margins'), readout([
          ['Gain can rise by', show(up === Infinity ? 'No limit' : `× ${fmt(up)}, ${fmt(20 * Math.log10(up))} dB`), 'How far the loop gain can rise before the loop turns unstable'],
          ...(down > 0 ? [['Gain can fall to', show(`× ${fmt(down)}, ${fmt(20 * Math.log10(down))} dB`), 'How far the loop gain can fall before the loop turns unstable'] as [string, string, string]] : []),
          ['Phase margin', show(phaseMarginText(m.phaseMargin)), 'Smallest phase shift that makes the loop unstable'],
          ['Delay margin', show(dm === Infinity ? 'No limit' : withUnit(dm, 's')), 'Extra dead time the loop can take'],
          ['Sensitivity peak', show(fmt(m.ms)), 'Below 2 is robust'],
          ['Gain is 1 at', withUnit(m.wGain, 'rad/s'), 'The phase margin is read at this frequency'],
          ['Closed-loop bandwidth', show(withUnit(bandwidth(loop), 'rad/s')), 'Highest frequency the closed loop follows to within 3 dB'],
        ])),
        h('section', {}, h('h3', {}, 'Nyquist count'), count ? readout([
          ['Unstable open-loop poles', String(count.open), 'Counted from the denominator, before the loop is closed'],
          ['Counterclockwise turns around −1', fmt(count.turns), 'Net turns of the Nyquist curve and its mirror image'],
          ['Unstable closed-loop poles', String(count.closed), 'Open-loop poles minus turns. The loop is stable at 0'],
        ]) : h('p', { class: 'note-text' }, 'Not available: the open loop has undamped poles, or the curve passes through −1.')),
      );
      table.dispatchEvent(new Event('refresh'));
    },
  };
}
