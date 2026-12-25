import { type TF, plantProblem, tf } from './engine/tf';
import { parsePoly } from './engine/poly';

/** Derivative filter setting that the tuning rules assume. */
export const FILTER_N = 10;

export interface Preset {
  id: string;
  name: string;
  num: string;
  den: string;
  delay: number;
  pid: [number, number, number];
}

export const PRESETS: Preset[] = [
  { id: 'lags', name: 'Three equal lags', num: '1', den: '(s+1)^3', delay: 0, pid: [2.5, 1, 1.8] },
  { id: 'motor', name: 'DC motor position', num: '10', den: 's(s+1)(s+10)', delay: 0, pid: [3, 0.5, 2] },
  { id: 'heater', name: 'Heater with dead time', num: '2', den: '10s+1', delay: 2, pid: [1.4, 0.14, 1] },
  { id: 'spring', name: 'Mass on a spring', num: '1', den: 's^2+0.4s+1', delay: 0, pid: [3, 1.5, 3] },
  { id: 'boiler', name: 'Boiler level, starts the wrong way', num: '1-s', den: '(s+1)^3', delay: 0, pid: [0.8, 0.35, 0.5] },
  { id: 'reactor', name: 'Runaway reactor, unstable', num: '10', den: '(s-1)(s+5)(s+20)', delay: 0, pid: [35, 15, 10] },
];

/** Flat and made of primitives, so that it maps directly onto a shareable URL. */
export const DEFAULTS = {
  tab: 'pid' as 'pid' | 'ss' | 'locus' | 'freq' | 'compare' | 'fit',
  preset: 'lags',
  num: '1',
  den: '(s+1)^3',
  delay: 0,
  kp: 2.5,
  ki: 1,
  kd: 1.8,
  dom: true,
  load: true,
  limit: false,
  umax: 2,
  aw: true,
  tend: 0,
  /** Sample time of the PID in seconds. Zero runs it continuously. */
  ts: 0,
  k: 2,
  shape: 'gain' as 'gain' | 'pid' | 'lead',
  /** Lead–lag compensator (s + zc)/(s + pc) in the root-locus tool. */
  zc: 1.5,
  pc: 10,
  view: 'loop' as 'loop' | 'plant',
  source: 'plant' as 'plant' | 'pendulum' | 'custom',
  A: '',
  B: '',
  C: '',
  D: '0',
  design: 'place' as 'place' | 'lqr',
  zeta: 0.7,
  wn: 2,
  q: 10,
  r: 1,
  est: false,
  speed: 4,
  structure: 'PID' as 'PI' | 'PID',
  rule: 'ultimate' as 'ultimate' | 'reaction',
  criterion: 'ITAE' as 'ITAE' | 'IAE' | 'ISE',
  goal: 'both' as 'both' | 'setpoint' | 'disturbance',
  maxMs: 1.8,
  maxU: 0,
  /** Plant uncertainty in percent for the robustness test. */
  spread: 20,
  /** Derivative filter N: larger filters less. */
  filter: FILTER_N,
  /** Standard deviation of the measurement noise, in percent of the setpoint. */
  noise: 0,
  seed: 1,
  /** Classical rule shown beside Ziegler–Nichols. */
  second: 'simc' as 'tl' | 'cc' | 'simc',
};
export type State = typeof DEFAULTS;

const CHOICES: Partial<Record<keyof State, readonly string[]>> = {
  tab: ['pid', 'ss', 'locus', 'freq', 'compare', 'fit'],
  view: ['loop', 'plant'],
  second: ['tl', 'cc', 'simc'],
  preset: [...PRESETS.map((p) => p.id), 'custom'],
  shape: ['gain', 'pid', 'lead'],
  source: ['plant', 'pendulum', 'custom'],
  design: ['place', 'lqr'],
  structure: ['PI', 'PID'],
  rule: ['ultimate', 'reaction'],
  criterion: ['ITAE', 'IAE', 'ISE'],
  goal: ['both', 'setpoint', 'disturbance'],
};
/** Values that must be positive for the calculations to make sense. */
const POSITIVE = new Set(['umax', 'zeta', 'wn', 'q', 'r', 'speed', 'maxMs', 'filter', 'zc', 'pc']);
const NON_NEGATIVE = new Set(['delay', 'tend', 'k', 'maxU', 'spread', 'noise', 'seed', 'ts']);
/** Largest accepted values, where the general limit would be too loose. */
export const MAX: Partial<Record<keyof State, number>> = { spread: 90, filter: 1000, noise: 100 };

export function encodeState(s: State): string {
  const p = new URLSearchParams();
  for (const key of Object.keys(DEFAULTS) as (keyof State)[]) {
    if (s[key] !== DEFAULTS[key]) p.set(key, String(s[key]));
  }
  return p.toString();
}

/** Read a URL fragment. Anything unknown or out of range falls back to its default. */
export function decodeState(hash: string): State {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const s: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, def] of Object.entries(DEFAULTS)) {
    const v = p.get(key);
    if (v === null) continue;
    if (typeof def === 'number') {
      const n = Number(v);
      const ok = v.trim() !== '' && Number.isFinite(n) && Math.abs(n) <= (MAX[key as keyof State] ?? 1e6)
        && !(POSITIVE.has(key) && n <= 0) && !(NON_NEGATIVE.has(key) && n < 0);
      if (ok) s[key] = n;
    } else if (typeof def === 'boolean') s[key] = v === 'true';
    else if (!CHOICES[key as keyof State] || CHOICES[key as keyof State]!.includes(v)) s[key] = v.slice(0, 400);
  }
  return s as State;
}

export type PlantRead = { plant: TF; error?: undefined } | { plant?: undefined; error: string; field: 'num' | 'den' | 'delay' };

export function readPlant(s: Pick<State, 'num' | 'den' | 'delay'>): PlantRead {
  const parts: number[][] = [];
  for (const field of ['num', 'den'] as const) {
    try {
      parts.push(parsePoly(s[field]));
    } catch (e) {
      return { error: (e as Error).message, field };
    }
  }
  const plant = tf(parts[0], parts[1], s.delay);
  const error = plantProblem(plant);
  if (error) return { error, field: /numerator cannot/.test(error) ? 'num' : /Dead/.test(error) ? 'delay' : 'den' };
  return { plant };
}

export class Store {
  state: State;
  private listeners: ((s: State, changed: Partial<State>) => void)[] = [];
  constructor(initial: State) {
    this.state = initial;
  }
  set(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f(this.state, patch));
  }
  subscribe(f: (s: State, changed: Partial<State>) => void) {
    this.listeners.push(f);
  }
}
