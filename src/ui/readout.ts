import { type StepMetrics } from '../engine/simulate';
import { fmt, h, withUnit } from './dom';

export type Tone = 'good' | 'warn' | 'bad';
const ICON: Record<Tone, string> = { good: '✓', warn: '!', bad: '✕' };

/** One plain sentence on whether the loop works. */
export function verdict(tone: Tone, text: string): HTMLElement {
  return h('p', { class: `verdict ${tone}`, role: 'status' }, h('span', { class: 'mark-icon', 'aria-hidden': 'true' }, ICON[tone]), h('span', {}, text));
}

/** Update a verdict only when it changes, so screen readers are not flooded. */
export function setVerdict(slot: HTMLElement, tone: Tone, text: string) {
  if (slot.dataset.text === text) return;
  slot.dataset.text = text;
  slot.replaceChildren(verdict(tone, text));
}

export function readout(rows: [string, string, string?][]): HTMLElement {
  return h('dl', { class: 'readout' }, ...rows.map(([k, v, title]) => h('div', { title }, h('dt', {}, k, title ? h('span', { class: 'meaning' }, title) : null), h('dd', {}, v))));
}

/** A button under the figures that shows or hides what each of them means, in every tool. */
export function figures(info: HTMLElement): HTMLElement {
  const root = document.documentElement;
  const button = h('button', {
    type: 'button', class: 'quiet', 'aria-pressed': 'false',
    onclick: () => {
      root.classList.toggle('explain');
      document.dispatchEvent(new Event('explain'));
    },
  }, 'Explain these figures');
  const sync = () => button.setAttribute('aria-pressed', String(root.classList.contains('explain')));
  document.addEventListener('explain', sync);
  sync();
  return h('div', { class: 'figures' }, info, button);
}

export const stepRows = (m: StepMetrics): [string, string, string?][] => [
  ['Rise time', withUnit(m.riseTime, 's'), 'From 10 % to 90 % of the setpoint'],
  ['Settling time', withUnit(m.settlingTime, 's'), 'Stays within 2 % of the setpoint from here on'],
  ['Overshoot', withUnit(m.overshoot, '%'), 'Peak beyond the setpoint'],
  ['Final error', fmt(Math.abs(m.steadyStateError) < 5e-4 ? 0 : m.steadyStateError), 'Setpoint minus the output at the end of the step'],
];

/** Smallest phase shift, in either direction, that makes a stable loop unstable. */
export const phaseMarginText = (pm: number) => (Number.isFinite(pm) ? withUnit(Math.abs(pm), '°') : 'No limit');

/** Shared range for a trace that runs away. */
export const DIVERGE_CLIP: [number, number] = [-3, 5];
