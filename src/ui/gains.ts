import { type Store } from '../state';
import { type Field, slider } from './fields';
import { v } from './math';

/** The three PID gain sliders. Every tool that shows them edits the same gains. */
export function gainSliders(store: Store): Field[] {
  const gain = (key: 'kp' | 'ki' | 'kd', sub: string, name: string, hint: string) =>
    slider(store, { key, label: v('K', sub), name, hint, min: 0.01, max: 100, log: true, zero: true, signed: true });
  return [
    gain('kp', 'p', 'Proportional gain', 'Proportional'),
    gain('ki', 'i', 'Integral gain', 'Integral'),
    gain('kd', 'd', 'Derivative gain', 'Derivative'),
  ];
}
