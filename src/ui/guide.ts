import { DEFAULTS, type State, type Store } from '../state';
import { type View } from '../views/view';
import { h } from './dom';

export interface Step {
  text: string;
  /** Design for this step, on top of the defaults and the example's own settings. */
  set?: Partial<State>;
  /** Values for a tool that keeps its input outside the shared state. */
  local?: Record<string, string>;
  /** Figures quoted in the text. A browser test checks that the tool shows them. */
  see: string[];
}
interface Guide {
  about: string[];
  example: string;
  base?: Partial<State>;
  steps: Step[];
}

const HEATER: Partial<State> = { preset: 'heater', num: '2', den: '10s+1', delay: 2, load: false, kd: 0 };

export const GUIDES: Record<State['tab'], Guide> = {
  pid: {
    about: [
      'A PID controller sets its output from the error, which is the setpoint minus the measured output. The proportional part reacts to the error now, the integral part to its sum so far, and the derivative part to how fast it changes.',
      'More proportional gain is faster but less stable. The integral removes the last error. The derivative damps the swing, and it also amplifies measurement noise.',
      'The sensitivity peak sums up robustness. Below 2 the loop can take a fair change in the plant. Above 2.5 it is fragile.',
    ],
    example: 'Hold a heater at its setpoint',
    base: HEATER,
    steps: [
      { text: 'Proportional gain alone, at 2. The output stops short of the setpoint, with a final error of 0.2. That follows from 1/(1 + 2 × 2), because the plant has a gain of 2.', set: { kp: 2, ki: 0 }, see: ['0.2'] },
      { text: 'Add integral gain of 0.2. The error goes away, but the loop overshoots by 30 % and the phase margin falls to 44.2°.', set: { kp: 2, ki: 0.2 }, see: ['30 %', '44.2°'] },
      { text: 'Lower both to 1.25 and 0.125, as the SIMC rule does. The overshoot drops to 4.1 %, and the loop settles in 12.1 s, sooner than before.', set: { kp: 1.25, ki: 0.125 }, see: ['4.1 %', '12.1 s'] },
    ],
  },
  ss: {
    about: [
      'State feedback measures every state of the plant, not only the output, and feeds back a weighted sum of them. With a controllable plant, the weights can put the closed-loop poles anywhere.',
      'Pole placement asks where the poles should go. LQR asks how much an error costs against how much control effort costs, and finds the poles from that.',
      'If you cannot measure every state, an estimator rebuilds them from the output. It should be a few times faster than the loop.',
    ],
    example: 'What does speed cost?',
    steps: [
      { text: 'Place the poles for a damping ratio of 0.7 and a natural frequency of 2 rad/s. The output settles in 3.12 s and the control signal peaks at 32.', set: { wn: 2 }, see: ['3.12 s', '32'] },
      { text: 'Double the frequency to 4 rad/s. The loop settles in half the time, 1.56 s. The control signal now peaks at 256, eight times higher, because the plant has three lags and 2³ is 8.', set: { wn: 4 }, see: ['1.56 s', '256'] },
      { text: 'Balance an inverted pendulum with LQR. The cart settles in 3.07 s with a peak control signal of 3.16. It starts by moving the wrong way, to tip the pendulum towards the target.', set: { source: 'pendulum', design: 'lqr' }, see: ['3.07 s', '3.16'] },
    ],
  },
  locus: {
    about: [
      'The root locus shows where the closed-loop poles go as the loop gain rises from zero. Each branch starts at an open-loop pole (×) and ends at a zero (○) or at infinity.',
      'Poles further left settle faster. Poles far from the real axis swing. In the shaded right half the loop is unstable.',
      'A lead compensator puts a zero closer to the origin than its pole. It bends the branches to the left, which allows more gain.',
    ],
    example: 'Bend the branches',
    steps: [
      { text: 'At a gain of 2, three equal lags are stable, with a damping ratio of 0.32. The branches cross into the right half at K = 8.', set: { k: 2 }, see: ['0.32', 'K = 8'] },
      { text: 'Set the gain to 8. Two poles sit on the imaginary axis at ±1.73j, and the output swings for ever.', set: { k: 8 }, see: ['1.73j'] },
      { text: 'Add a lead with its zero at 1.5 and its pole at 10. The gain of 40 has the same effect at low frequency as 6 without the lead, and there is room to spare: the crossing moves to K = 175. Try dragging the zero.', set: { shape: 'lead', k: 40 }, see: ['K = 175'] },
    ],
  },
  freq: {
    about: [
      'These curves show how the open loop, controller times plant, passes a sine wave at each frequency: how much it grows and how late it arrives.',
      'A wave that comes back 180° late with a gain of 1 keeps itself going. The margins say how far the loop is from that point, which is −1 on the Nyquist plot.',
      'Dead time adds lag that grows with frequency and leaves the gain alone. That is why it limits speed.',
    ],
    example: 'Buy phase with derivative',
    base: { ki: 0 },
    steps: [
      { text: 'Proportional gain of 4 on three equal lags. The gain can rise 2-fold before the loop oscillates, and the phase margin is only 27.1°.', set: { kp: 4, kd: 0 }, see: ['2-fold', '27.1'] },
      { text: 'Double the gain to 8 and both margins are used up. The gain is 1 at 1.73 rad/s, exactly where the phase is −180°.', set: { kp: 8, kd: 0 }, see: ['1.73 rad/s'] },
      { text: 'Go back to 4 and add derivative gain of 2. It lifts the phase near the crossover, so the phase margin grows to 50.6°, and the gain can now rise 11.6-fold.', set: { kp: 4, kd: 2 }, see: ['50.6', '11.6-fold'] },
    ],
  },
  compare: {
    about: [
      'Ziegler and Nichols published their rules in 1942. They need one simple experiment and aim for a swing that dies to a quarter with each cycle, which is lively by today’s standards.',
      'The optimizer tries many gains on the model instead and keeps the ones with the lowest score, within the limits that you set. It is judged on the score it minimizes, so read the other rows too.',
      'No model is exact. The robustness test runs the same gains on plants that differ from the model.',
    ],
    example: 'A lower score is not everything',
    steps: [
      { text: 'Three equal lags. Optimization cuts the ITAE score by 37 % and lowers the sensitivity peak from 2.24 to 1.8. It still overshoots, because the score counts time and not swings.', see: ['37 %', '2.24', '1.8'] },
      { text: 'Ask for more robustness with a sensitivity limit of 1.4. Now Ziegler–Nichols scores 12 % lower, but only by breaking the limit.', set: { maxMs: 1.4 }, see: ['12 %', '1.4'] },
    ],
  },
  fit: {
    about: [
      'Many processes behave like one lag with dead time: nothing happens for a while, then the output rises quickly at first and slowly at the end. Three numbers describe that.',
      'The tool finds the gain, time constant and dead time that bring the model closest to your recording. The chart of differences shows what the model misses.',
      'For a good recording, start from rest, make the step large compared with the noise, change nothing else, and wait until the output settles.',
    ],
    example: 'A recorded heater',
    steps: [
      { text: 'The power goes up by 10 at 5 s. The fit finds a time constant of 10.1 s and a dead time of 2.45 s.', local: {}, see: ['10.1', '2.45'] },
      { text: 'Say that the step came at 0 s instead. The curve fits just as well, but the dead time becomes 7.45 s. A wrong step time spoils the model without any sign in the fit.', local: { at: '0' }, see: ['7.45'] },
    ],
  },
};

/** Short text on the current tool, with a worked example that the reader can step through. */
export function guide(tab: State['tab'], store: Store, view: View): HTMLElement {
  const g = GUIDES[tab];
  const id = `guide-${tab}`;
  return h('section', { class: 'guide', 'aria-labelledby': id, tabindex: -1 },
    h('div', {}, h('h2', { id }, 'How to read this'), ...g.about.map((t) => h('p', {}, t))),
    h('div', {}, h('h2', {}, `Worked example: ${g.example.charAt(0).toLowerCase()}${g.example.slice(1)}`),
      h('ol', {}, ...g.steps.map((s, i) => h('li', {}, h('p', {}, s.text), h('button', {
        type: 'button', 'aria-label': `Show step ${i + 1}`,
        onclick: () => {
          if (s.local) {
            view.load?.(s.local);
            store.set({});
          } else store.set({ ...DEFAULTS, ...g.base, ...s.set, tab });
          const lead = view.plots.querySelector('.lead')!;
          if (lead.getBoundingClientRect().top < 0) lead.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        },
      }, 'Show')))),
      h('p', { class: 'note-text' }, tab === 'fit'
        ? 'Showing a step replaces your recording. Keep a copy of it, because a link does not hold it.'
        : 'Showing a step replaces the current design. Copy the link first if you want to keep yours.')));
}
