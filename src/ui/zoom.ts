import { h } from './dom';

/** Zoom buttons for a plane plot. `apply` receives the factor to multiply by. */
export const zoomButtons = (apply: (factor: number) => void) =>
  h('div', { class: 'zoom' },
    h('button', { type: 'button', 'aria-label': 'Zoom out', onclick: () => apply(0.5) }, '−'),
    h('button', { type: 'button', 'aria-label': 'Zoom in', onclick: () => apply(2) }, '+'));
