import { type MethodId, type SecondRule } from '../engine/compare';

/** Each method keeps one pen everywhere. The dash separates the reader's own tuning without relying on colour. */
export const METHODS: { id: MethodId; name: string; pen: string; dash?: string }[] = [
  { id: 'zn', name: 'Ziegler–Nichols', pen: '--pen-zn' },
  { id: 'opt', name: 'Optimized', pen: '--pen-opt' },
  // The reader picks one of these three, so they share a pen and never meet in a chart.
  { id: 'tl', name: 'Tyreus–Luyben', pen: '--pen-alt' },
  { id: 'cc', name: 'Cohen–Coon', pen: '--pen-alt' },
  { id: 'simc', name: 'SIMC', pen: '--pen-alt' },
  { id: 'mine', name: 'Your PID', pen: '--pen-mine', dash: '7 4' },
];

/** The four methods in the comparison, with the chosen second rule in its place. */
export const chosenMethods = (second: SecondRule) => METHODS.filter((m) => m.pen !== '--pen-alt' || m.id === second);
