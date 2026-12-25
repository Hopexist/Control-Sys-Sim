import { type Bode } from '../engine/frequency';
import { ticks } from './chart';
import { fmt, h, svg } from './dom';
import { zoomButtons } from './zoom';

export interface NyquistData {
  curve: Bode;
  ms: number;
  /** Point where the gain is 1, for the phase margin. */
  gainPoint?: { re: number; im: number };
  /** Point on the negative real axis, for the gain margin. */
  phasePoint?: { re: number; im: number };
  summary: string;
}

let clipId = 0;

/** Nyquist curve around the critical point −1, at equal scales. */
export class NyquistPlot {
  readonly el: HTMLElement;
  private readonly box: HTMLElement;
  private readonly root = svg('svg', { role: 'img', 'aria-label': 'Nyquist curve' });
  private readonly clip = `nclip-${++clipId}`;
  private data: NyquistData | null = null;
  private zoom = 1;
  private frame = 0;

  constructor(title: string) {
    this.box = h('div', { class: 'paper nyquist' }, this.root, zoomButtons((f) => {
      this.zoom = Math.max(1 / 64, Math.min(64, this.zoom * f));
      this.schedule();
    }));
    this.el = h('figure', { class: 'chart' }, h('figcaption', {}, h('h2', {}, title)), this.box);
    new ResizeObserver(() => this.schedule()).observe(this.box);
  }

  update(d: NyquistData) {
    this.data = d;
    this.schedule();
  }

  private schedule() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    const d = this.data;
    const W = this.box.clientWidth;
    const H = this.box.clientHeight;
    if (!d || W < 40 || H < 40) return;
    const B = 24;
    const ph = H - B;
    // Show the neighbourhood of −1, which decides stability, not the whole curve.
    let reach = 0;
    for (let i = 0; i < d.curve.w.length; i++) reach = Math.max(reach, Math.hypot(d.curve.re[i], d.curve.im[i]));
    const half = Math.max(1.4, Math.min(2.2, reach)) / this.zoom;
    const scale = Math.min(W, ph) / (2 * half);
    const x0 = W / 2 + 0.5 * scale;
    const y0 = ph / 2;
    const x = (re: number) => x0 + re * scale;
    const y = (im: number) => y0 - im * scale;
    const [l, r, t] = [-x0 / scale, (W - x0) / scale, y0 / scale];
    const xt = ticks(l, r, Math.max(3, Math.round(W / 90)));
    const yt = ticks(-t, t, Math.max(3, Math.round(ph / 70)));

    // With dead time the curve coils round the origin for ever. Two turns show that.
    const p0 = d.curve.phase;
    let last = p0.findIndex((p) => p < -900);
    if (last < 0) last = p0.length;
    const limit = 40 * half;
    const path = (sign: 1 | -1) => {
      let pen = 'M';
      let out = '';
      for (let i = 0; i < last; i++) {
        if (Math.hypot(d.curve.re[i], d.curve.im[i]) > limit) {
          pen = 'M';
          continue;
        }
        out += `${pen}${x(d.curve.re[i]).toFixed(1)} ${y(sign * d.curve.im[i]).toFixed(1)}`;
        pen = 'L';
      }
      return out;
    };
    const dot = (p: { re: number; im: number } | undefined, label: string, below = false) => (p
      ? [svg('circle', { class: 'mark', cx: x(p.re), cy: y(p.im), r: 4 }),
        svg('text', { class: 'note strong', x: x(p.re) + 9, y: y(p.im) + (below ? 17 : -9) }, label)]
      : []);
    this.root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.root.setAttribute('aria-label', d.summary);
    this.root.replaceChildren(
      svg('defs', {}, svg('clipPath', { id: this.clip }, svg('rect', { width: W, height: ph }))),
      svg('g', { 'clip-path': `url(#${this.clip})` },
        svg('path', { class: 'rule', d: xt.map((v) => `M${x(v)} 0V${ph}`).join('') + yt.map((v) => `M0 ${y(v)}H${W}`).join('') }),
        svg('path', { class: 'axis', d: `M0 ${y0}H${W}M${x0} 0V${ph}` }),
        svg('circle', { class: 'unit-circle', cx: x0, cy: y0, r: scale }),
        Number.isFinite(d.ms) && d.ms > 0 ? svg('circle', { class: 'rhp', cx: x(-1), cy: y0, r: scale / d.ms }) : null,
        svg('path', { class: 'trace faint', d: path(-1), style: 'stroke:var(--pen-mine)', 'stroke-dasharray': '6 5' }),
        svg('path', { class: 'trace', d: path(1), style: 'stroke:var(--pen-mine)' }),
        this.arrow(d.curve, x, y, W, ph),
        ...dot(d.gainPoint, 'Gain is 1', true), ...dot(d.phasePoint, 'Phase is −180°'),
        svg('path', { class: 'pole', d: `M${x(-1) - 6} ${y0}h12M${x(-1)} ${y0 - 6}v12` }),
        svg('text', { class: 'note strong', x: x(-1) - 10, y: y0 + 18, 'text-anchor': 'end' }, '−1')),
      ...xt.filter((v) => x(v) > 14 && x(v) < W - 70).map((v) => svg('text', { class: 'tick', x: x(v), y: H - 7, 'text-anchor': 'middle' }, fmt(v))),
      ...yt.filter((v) => Math.abs(v) > 1e-9 && y(v) > 12 && y(v) < ph - 8).map((v) => svg('text', { class: 'tick', x: 7, y: y(v) + 4 }, `${fmt(v)}j`)),
      svg('text', { class: 'tick', x: W - 8, y: H - 7, 'text-anchor': 'end' }, 'Real part'),
    );
  }

  /** Arrowhead showing which way frequency increases, at the curve's midpoint on screen. */
  private arrow(c: Bode, x: (v: number) => number, y: (v: number) => number, W: number, H: number): SVGElement | null {
    const seen: number[] = [];
    let length = 0;
    const at: number[] = [];
    for (let i = 1; i < c.w.length; i++) {
      const [px, py] = [x(c.re[i]), y(c.im[i])];
      if (px < 10 || px > W - 10 || py < 10 || py > H - 10) continue;
      length += Math.min(40, Math.hypot(px - x(c.re[i - 1]), py - y(c.im[i - 1])));
      seen.push(i);
      at.push(length);
    }
    const k = seen[at.findIndex((v) => v >= length / 2)];
    if (k === undefined || length < 60) return null;
    const a = (Math.atan2(y(c.im[k]) - y(c.im[k - 1]), x(c.re[k]) - x(c.re[k - 1])) * 180) / Math.PI;
    return svg('path', { class: 'arrow', d: 'M-6 -6L7 0L-6 6Z', transform: `translate(${x(c.re[k])} ${y(c.im[k])}) rotate(${a})` });
  }
}
