import { solve } from './statespace';
import { type TF, tf } from './tf';
import { nelderMead } from './tuning';

/* First-order-plus-dead-time model, K·e^(−Ls)/(τs + 1), fitted to a recorded step. */

export interface StepData {
  t: number[];
  y: number[];
  /** Heading of the column used as the output, if the text had one. */
  column?: string;
  /** Rows left out because they had no value. */
  skipped: number;
}

const MAX_ROWS = 20000;
const BLANK = /^(|nan|na|n\/a|null|-|–)$/i;

/** Read time and output from pasted CSV. Throws a message for the reader. */
export function parseStepData(text: string): StepData {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
    .map((raw, i) => ({ raw: raw.trim(), row: i + 1 })).filter((l) => l.raw && !l.raw.startsWith('#'));
  if (!lines.length) throw new Error('Paste rows of time and output, such as 0.5, 21.3.');
  if (lines.length > MAX_ROWS) throw new Error(`Use at most ${MAX_ROWS} rows. This has ${lines.length}.`);
  const sep = [';', '\t', ','].find((c) => lines.some((l) => l.raw.includes(c)));
  const cells = (raw: string) => (sep ? raw.split(sep) : raw.split(/\s+/)).map((c) => c.trim().replace(/^"(.*)"$/, '$1').trim());
  // With another separator, a comma can only be a decimal comma.
  const num = (c: string) => (c === '' ? NaN : Number(sep !== ',' && /^[^.,]*,[^.,]*$/.test(c) ? c.replace(',', '.') : c));

  let col = 1;
  let column: string | undefined;
  const first = cells(lines[0].raw);
  if (first.length > 1 && first.every((c) => Number.isNaN(num(c)) && !BLANK.test(c))) {
    const named = first.findIndex((c, i) => i > 0 && /^(y|output|pv|measured|response)\b/i.test(c));
    if (named > 0) col = named;
    column = first[col];
    lines.shift();
  }
  const out: StepData = { t: [], y: [], column, skipped: 0 };
  for (const { raw, row } of lines) {
    const c = cells(raw);
    if (c.length <= col) throw new Error(`Row ${row} needs a time and an output, separated by a comma.`);
    if (BLANK.test(c[0]) || BLANK.test(c[col])) {
      out.skipped++;
      continue;
    }
    const [t, y] = [num(c[0]), num(c[col])];
    for (const [v, s] of [[t, c[0]], [y, c[col]]] as const) {
      if (!Number.isFinite(v)) throw new Error(`Row ${row}: “${s.slice(0, 20)}” is not a number.${/:/.test(s) ? ' Write times in seconds.' : ''}`);
    }
    if (out.t.length && t < out.t[out.t.length - 1]) throw new Error(`Row ${row}: time goes backwards. Sort the rows by time.`);
    out.t.push(t);
    out.y.push(y);
  }
  return out;
}

/** A fitted value and its standard error. */
export interface Estimate {
  value: number;
  se: number;
}

export interface StepFit {
  gain: Estimate;
  tau: Estimate;
  delay: Estimate;
  /** Output before the step. */
  base: Estimate;
  model: TF;
  /** Share of the variance that the model explains. */
  r2: number;
  /** Typical miss (RMS). */
  rms: number;
  /** Model output at the data times. */
  yModel: Float64Array;
  /** Fraction of the final change that the data had time to show. */
  settled: number;
  /** Too few rows fall on the rise to tell the time constant from the dead time. */
  coarse: boolean;
}

/** Shape of the response: 0 until the dead time is over, then a rise towards 1. */
const rise = (t: number, tau: number) => (t > 0 ? -Math.expm1(-t / tau) : 0);

/**
 * Least-squares fit. For any dead time and time constant the best gain and
 * starting level follow directly, so only two values need a search.
 * Throws a message for the reader when the data cannot hold a step response.
 */
export function fitStep(t: ArrayLike<number>, y: ArrayLike<number>, stepAt: number, stepSize: number): StepFit {
  const n = t.length;
  if (!Number.isFinite(stepSize) || stepSize === 0) throw new Error('Enter how much the input changed. It cannot be 0.');
  if (!Number.isFinite(stepAt)) throw new Error('Enter the time of the step.');
  const x = Array.from(t, (v) => v - stepAt);
  const after = x.filter((v) => v > 0);
  if (new Set(after).size < 5) throw new Error('The data need at least 5 rows after the step.');
  const span = after[after.length - 1];
  const mean = Array.from(y).reduce((s, v) => s + v, 0) / n;
  const sst = Array.from(y).reduce((s, v) => s + (v - mean) ** 2, 0);
  if (!(sst > 1e-24 * n * Math.max(mean * mean, 1e-300))) throw new Error('The output never changes, so there is nothing to fit.');

  /** Best level and change for one shape, over the given points. */
  const linear = (xs: ArrayLike<number>, ys: ArrayLike<number>, L: number, tau: number) => {
    const m = xs.length;
    let sf = 0;
    let sy = 0;
    for (let i = 0; i < m; i++) {
      sf += rise(xs[i] - L, tau);
      sy += ys[i];
    }
    const fm = sf / m;
    const ym = sy / m;
    let sff = 0;
    let sfy = 0;
    let syy = 0;
    for (let i = 0; i < m; i++) {
      const f = rise(xs[i] - L, tau) - fm;
      sff += f * f;
      sfy += f * (ys[i] - ym);
      syy += (ys[i] - ym) ** 2;
    }
    const change = sff > 0 ? sfy / sff : 0;
    return { change, base: ym - change * fm, sse: syy - change * sfy };
  };

  // Coarse search on at most 400 averaged points, then refine on all of them.
  const size = Math.ceil(n / 400);
  const cx: number[] = [];
  const cy: number[] = [];
  for (let i = 0; i < n; i += size) {
    const k = Math.min(size, n - i);
    let a = 0;
    let b = 0;
    for (let j = i; j < i + k; j++) {
      a += x[j] / k;
      b += y[j] / k;
    }
    cx.push(a);
    cy.push(b);
  }
  const lastL = Math.max(0, after[Math.max(0, after.length - 4)]);
  const tauMin = span * 1e-4;
  const tauMax = span * 100;
  const starts: { L: number; tau: number; sse: number }[] = [];
  for (let i = 0; i < 40; i++) {
    const L = (lastL * i) / 40;
    let best = { L, tau: span, sse: Infinity };
    for (let j = 0; j <= 30; j++) {
      const tau = span * Math.pow(10, -3 + (4 * j) / 30);
      const { sse } = linear(cx, cy, L, tau);
      if (sse < best.sse) best = { L, tau, sse };
    }
    starts.push(best);
  }
  starts.sort((a, b) => a.sse - b.sse);
  const read = (v: number[]) => [Math.min(lastL, Math.max(0, v[0] * span)), Math.min(tauMax, Math.max(tauMin, Math.exp(v[1]) * span))] as const;
  const cost = (v: number[]) => linear(x, y, ...read(v)).sse / sst;
  let best = { v: [0, 0], f: Infinity };
  for (const s of starts.slice(0, 3)) {
    let r = { v: [s.L / span, Math.log(s.tau / span)], f: Infinity };
    // A restart gets the simplex off the kinks where the dead time passes a sample.
    for (const step of [0.05, 0.01, 0.002]) r = nelderMead(cost, r.v, step, 120);
    if (r.f < best.f) best = r;
  }
  const [L, tau] = read(best.v);
  const { change, base } = linear(x, y, L, tau);
  const gain = change / stepSize;

  const yModel = Float64Array.from(x, (v) => base + change * rise(v - L, tau));
  const sse = yModel.reduce((s, v, i) => s + (v - y[i]) ** 2, 0);
  // Standard errors from the slopes of the model in each value: [gain, τ, L, base].
  const J = zeros4();
  for (let i = 0; i < n; i++) {
    const s = x[i] - L;
    const e = s > 0 ? Math.exp(-s / tau) : 0;
    const d = [stepSize * rise(s, tau), s > 0 ? (-change * e * s) / (tau * tau) : 0, (-change * e) / tau, 1];
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) J[a][b] += d[a] * d[b];
  }
  const scale = J.map((r, i) => Math.sqrt(r[i]) || 1);
  const inv = solve(J.map((r, i) => r.map((v, j) => v / (scale[i] * scale[j]))), zeros4().map((r, i) => r.map((_, j) => (i === j ? 1 : 0))));
  const s2 = n > 4 ? sse / (n - 4) : NaN;
  const se = scale.map((c, i) => (inv && inv[i][i] >= 0 ? Math.sqrt(s2 * inv[i][i]) / c : NaN));

  return {
    gain: { value: gain, se: se[0] }, tau: { value: tau, se: se[1] }, delay: { value: L, se: se[2] }, base: { value: base, se: se[3] },
    model: tf([gain], [tau, 1], L), r2: 1 - sse / sst, rms: Math.sqrt(sse / n), yModel, settled: rise(span - L, tau),
    coarse: new Set(after.filter((v) => rise(v - L, tau) > 0.02 && rise(v - L, tau) < 0.98)).size < 2,
  };
}

const zeros4 = () => Array.from({ length: 4 }, () => [0, 0, 0, 0]);
