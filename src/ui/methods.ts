import { type MethodId } from '../engine/compare';

/** Each method keeps one pen everywhere. The dash separates the reader's own tuning without relying on colour. */
export const METHODS: { id: MethodId; name: string; short: string; pen: string; dash?: string }[] = [
  { id: 'zn', name: 'Ziegler–Nichols', short: 'Ziegler–Nichols', pen: '--pen-zn' },
  { id: 'opt', name: 'Optimized', short: 'Optimized', pen: '--pen-opt' },
  { id: 'tl', name: 'Tyreus–Luyben', short: 'Tyreus–Luyben', pen: '--pen-tl' },
  { id: 'mine', name: 'Your PID', short: 'Your PID', pen: '--pen-mine', dash: '7 4' },
];
