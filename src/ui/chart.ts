import { fmt, h, svg } from './dom';

export interface Series {
  id: string;
  label: string;
  /** Name of a CSS custom property, such as --pen-mine. */
  pen: string;
  t: ArrayLike<number>;
  y: ArrayLike<number>;
  dash?: string;
}

export interface ChartData {
  series: Series[];
  tMax: number;
  refs?: { y: number; label: string }[];
  events?: { t: number; label: string }[];
  /** Limit the vertical range, so that a diverging trace does not flatten the rest. */
  clip?: [number, number];
  summary: string;
}

export function ticks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / count;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const sizes = [10, 5, 2, 1, 0.5, 0.2].map((m) => m * p);
  const holds = (s: number) => Math.floor(hi / s + 1e-9) - Math.ceil(lo / s - 1e-9) + 1;
  // The largest step that still gives nearly the number of ticks asked for.
  const step = sizes.find((s) => holds(s) >= Math.max(3, count - 1)) ?? sizes[sizes.length - 1];
  const out: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(Number((i * step).toPrecision(12)));
  return out;
}

export function sampleAt(t: ArrayLike<number>, y: ArrayLike<number>, x: number): number {
  const n = t.length;
  if (n === 0 || x > t[n - 1] * (1 + 1e-9)) return NaN;
  let a = 0;
  let b = n - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (t[m] <= x) a = m;
    else b = m;
  }
  const w = t[b] === t[a] ? 0 : (x - t[a]) / (t[b] - t[a]);
  return y[a] + Math.max(0, Math.min(1, w)) * (y[b] - y[a]);
}

let clipId = 0;

/** Time plot on ruled chart paper, with a crosshair for pointer and keyboard. */
export class LineChart {
  readonly el: HTMLElement;
  private readonly box: HTMLElement;
  private readonly tip: HTMLElement;
  private readonly legend: HTMLElement;
  private readonly root: SVGSVGElement;
  private readonly clip = `clip-${++clipId}`;
  private data: ChartData | null = null;
  private cursor: number | null = null;
  private frame = 0;
  private map = { x: (_: number) => 0, y: (_: number) => 0, inv: (_: number) => 0 };
  private overlay = svg('g');

  constructor(title: string, private readonly unit: string, private readonly className = '') {
    this.root = svg('svg', { role: 'img', tabindex: 0, 'aria-roledescription': 'plot' });
    this.tip = h('div', { class: 'tip', hidden: true });
    this.legend = h('ul', { class: 'legend' });
    this.box = h('div', { class: `paper ${this.className}` }, this.root, this.tip);
    this.el = h('figure', { class: 'chart' }, h('figcaption', {}, h('h3', {}, title), this.legend), this.box);
    new ResizeObserver(() => this.schedule()).observe(this.box);
    this.root.addEventListener('pointermove', (e) => this.point(e));
    this.root.addEventListener('pointerdown', (e) => this.point(e));
    this.root.addEventListener('pointerleave', () => this.moveTo(null));
    this.root.addEventListener('blur', () => this.moveTo(null));
    this.root.addEventListener('keydown', (e) => {
      if (!this.data) return;
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (dir) {
        e.preventDefault();
        const step = (this.data.tMax / 100) * (e.shiftKey ? 10 : 1);
        this.moveTo(Math.max(0, Math.min(this.data.tMax, (this.cursor ?? 0) + dir * step)));
      } else if (e.key === 'Escape') this.moveTo(null);
    });
  }

  update(d: ChartData) {
    this.data = d;
    this.schedule();
  }

  private schedule() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private point(e: PointerEvent) {
    if (!this.data) return;
    const r = this.root.getBoundingClientRect();
    this.moveTo(Math.max(0, Math.min(this.data.tMax, this.map.inv(e.clientX - r.left))));
  }

  private draw() {
    const d = this.data;
    const W = this.box.clientWidth;
    const H = this.box.clientHeight;
    if (!d || W < 40 || H < 40) return;
    let lo = Infinity;
    let hi = -Infinity;
    const see = (v: number) => {
      if (!Number.isFinite(v)) return;
      const c = d.clip ? Math.max(d.clip[0], Math.min(d.clip[1], v)) : v;
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    };
    see(0);
    d.refs?.forEach((r) => see(r.y));
    d.series.forEach((s) => {
      for (let i = 0; i < s.y.length; i++) see(s.y[i]);
    });
    if (hi - lo < 1e-9) hi = lo + 1;
    const pad = (hi - lo) * 0.07;
    if (lo < 0) lo -= pad;
    hi += pad;

    const yt = ticks(lo, hi, Math.max(3, Math.round(H / 60)));
    const L = Math.max(38, 16 + 7.5 * Math.max(...yt.map((v) => fmt(v).length)));
    const R = 14;
    const T = 12;
    const B = 38;
    const x = (t: number) => L + (t / d.tMax) * (W - L - R);
    const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
    this.map = { x, y, inv: (px) => ((px - L) / (W - L - R)) * d.tMax };
    const xt = ticks(0, d.tMax, Math.max(3, Math.round((W - L) / 90)));

    // Ruled paper: five fine divisions to each labelled one.
    const fine = (ts: number[], a: number, b: number) => {
      const s = (ts[1] - ts[0]) / 5;
      const out: number[] = [];
      for (let i = Math.ceil(a / s); i * s <= b; i++) out.push(i * s);
      return out;
    };
    const vline = (px: number) => `M${px.toFixed(1)} ${T}V${H - B}`;
    const hline = (py: number) => `M${L} ${py.toFixed(1)}H${W - R}`;
    const g = [
      svg('path', { class: 'rule-fine', d: fine(xt, 0, d.tMax).map((t) => vline(x(t))).join('') + fine(yt, lo, hi).map((v) => hline(y(v))).join('') }),
      svg('path', { class: 'rule', d: xt.map((t) => vline(x(t))).join('') + yt.map((v) => hline(y(v))).join('') }),
      svg('path', { class: 'axis', d: hline(y(Math.max(lo, 0))) }),
      ...yt.map((v) => svg('text', { class: 'tick', x: L - 7, y: y(v) + 4, 'text-anchor': 'end' }, fmt(v))),
      ...xt.map((t) => svg('text', { class: 'tick', x: x(t), y: H - B + 17, 'text-anchor': 'middle' }, fmt(t))),
      svg('text', { class: 'tick', x: W - R, y: H - 5, 'text-anchor': 'end' }, 'Seconds'),
    ];
    const labels: Node[] = [];
    const marks = svg('g', { 'clip-path': `url(#${this.clip})` });
    for (const e of d.events ?? []) {
      g.push(svg('path', { class: 'ref', d: vline(x(e.t)) }));
      labels.push(svg('text', { class: 'note', x: x(e.t) + 6, y: H - B - 7 }, e.label));
    }
    for (const r of d.refs ?? []) {
      g.push(svg('path', { class: 'ref', d: hline(y(r.y)) }));
      labels.push(svg('text', { class: 'note', x: W - R - 4, y: y(r.y) + (r.y < 0 ? -6 : 15), 'text-anchor': 'end' }, r.label));
    }
    for (const s of d.series) {
      marks.append(svg('path', { class: 'trace', d: trace(s, x, y, W, H), style: `stroke:var(${s.pen})`, 'stroke-dasharray': s.dash }));
    }
    this.overlay = svg('g');
    this.root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.root.setAttribute('aria-label', d.summary);
    this.root.replaceChildren(
      svg('defs', {}, svg('clipPath', { id: this.clip }, svg('rect', { x: L, y: T - 2, width: W - L - R + 2, height: H - T - B + 4 }))),
      ...g, marks, ...labels, this.overlay,
    );
    this.legend.replaceChildren(...(d.series.length < 2 ? [] : d.series.map((s) => h('li', {}, key(s), s.label))));
    this.moveTo(this.cursor);
  }

  private moveTo(t: number | null) {
    this.cursor = t;
    const d = this.data;
    this.overlay.replaceChildren();
    if (t === null || !d) {
      this.tip.hidden = true;
      return;
    }
    const px = this.map.x(t);
    const H = this.box.clientHeight;
    this.overlay.append(svg('path', { class: 'cross', d: `M${px} 12V${H - 38}` }));
    const rows = d.series.map((s) => {
      const v = sampleAt(s.t, s.y, t);
      const py = this.map.y(v);
      if (Number.isFinite(v) && py > 8 && py < H - 34) {
        this.overlay.append(svg('circle', { class: 'dot', cx: px, cy: py, r: 4.5, style: `fill:var(${s.pen})` }));
      }
      return h('div', {}, key(s), h('span', {}, s.label), h('b', {}, Number.isNaN(v) ? '–' : `${fmt(v)}${this.unit}`));
    });
    this.tip.replaceChildren(h('div', { class: 'tip-t' }, `${fmt(t)} s`), ...rows);
    this.tip.hidden = false;
    const w = this.tip.offsetWidth;
    const right = px + 14 + w < this.box.clientWidth;
    this.tip.style.transform = `translate(${Math.max(4, right ? px + 14 : px - 14 - w)}px, 16px)`;
  }
}

const key = (s: { pen: string; dash?: string }) =>
  svg('svg', { class: 'key', viewBox: '0 0 20 8', 'aria-hidden': 'true' },
    svg('path', { d: 'M1 4H19', style: `stroke:var(${s.pen})`, 'stroke-dasharray': s.dash }));
export { key as penKey };

/** Path that keeps the extremes of every pixel column, so no spike is lost. */
function trace(s: Series, x: (t: number) => number, y: (v: number) => number, W: number, H: number): string {
  const clampY = (v: number) => Math.max(-2 * H, Math.min(3 * H, y(v)));
  const out: string[] = [];
  const put = (i: number) => out.push(`${x(s.t[i]).toFixed(1)} ${clampY(s.y[i]).toFixed(1)}`);
  const n = s.t.length;
  const size = Math.max(1, Math.floor(n / W));
  if (size < 3) for (let i = 0; i < n; i++) put(i);
  else {
    for (let a = 0; a < n; a += size) {
      const b = Math.min(n, a + size);
      let lo = a;
      let hi = a;
      for (let i = a; i < b; i++) {
        if (s.y[i] < s.y[lo]) lo = i;
        if (s.y[i] > s.y[hi]) hi = i;
      }
      [...new Set([a, Math.min(lo, hi), Math.max(lo, hi)])].forEach(put);
    }
    put(n - 1);
  }
  return `M${out.join('L')}`;
}

/** The plotted values as a table, plus a CSV of every sample. */
export function dataTable(getColumns: () => { name: string; t: ArrayLike<number>; y: ArrayLike<number> }[], tMax: () => number): HTMLElement {
  const holder = h('div', { class: 'scroll' });
  const grid = (rows: number) => {
    const cols = getColumns();
    const body = Array.from({ length: rows + 1 }, (_, i) => {
      const t = (tMax() * i) / rows;
      return [t, ...cols.map((c) => sampleAt(c.t, c.y, t))];
    });
    return { head: ['Time (s)', ...cols.map((c) => c.name)], body };
  };
  const fill = () => {
    if (!el.open) return;
    const { head, body } = grid(20);
    holder.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...head.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...body.map((r) => h('tr', {}, ...r.map((c) => h('td', {}, fmt(c, 4))))))));
  };
  const save = () => {
    const { head, body } = grid(1000);
    const cell = (c: string | number) => (typeof c === 'string' ? `"${c.replace(/"/g, '""')}"` : Number.isNaN(c) ? '' : String(c));
    const text = [head, ...body].map((r) => r.map(cell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    h('a', { href: url, download: 'response.csv' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const el = h('details', { class: 'data', ontoggle: () => fill() }, h('summary', {}, 'Data table'),
    h('button', { type: 'button', class: 'quiet', onclick: save }, 'Download CSV'), holder);
  el.addEventListener('refresh', fill);
  return el;
}
