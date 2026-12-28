import '@fontsource/b612/latin-400.css';
import '@fontsource/b612/latin-700.css';
import '@fontsource/stix-two-text/400.css';
import '@fontsource/stix-two-text/400-italic.css';
import './style.css';
import { type TF } from './engine/tf';
import { FILTER_N, DEFAULTS, PRESETS, type State, Store, decodeState, encodeState, readPlant } from './state';
import { Diagram } from './ui/diagram';
import { h } from './ui/dom';
import { entry, select } from './ui/fields';
import { guide } from './ui/guide';
import { compareView } from './views/compare';
import { fitView } from './views/fit';
import { frequencyView } from './views/frequency';
import { locusView } from './views/locus';
import { pidView } from './views/pid';
import { stateSpaceView } from './views/statespace';
import { type View } from './views/view';

const TABS: { id: State['tab']; name: string; make: (s: Store) => View }[] = [
  { id: 'pid', name: 'PID', make: pidView },
  { id: 'ss', name: 'State space', make: stateSpaceView },
  { id: 'locus', name: 'Root locus', make: locusView },
  { id: 'freq', name: 'Frequency', make: frequencyView },
  { id: 'compare', name: 'Compare tuning', make: compareView },
  { id: 'fit', name: 'Fit data', make: fitView },
];

const store = new Store(decodeState(location.hash));
let plant: TF = readPlant(store.state).plant ?? readPlant(DEFAULTS).plant!;
const views = new Map<string, View>();
const guides = new Map<string, HTMLElement>();
const diagram = new Diagram();

const tabs = TABS.map((t) => h('button', {
  type: 'button', role: 'tab', id: `tab-${t.id}`, 'aria-controls': 'workspace', onclick: () => store.set({ tab: t.id }),
}, ...(t.id === 'compare' ? ['Compare', h('span', { class: 'wide' }, ' tuning')] : [t.name])));
const tablist = h('div', { role: 'tablist', 'aria-label': 'Tools' }, ...tabs);
tablist.addEventListener('keydown', (e) => {
  const i = TABS.findIndex((t) => t.id === store.state.tab);
  const to = { ArrowRight: (i + 1) % TABS.length, ArrowLeft: (i + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  store.set({ tab: TABS[to].id });
  tabs[to].focus();
});

const say = h('span', { class: 'sr-only', role: 'status' });
const copy = h('button', {
  type: 'button', class: 'quiet',
  onclick: async () => {
    writeHash();
    let text = 'Link copied';
    try {
      await navigator.clipboard.writeText(location.href);
    } catch {
      text = 'Copy the address bar';
    }
    copy.textContent = text;
    say.textContent = text;
    setTimeout(() => (copy.textContent = 'Copy link'), 2000);
  },
}, 'Copy link');
const help = h('button', {
  type: 'button', class: 'quiet',
  onclick: () => {
    const g = guides.get(store.state.tab)!;
    g.scrollIntoView();
    g.focus({ preventScroll: true });
  },
}, 'Guide');
const isDark = () => (document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
const theme = h('button', {
  type: 'button', class: 'quiet',
  onclick: () => {
    const next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('theme', next);
    } catch { /* storage may be blocked; the choice then lasts for this visit */ }
    nameTheme();
  },
});
const nameTheme = () => {
  const next = isDark() ? 'Light' : 'Dark';
  theme.setAttribute('aria-label', `${next} theme`);
  theme.replaceChildren(next, h('span', { class: 'wide' }, ' theme'));
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', nameTheme);
nameTheme();

const preset = select(store, 'preset', 'Plant', [...PRESETS.map((p): [string, string] => [p.id, p.name]), ['custom', 'Custom']], (id) => {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return store.set({ preset: 'custom' });
  store.set({ preset: id, num: p.num, den: p.den, delay: p.delay, kp: p.pid[0], ki: p.pid[1], kd: p.pid[2], filter: FILTER_N, tend: 0, ts: 0, maxU: 0 });
});
const num = entry({ label: 'Numerator', name: 'Plant numerator', formula: true, get: (s) => s.num, set: (v) => store.set({ num: v, preset: 'custom' }) });
const den = entry({ label: 'Denominator', name: 'Plant denominator', formula: true, get: (s) => s.den, set: (v) => store.set({ den: v, preset: 'custom' }) });
const delay = entry({
  label: 'Dead time', name: 'Dead time in seconds', unit: 's', mode: 'decimal', get: (s) => (Number.isNaN(s.delay) ? '' : String(s.delay)),
  set: (v) => store.set({ delay: v.trim() === '' ? NaN : Number(v), preset: 'custom' }),
});
const plantBar = h('div', { class: 'plant-bar' }, preset.el, num.el, den.el, delay.el,
  h('p', { class: 'note-text' }, 'Type ', h('span', { class: 'math' }, '(s+1)(s+2)'), ', or its coefficients ', h('span', { class: 'math' }, '1 3 2'), '.'));

const workspace = h('div', { id: 'workspace', role: 'tabpanel', tabindex: -1 });
document.getElementById('app')!.append(
  h('header', {}, h('h1', {}, 'Control Systems Simulator'), tablist, h('div', { class: 'actions' }, help, copy, theme, say)),
  h('main', {}, diagram.el, plantBar, workspace),
);

let hashTimer = 0;
const writeHash = () => {
  clearTimeout(hashTimer);
  const next = encodeState({ ...store.state, delay: Number.isNaN(store.state.delay) ? 0 : store.state.delay });
  history.replaceState(null, '', next ? `#${next}` : location.pathname + location.search);
};

let shown = '';
let frame = 0;
function render() {
  const s = store.state;
  const read = readPlant(s);
  // Keep the last good plant on screen while the reader is mid-edit.
  if (read.plant) plant = read.plant;
  for (const [name, f] of Object.entries({ num, den, delay })) f.fail(read.error && read.field === name ? read.error : null);
  [preset, num, den, delay].forEach((f) => f.sync(s));
  plantBar.hidden = s.tab === 'fit' || (s.tab === 'ss' && s.source !== 'plant');

  TABS.forEach((t, i) => {
    tabs[i].setAttribute('aria-selected', String(t.id === s.tab));
    tabs[i].tabIndex = t.id === s.tab ? 0 : -1;
  });
  let view = views.get(s.tab);
  if (!view) {
    view = TABS.find((t) => t.id === s.tab)!.make(store);
    views.set(s.tab, view);
    guides.set(s.tab, guide(s.tab, store, view));
  }
  if (shown !== s.tab) {
    shown = s.tab;
    workspace.replaceChildren(view.plots, view.controls, guides.get(s.tab)!);
    workspace.setAttribute('aria-labelledby', `tab-${s.tab}`);
  }
  view.update(s, plant);
  if (view.diagram) diagram.openLoop(view.diagram());
  else diagram.update(s, plant);
}

store.subscribe(() => {
  // Several input events can land in one frame; draw once.
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(render);
  clearTimeout(hashTimer);
  hashTimer = window.setTimeout(writeHash, 300);
});
addEventListener('hashchange', () => store.set(decodeState(location.hash)));
render();
