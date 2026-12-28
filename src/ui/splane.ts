import { type Complex } from '../engine/poly';
import { ticks } from './chart';
import { fmt, h, svg } from './dom';
import { zoomButtons } from './zoom';

export interface SPlaneData {
  extent: number;
  branches?: Complex[][];
  poles: Complex[];
  zeros: Complex[];
  closed: Complex[];
  asymptotes?: { centroid: number; angles: number[] };
  /** Points the reader can drag, drawn as tags beside the real axis: poles above, zeros below. */
  handles?: { id: string; at: number; kind: 'pole' | 'zero' }[];
  marks?: { at: Complex; label: string }[];
  summary: string;
}

let clipId = 0;

/** The s-plane at equal scales, ruled with lines of constant damping. */
export class SPlane {
  readonly el: HTMLElement;
  private readonly box: HTMLElement;
  private readonly root: SVGSVGElement;
  private readonly clip = `sclip-${++clipId}`;
  private data: SPlaneData | null = null;
  private frame = 0;
  private inv = (_x: number, _y: number): Complex => ({ re: 0, im: 0 });
  private dragging = false;
  private zoom = 1;
  /** Held during a drag, so that the plot does not rescale under the pointer. */
  private heldExtent = 0;

  constructor(title: string, private readonly onPick?: (s: Complex) => void, onHandle?: (id: string, s: Complex) => void) {
    this.root = svg('svg', { role: 'img', 'aria-label': title });
    this.box = h('div', { class: `paper splane${onPick ? ' pickable' : ''}` }, this.root, zoomButtons((f) => {
      this.zoom = Math.max(0.25, Math.min(64, this.zoom * f));
      this.schedule();
    }));
    this.el = h('figure', { class: 'chart' },
      h('figcaption', {}, h('h2', {}, title), h('ul', { class: 'legend' },
        h('li', {}, icon('pole'), 'Open-loop pole'), h('li', {}, icon('zero'), 'Zero'), h('li', {}, icon('closed'), 'Closed-loop pole'))), this.box);
    new ResizeObserver(() => this.schedule()).observe(this.box);
    if (onPick) {
      let held: string | undefined;
      const pick = (e: PointerEvent) => {
        const r = this.root.getBoundingClientRect();
        const s = this.inv(e.clientX - r.left, e.clientY - r.top);
        if (held) onHandle?.(held, s);
        else onPick(s);
      };
      this.root.addEventListener('pointerdown', (e) => {
        // A touch that starts away from a pole may be a scroll; wait for the click.
        const onPole = (e.target as Element).classList.contains('grab');
        held = (e.target as Element).getAttribute('data-handle') ?? undefined;
        if (e.pointerType === 'touch' && !onPole) return;
        this.dragging = true;
        this.heldExtent = this.data?.extent ?? 0;
        this.root.setPointerCapture(e.pointerId);
        pick(e);
      });
      this.root.addEventListener('pointermove', (e) => this.dragging && pick(e));
      const stop = () => {
        this.dragging = false;
        this.schedule();
      };
      this.root.addEventListener('pointerup', stop);
      this.root.addEventListener('pointercancel', () => {
        held = undefined;
        stop();
      });
      this.root.addEventListener('click', (e) => {
        // The click that ends a handle drag must not set the gain too.
        if (!held && !(e.target as Element).hasAttribute('data-handle')) pick(e as PointerEvent);
        held = undefined;
      });
    }
  }

  update(d: SPlaneData) {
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
    const E = (this.dragging ? this.heldExtent : d.extent) / this.zoom;
    const B = 24;
    const plotH = H - B;
    const scale = Math.min(W / (2.3 * E), plotH / (2.6 * E));
    const x0 = W * 0.68;
    const y0 = plotH / 2;
    const x = (re: number) => x0 + re * scale;
    const y = (im: number) => y0 - im * scale;
    this.inv = (px, py) => ({ re: (px - x0) / scale, im: (y0 - py) / scale });
    const [l, r] = [-x0 / scale, (W - x0) / scale];
    const top = y0 / scale;
    const far = 2 * Math.hypot(l, top);
    const xt = ticks(l, r, Math.max(3, Math.round(W / 80)));
    const yt = ticks(-top, top, Math.max(3, Math.round(plotH / 60)));

    const zetas = W < 520 ? [0.3, 0.7] : [0.2, 0.4, 0.6, 0.8];
    const rays = zetas.map((z) => {
      const a = Math.acos(z);
      return `M${x(-far * Math.cos(a))} ${y(far * Math.sin(a))}L${x0} ${y0}L${x(-far * Math.cos(a))} ${y(-far * Math.sin(a))}`;
    });
    let last = { x: -99, y: -99 };
    const rayLabels = [...zetas].reverse().flatMap((z) => {
      const a = Math.acos(z);
      const len = Math.min((x0 - 16) / Math.cos(a), (y0 - 14) / Math.sin(a));
      const at = { x: x0 - len * Math.cos(a), y: y0 - len * Math.sin(a) + 4 };
      // On a wide plot the steep lines meet the top edge close together.
      if (Math.abs(at.x - last.x) < 38 && Math.abs(at.y - last.y) < 14) return [];
      last = at;
      return [svg('text', { class: 'note', ...at, 'text-anchor': 'middle' }, `ζ ${z}`)];
    });
    const cut = 6 * d.extent;
    const branch = (b: Complex[]) => {
      let pen = 'M';
      let out = '';
      for (const p of b) {
        if (Math.hypot(p.re, p.im) > cut) {
          pen = 'M';
          continue;
        }
        out += `${pen}${x(p.re).toFixed(1)} ${y(p.im).toFixed(1)}`;
        pen = 'L';
      }
      return out;
    };
    const place = (cls: string, z: Complex, size: number) => svg('path', { class: cls, d: SHAPES[cls](x(z.re), y(z.im), size) });

    const inside = svg('g', { 'clip-path': `url(#${this.clip})` },
      svg('rect', { class: 'rhp', x: x0, y: 0, width: Math.max(0, W - x0), height: plotH }),
      svg('path', { class: 'rule-fine', d: xt.map((v) => `M${x(v)} 0V${plotH}`).join('') + yt.map((v) => `M0 ${y(v)}H${W}`).join('') }),
      svg('path', { class: 'rule', d: rays.join('') }),
      svg('path', { class: 'axis', d: `M0 ${y0}H${W}M${x0} 0V${plotH}` }),
      ...(d.asymptotes?.angles ?? []).map((a) => {
        const c = d.asymptotes!.centroid;
        const rad = (a * Math.PI) / 180;
        return svg('path', { class: 'ref', d: `M${x(c)} ${y0}L${x(c + far * Math.cos(rad))} ${y(far * Math.sin(rad))}` });
      }),
      ...(d.branches ?? []).map((b) => svg('path', { class: 'trace', d: branch(b), style: 'stroke:var(--pen-opt)' })),
      ...d.zeros.map((z) => place('zero', z, 5.5)),
      ...d.poles.map((z) => place('pole', z, 5.5)),
      ...(d.marks ?? []).flatMap((m) => [
        svg('circle', { class: 'mark', cx: x(m.at.re), cy: y(m.at.im), r: 3.5 }),
        svg('text', { class: 'note strong', x: x(m.at.re) + 9, y: y(m.at.im) - 8 }, m.label),
      ]),
      ...d.closed.flatMap((z) => [
        svg('circle', { class: 'closed', cx: x(z.re), cy: y(z.im), r: 6 }),
        this.onPick ? svg('circle', { class: 'grab', cx: x(z.re), cy: y(z.im), r: 22 }) : null,
      ].filter((n) => n !== null)),
      ...(d.handles ?? []).flatMap((q) => [
        svg('path', { class: 'handle', d: `M${x(q.at)} ${y0}v${q.kind === 'pole' ? -26 : 26}` }),
        svg('circle', { class: 'handle', cx: x(q.at), cy: y0 + (q.kind === 'pole' ? -38 : 38), r: 12 }),
        svg('path', { class: q.kind, d: SHAPES[q.kind](x(q.at), y0 + (q.kind === 'pole' ? -38 : 38), 4.5) }),
        svg('circle', { class: 'grab', 'data-handle': q.id, cx: x(q.at), cy: y0 + (q.kind === 'pole' ? -40 : 40), r: 20 }),
      ]),
    );
    this.root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.root.setAttribute('aria-label', d.summary);
    this.root.replaceChildren(
      svg('defs', {}, svg('clipPath', { id: this.clip }, svg('rect', { width: W, height: plotH }))),
      inside, ...rayLabels,
      svg('text', { class: 'note', x: W - 8, y: plotH - 8, 'text-anchor': 'end' }, 'Unstable'),
      ...xt.filter((v) => x(v) > 14 && x(v) < W - 70).map((v) => svg('text', { class: 'tick', x: x(v), y: H - 7, 'text-anchor': 'middle' }, fmt(v))),
      ...yt.filter((v) => Math.abs(v) > 1e-9 && y(v) > 26 && y(v) < plotH - 18).map((v) => svg('text', { class: 'tick', x: 7, y: y(v) + 4 }, `${fmt(v)}j`)),
      svg('text', { class: 'tick', x: W - 8, y: H - 7, 'text-anchor': 'end' }, 'Real part'),
    );
  }
}

const SHAPES: Record<string, (x: number, y: number, r: number) => string> = {
  pole: (x, y, r) => `M${x - r} ${y - r}L${x + r} ${y + r}M${x - r} ${y + r}L${x + r} ${y - r}`,
  zero: (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`,
};

const icon = (kind: 'pole' | 'zero' | 'closed') =>
  svg('svg', { class: 'key', viewBox: '0 0 14 14', 'aria-hidden': 'true' },
    kind === 'closed' ? svg('circle', { class: 'closed', cx: 7, cy: 7, r: 5 }) : svg('path', { class: kind, d: SHAPES[kind](7, 7, 4.5) }));
