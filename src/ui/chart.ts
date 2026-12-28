import { sampleAt } from '../engine/simulate';
import { fmt, h, scroller, svg } from './dom';

export interface Series {
  id: string;
  label: string;
  /** Name of a CSS custom property, such as --pen-mine. */
  pen: string;
  t: ArrayLike<number>;
  y: ArrayLike<number>;
  dash?: string;
  /** An earlier result, drawn faintly behind the rest. */
  ghost?: boolean;
  /** Draw a fine line, for a background trace. */
  thin?: boolean;
  /** Draw a dot for each value, for recorded data. */
  dots?: boolean;
}

export interface ChartData {
  series: Series[];
  tMax: number;
  /** Start of the time axis, if it is not zero. */
  tFrom?: number;
  /** Fit the vertical range to the data, without forcing zero into view. */
  free?: boolean;
  /** Logarithmic frequency axis from this value to tMax, in place of time from zero. */
  logFrom?: number;
  /** Fixed spacing for the vertical ticks, such as 90 for degrees. */
  yStep?: number;
  /** Vertical dimension lines from y0 to y1, used to mark margins. */
  spans?: { t: number; y0: number; y1: number; label: string; left?: boolean }[];
  /** Shaded range between two curves. */
  band?: { t: ArrayLike<number>; low: ArrayLike<number>; high: ArrayLike<number>; pen: string; label: string };
  /** Fixed vertical range, for charts that must share a scale. */
  yRange?: [number, number];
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
    this.root = svg('svg', { role: 'img', 'aria-label': title, tabindex: 0, 'aria-roledescription': 'plot' });
    this.tip = h('div', { class: 'tip', hidden: true });
    this.legend = h('ul', { class: 'legend' });
    this.box = h('div', { class: `paper ${this.className}` }, this.root, this.tip);
    this.el = h('figure', { class: 'chart' }, h('figcaption', {}, h('h2', {}, title), this.legend), this.box);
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
        const { from, to, at } = this.scale(this.data);
        const now = this.cursor === null ? 0 : from(this.cursor) * 100;
        this.moveTo(at(Math.max(to[0], Math.min(to[1], (now + dir * (e.shiftKey ? 10 : 1)) / 100))));
      } else if (e.key === 'Escape') this.moveTo(null);
    });
  }

  /** Conversions between axis values and the fraction of the axis they sit at. */
  private scale(d: ChartData) {
    const a = d.logFrom;
    const t0 = d.tFrom ?? 0;
    const r = a ? Math.log(d.tMax / a) : 0;
    return {
      from: (t: number) => (a ? Math.log(t / a) / r : (t - t0) / (d.tMax - t0)),
      at: (f: number) => (a ? a * Math.exp(f * r) : t0 + f * (d.tMax - t0)),
      to: [0, 1] as const,
    };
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
    this.moveTo(this.map.inv(e.clientX - r.left));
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
    if (!d.logFrom && !d.free) see(0);
    d.spans?.forEach((s) => (see(s.y0), see(s.y1)));
    d.refs?.forEach((r) => see(r.y));
    d.series.forEach((s) => {
      for (let i = 0; i < s.y.length; i++) see(s.y[i]);
    });
    if (hi - lo < 1e-9) hi = lo + 1;
    if (d.yRange) [lo, hi] = d.yRange;
    else {
      const pad = (hi - lo) * 0.07;
      if (lo < 0 || d.free) lo -= pad;
      hi += pad;
    }

    const every = d.yStep ? d.yStep * Math.max(1, Math.ceil((hi - lo) / d.yStep / 8)) : 0;
    const yt = every
      ? Array.from({ length: Math.floor(hi / every) - Math.ceil(lo / every) + 1 }, (_, i) => (Math.ceil(lo / every) + i) * every)
      : ticks(lo, hi, Math.max(3, Math.round(H / 60)));
    const L = Math.max(38, 16 + 7.5 * Math.max(...yt.map((v) => fmt(v).length)));
    const R = 14;
    const T = 12;
    const B = 38;
    const { from, at } = this.scale(d);
    const x = (t: number) => L + from(t) * (W - L - R);
    const y = (v: number) => T + ((hi - v) / (hi - lo)) * (H - T - B);
    this.map = { x, y, inv: (px) => at(Math.max(0, Math.min(1, (px - L) / (W - L - R)))) };
    const decades = d.logFrom ? Array.from({ length: Math.round(Math.log10(d.tMax / d.logFrom)) + 1 }, (_, i) => Number((d.logFrom! * 10 ** i).toPrecision(6))) : [];
    const xt = d.logFrom ? decades : ticks(d.tFrom ?? 0, d.tMax, Math.max(3, Math.round((W - L) / 90)));
    const xFine = d.logFrom
      ? decades.slice(0, -1).flatMap((v) => [2, 3, 4, 5, 6, 7, 8, 9].map((m) => v * m))
      : null;
    const skip = Math.ceil((xt.length * 46) / (W - L));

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
      svg('path', { class: 'rule-fine', d: (xFine ?? fine(xt, d.tFrom ?? 0, d.tMax)).map((t) => vline(x(t))).join('') + (d.logFrom ? [] : fine(yt, lo, hi)).map((v) => hline(y(v))).join('') }),
      svg('path', { class: 'rule', d: xt.map((t) => vline(x(t))).join('') + yt.map((v) => hline(y(v))).join('') }),
      ...(lo <= 0 && hi >= 0 ? [svg('path', { class: 'axis', d: hline(y(0)) })] : []),
      ...yt.map((v) => svg('text', { class: 'tick', x: L - 7, y: y(v) + 4, 'text-anchor': 'end' }, fmt(v))),
      ...xt.filter((_, i) => i % skip === 0).map((t) => svg('text', { class: 'tick', x: Math.min(x(t), W - 4 - fmt(t).length * 3.8), y: H - B + 17, 'text-anchor': 'middle' }, fmt(t))),
      svg('text', { class: 'tick', x: W - R, y: H - 5, 'text-anchor': 'end' }, d.logFrom ? 'Radians per second' : 'Seconds'),
    ];
    const labels: Node[] = [];
    const marks = svg('g', { 'clip-path': `url(#${this.clip})` });
    for (const e of d.events ?? []) {
      g.push(svg('path', { class: 'ref', d: vline(x(e.t)) }));
      labels.push(svg('text', { class: 'note', x: x(e.t) + 6, y: d.free ? T + 15 : H - B - 7 }, e.label));
    }
    for (const r of d.refs ?? []) {
      g.push(svg('path', { class: 'ref', d: hline(y(r.y)) }));
      labels.push(svg('text', { class: 'note', x: W - R - 4, y: y(r.y) + (r.y < 0 ? -6 : 15), 'text-anchor': 'end' }, r.label));
    }
    if (d.band) {
      const { t, low, high, pen } = d.band;
      const py = (v: number) => Math.max(-H, Math.min(2 * H, y(v))).toFixed(1);
      const up = Array.from(t, (v, i) => `${x(v).toFixed(1)} ${py(high[i])}`);
      const down = Array.from(t, (v, i) => `${x(v).toFixed(1)} ${py(low[i])}`).reverse();
      marks.append(svg('path', { class: 'band', d: `M${up.join('L')}L${down.join('L')}Z`, style: `fill:var(${pen})` }));
    }
    for (const s of d.series) {
      marks.append(svg('path', { class: s.ghost ? 'ghost' : s.dots ? 'trace dots' : s.thin ? 'trace thin' : 'trace', d: s.dots ? dots(s, x, y) : trace(s, x, y, W, H), style: `stroke:var(${s.pen})`, 'stroke-dasharray': s.dash }));
    }
    for (const s of d.spans ?? []) {
      const [px, a, b] = [x(s.t), y(s.y0), y(s.y1)];
      marks.append(svg('path', { class: 'span', d: `M${px} ${a}V${b}M${px - 5} ${a}h10M${px - 5} ${b}h10` }));
      const room = s.label.length * 7 + 14;
      const left = s.left ? px - L > room : px + room > W - R;
      // A short span has no room beside it, so its label goes underneath.
      const ly = Math.abs(a - b) < 34 ? Math.max(a, b) + 17 : (a + b) / 2 + 4;
      labels.push(svg('text', { class: 'note strong', x: px + (left ? -9 : 9), y: ly, 'text-anchor': left ? 'end' : 'start' }, s.label));
    }
    this.overlay = svg('g');
    this.root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.root.setAttribute('aria-label', d.summary);
    this.root.replaceChildren(
      svg('defs', {}, svg('clipPath', { id: this.clip }, svg('rect', { x: L, y: T - 2, width: W - L - R + 2, height: H - T - B + 4 }))),
      ...g, marks, ...labels, this.overlay,
    );
    this.legend.replaceChildren(...(d.series.length < 2 ? [] : d.series.map((s) => h('li', {}, key(s), s.label))));
    this.moveTo(this.cursor === null ? null : at(Math.max(0, Math.min(1, from(this.cursor)))));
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
    if (d.band) {
      const { t: bt, low, high, label } = d.band;
      rows.push(h('div', {}, h('span', {}, label), h('b', {}, `${fmt(sampleAt(bt, low, t))} to ${fmt(sampleAt(bt, high, t))}`)));
    }
    this.tip.replaceChildren(h('div', { class: 'tip-t' }, `${fmt(t)} ${d.logFrom ? 'rad/s' : 's'}`), ...rows);
    this.tip.hidden = false;
    const w = this.tip.offsetWidth;
    const right = px + 14 + w < this.box.clientWidth;
    this.tip.style.transform = `translate(${Math.max(4, right ? px + 14 : px - 14 - w)}px, 16px)`;
  }
}

const key = (s: { pen: string; dash?: string; dots?: boolean }) =>
  svg('svg', { class: 'key', viewBox: '0 0 20 8', 'aria-hidden': 'true' },
    svg('path', { d: s.dots ? 'M4 4h0M10 4h0M16 4h0' : 'M1 4H19', class: s.dots ? 'dots' : undefined, style: `stroke:var(${s.pen})`, 'stroke-dasharray': s.dash }));
export { key as penKey };

/** One round dot per value: a line of no length with round ends. */
const dots = (s: Series, x: (t: number) => number, y: (v: number) => number) =>
  Array.from(s.t, (t, i) => `M${x(t).toFixed(1)} ${y(s.y[i]).toFixed(1)}h0`).join('');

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
export function dataTable(
  getColumns: () => { name: string; t: ArrayLike<number>; y: ArrayLike<number> }[], tMax: () => number, logFrom?: () => number, tFrom = () => 0,
): HTMLElement {
  const holder = scroller('Data table');
  const grid = (rows: number) => {
    const cols = getColumns();
    const body = Array.from({ length: rows + 1 }, (_, i) => {
      const a = logFrom?.();
      const t = a ? a * Math.pow(tMax() / a, i / rows) : tFrom() + ((tMax() - tFrom()) * i) / rows;
      return [t, ...cols.map((c) => sampleAt(c.t, c.y, t))];
    });
    return { head: [logFrom ? 'Frequency (rad/s)' : 'Time (s)', ...cols.map((c) => c.name)], body };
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
