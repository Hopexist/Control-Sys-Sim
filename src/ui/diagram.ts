import { type TF } from '../engine/tf';
import { leadLag } from '../engine/leadlag';
import { type State } from '../state';
import { penKey } from './chart';
import { fmt, h, svg } from './dom';
import { tfNode, v } from './math';
import { chosenMethods } from './methods';

const wire = (cls = '') => h('span', { class: `wire ${cls}`, 'aria-hidden': 'true' }, svg('svg', { viewBox: '0 0 8 10' }, svg('path', { d: 'M0 0L8 5L0 10Z' })));
const signal = (name: string) => h('span', { class: 'signal' }, v(name));
const block = (title: string, ...body: (Node | string | null)[]) => h('div', { class: 'block' }, h('span', { class: 'block-name' }, title), h('div', { class: 'block-body' }, ...body.filter((b) => b !== null)));

/** The PID law with its numbers, leaving out terms that are zero. */
function pidLaw(s: State): HTMLElement {
  const el = h('span', { class: 'math' });
  let first = true;
  const add = (value: number, tail: (Node | string)[]) => {
    if (value === 0) return;
    el.append(first ? (value < 0 ? '−' : '') : value < 0 ? ' − ' : ' + ', fmt(Math.abs(value)), ...tail);
    first = false;
  };
  add(s.kp, []);
  add(s.ki, ['/', h('i', {}, 's')]);
  add(s.kd, [h('i', {}, 's')]);
  if (first) el.append('0');
  return el;
}

/** Live block diagram of the loop that the current tool works on. */
export class Diagram {
  readonly el = h('section', { class: 'loop', 'aria-label': 'Block diagram of the loop' });

  /** A step into a model with no feedback around it. */
  openLoop({ model, size }: { model: TF | null; size: number }) {
    this.el.setAttribute('aria-label', 'Block diagram of the step test');
    this.el.classList.remove('with-feedback', 'tight');
    this.el.classList.add('open');
    this.el.replaceChildren(
      signal('u'), wire('stub'), block('Input step', h('span', { class: 'math' }, Number.isFinite(size) && size !== 0 ? fmt(size) : '?')),
      wire(), block('Fitted model', model ? tfNode(model) : h('span', { class: 'math' }, '?')), wire(), signal('y'),
    );
  }

  update(s: State, plant: TF) {
    this.el.setAttribute('aria-label', 'Block diagram of the loop');
    this.el.classList.remove('open');
    const g = () => block('Plant', tfNode(plant));
    const sum = h('span', { class: 'sum' }, h('span', { class: 'plus' }, '+'), h('span', { class: 'minus' }, '−'));
    let forward: Node[];
    let feedback: Node | null = null;
    let lead: Node | null = null;
    if (s.tab === 'ss') {
      lead = block('Reference gain', v('N'));
      const own = s.source === 'plant';
      forward = [block('Plant', own ? tfNode(plant) : h('span', { class: 'math' }, h('i', {}, 'ẋ'), ' = ', h('i', {}, 'Ax'), ' + ', h('i', {}, 'Bu')))];
      feedback = block(s.est ? 'Estimator and gain' : 'State feedback', h('span', { class: 'math' }, h('i', {}, 'K'), h('i', {}, s.est ? 'x̂' : 'x')));
    } else if (s.tab === 'locus') {
      forward = [block('Gain', h('span', { class: 'math' }, h('i', {}, 'K'), ` = ${fmt(s.k)}`))];
      if (s.shape === 'pid') forward.push(wire(), block('PID', h('span', { class: 'math' }, h('i', {}, 'C'), '(', h('i', {}, 's'), ')')));
      if (s.shape === 'lead') forward.push(wire(), block(s.pc > s.zc ? 'Lead' : 'Lag', tfNode(leadLag(s.zc, s.pc))));
      forward.push(wire(), g());
    } else if (s.tab === 'compare') {
      forward = [
        block('Controller', h('ul', { class: 'pens' }, ...chosenMethods(s.second).map((m) => h('li', {}, penKey(m), m.name)))),
        wire(), g(),
      ];
    } else {
      forward = [s.tab === 'freq' && s.view === 'plant' ? block('Gain', h('span', { class: 'math' }, '1')) : block(s.tab === 'pid' && s.ts > 0 ? `PID, every ${fmt(s.ts)} s` : 'PID controller', pidLaw(s))];
      if (s.limit && s.tab === 'pid') {
        forward.push(wire(), block('Limits', h('span', { class: 'math' }, `±${fmt(s.umax)}`)));
      }
      forward.push(wire(), g());
    }
    this.el.classList.toggle('with-feedback', feedback !== null);
    this.el.replaceChildren(
      signal('r'), wire('stub'), ...(lead ? [lead, wire('stub')] : []),
      h('div', { class: 'ring' }, sum, wire(), ...forward, h('span', { class: 'wire tap', 'aria-hidden': 'true' }),
        h('div', { class: 'return' }, feedback, s.tab === 'ss' && !s.est ? h('span', { class: 'state-name' }, v('x')) : null)),
      wire('stub'), signal('y'),
    );
    // Shrink the blocks before resorting to a scroll bar.
    this.el.classList.remove('tight');
    this.el.classList.toggle('tight', this.el.scrollWidth > this.el.clientWidth);
  }
}
