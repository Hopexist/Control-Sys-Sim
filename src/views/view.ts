import { type TF } from '../engine/tf';
import { type State } from '../state';

export interface View {
  controls: HTMLElement;
  plots: HTMLElement;
  update(s: State, plant: TF): void;
}
