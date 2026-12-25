import { type Poly, trim } from '../engine/poly';
import { type TF } from '../engine/tf';
import { fmt, h } from './dom';

/** Set a polynomial in s with real superscripts. */
export function polyNode(p: Poly): HTMLElement {
  const el = h('span', { class: 'poly' });
  const c = trim(p);
  const n = c.length - 1;
  let first = true;
  c.forEach((v, i) => {
    if (v === 0 && n > 0) return;
    const pow = n - i;
    const mag = fmt(Math.abs(v));
    if (first) {
      if (v < 0) el.append('−');
    } else el.append(v < 0 ? ' − ' : ' + ');
    first = false;
    if (pow === 0 || mag !== '1') el.append(mag);
    if (pow > 0) el.append(h('i', {}, 's'));
    if (pow > 1) el.append(h('sup', {}, String(pow)));
  });
  return el;
}

export const frac = (top: Node | string, bottom: Node | string) =>
  h('span', { class: 'frac' }, h('span', {}, top), h('span', { class: 'sr-only' }, ' over '), h('span', {}, bottom));

export function tfNode(g: TF): HTMLElement {
  const el = h('span', { class: 'math' }, frac(polyNode(g.num), polyNode(g.den)));
  if (g.delay > 0) el.append(' ', h('i', {}, 'e'), h('sup', {}, `−${g.delay === 1 ? '' : fmt(g.delay)}`, h('i', {}, 's')));
  return el;
}

/** Italic variable, such as K with subscript p. */
export const v = (name: string, sub?: string) => h('span', { class: 'math' }, h('i', {}, name), sub ? h('sub', {}, sub) : null);
