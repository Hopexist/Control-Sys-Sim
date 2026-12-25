import { type TF } from '../engine/tf';
import { type State } from '../state';

export interface View {
  controls: HTMLElement;
  plots: HTMLElement;
  update(s: State, plant: TF): void;
  /** Load a worked example's values into a tool that keeps its own input. */
  load?(values: Record<string, string>): void;
  /** An open-loop step into a model, for a tool that has no feedback loop. */
  diagram?(): { model: TF | null; size: number };
}
