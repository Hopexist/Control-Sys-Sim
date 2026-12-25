import { MAX, type State, type Store } from '../state';
import { h } from './dom';

export interface Field {
  el: HTMLElement;
  sync(s: State): void;
}
type KeyOf<T> = { [K in keyof State]: State[K] extends T ? K : never }[keyof State];

let uid = 0;
const nextId = (p: string) => `${p}-${++uid}`;

interface SliderOptions {
  key: KeyOf<number>;
  label: Node | string;
  /** Accessible name when the visible label is a symbol. */
  name: string;
  min: number;
  max: number;
  /** Logarithmic travel. With `zero`, the far left end is exactly 0. */
  log?: boolean;
  zero?: boolean;
  unit?: string;
  hint?: string;
  signed?: boolean;
}

/** Slider with a number box. The box accepts values beyond the slider's ends. */
export function slider(store: Store, o: SliderOptions): Field {
  const STEPS = 400;
  const id = nextId('n');
  const lo = o.log ? Math.log(o.min) : o.min;
  const hi = o.log ? Math.log(o.max) : o.max;
  const toValue = (p: number) => {
    if (o.zero && p === 0) return 0;
    const raw = lo + ((hi - lo) * p) / STEPS;
    return Number((o.log ? Math.exp(raw) : raw).toPrecision(3));
  };
  const toPos = (v: number) => {
    const m = Math.abs(v);
    if (o.log && m === 0) return 0;
    const p = Math.round((((o.log ? Math.log(m) : v) - lo) / (hi - lo)) * STEPS);
    return Math.max(o.zero && m > 0 ? 1 : 0, Math.min(STEPS, p));
  };
  // A plant with reversed action needs negative gains; the slider then sets the size.
  let sign = 1;
  const range = h('input', { type: 'range', min: 0, max: STEPS, step: 1, 'aria-label': `${o.name} slider` });
  const box = h('input', {
    type: 'number', id, step: 'any', inputmode: 'decimal', 'aria-label': o.name, min: o.signed ? undefined : o.zero ? 0 : undefined,
  });
  range.addEventListener('input', () => store.set({ [o.key]: sign * toValue(Number(range.value)) }));
  const accept = () => {
    const v = box.valueAsNumber;
    const ok = Number.isFinite(v) && Math.abs(v) <= (MAX[o.key] ?? 1e6) && (o.signed || (o.zero ? v >= 0 : v > 0));
    box.setAttribute('aria-invalid', String(!ok));
    if (ok) store.set({ [o.key]: v });
  };
  box.addEventListener('input', accept);
  box.addEventListener('blur', () => {
    box.removeAttribute('aria-invalid');
    box.value = String(store.state[o.key]);
  });
  const el = h('div', { class: 'field slider' },
    h('label', { for: id }, o.label, o.hint ? h('span', { class: 'hint' }, o.hint) : null),
    h('span', { class: 'num' }, box, o.unit ? h('span', { class: 'unit' }, o.unit) : null), range);
  return {
    el,
    sync(s) {
      const v = s[o.key];
      if (v !== 0) sign = Math.sign(v);
      range.value = String(toPos(v));
      range.style.setProperty('--fill', `${(Number(range.value) / STEPS) * 100}%`);
      range.setAttribute('aria-valuetext', `${v}${o.unit ? ` ${o.unit}` : ''}`);
      // Leave a focused box alone while its text is unfinished or already says the same.
      const editing = document.activeElement === box && (box.getAttribute('aria-invalid') === 'true' || box.valueAsNumber === v);
      if (!editing) box.value = String(v);
    },
  };
}

export function toggle(store: Store, key: KeyOf<boolean>, label: string, hint?: string): Field {
  const box = h('input', { type: 'checkbox', onchange: () => store.set({ [key]: box.checked }) });
  return {
    el: h('label', { class: 'field toggle' }, box, h('span', {}, label, hint ? h('span', { class: 'hint' }, hint) : null)),
    sync: (s) => void (box.checked = s[key]),
  };
}

/** Radio buttons drawn as one segmented control. */
export function segmented(store: Store, key: KeyOf<string>, label: string, options: [string, string][]): Field {
  const name = nextId('seg');
  const inputs = options.map(([value]) =>
    h('input', { type: 'radio', name, value, onchange: () => store.set({ [key]: value } as Partial<State>) }));
  return {
    el: h('fieldset', { class: 'field segmented' }, h('legend', {}, label),
      h('div', {}, ...options.map(([, text], i) => h('label', {}, inputs[i], h('span', {}, text))))),
    sync: (s) => inputs.forEach((i) => (i.checked = i.value === s[key])),
  };
}

export function select(store: Store, key: KeyOf<string>, label: string, options: [string, string][], onPick?: (v: string) => void): Field {
  const id = nextId('sel');
  const el = h('select', {
    id, onchange: () => (onPick ? onPick(el.value) : store.set({ [key]: el.value } as Partial<State>)),
  }, ...options.map(([value, text]) => h('option', { value }, text)));
  return { el: h('div', { class: 'field' }, h('label', { for: id }, label), el), sync: (s) => void (el.value = s[key]) };
}

/** Text or number box with an error line under it. */
export function entry(o: {
  label: Node | string; name: string; get: (s: State) => string; set: (v: string) => void; area?: boolean; formula?: boolean; unit?: string; mode?: string;
}): Field & { fail(msg: string | null): void } {
  const id = nextId('txt');
  const err = h('span', { class: 'error', id: `${id}-e`, role: 'status' });
  const props = {
    id, 'aria-label': o.name, 'aria-describedby': `${id}-e`, spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', inputmode: o.mode,
    class: o.formula ? 'formula' : undefined,
  };
  const box = o.area ? h('textarea', { ...props, rows: 1 }) : h('input', { ...props, type: 'text' });
  box.addEventListener('input', () => o.set(box.value));
  return {
    el: h('div', { class: 'field' }, h('label', { for: id }, o.label), h('span', { class: 'num' }, box, o.unit ? h('span', { class: 'unit' }, o.unit) : null), err),
    sync(s) {
      const v = o.get(s);
      if (document.activeElement !== box && box.value !== v) box.value = v;
      if (box instanceof HTMLTextAreaElement) box.rows = Math.min(6, box.value.split('\n').length);
    },
    fail(msg) {
      err.textContent = msg ?? '';
      if (msg) box.setAttribute('aria-invalid', 'true');
      else box.removeAttribute('aria-invalid');
    },
  };
}
