/** Polynomials are coefficient arrays in descending powers: [1, 3, 2] is s² + 3s + 2. */
export type Poly = number[];
export interface Complex {
  re: number;
  im: number;
}

export const cx = (re: number, im = 0): Complex => ({ re, im });
export const cadd = (a: Complex, b: Complex) => cx(a.re + b.re, a.im + b.im);
export const csub = (a: Complex, b: Complex) => cx(a.re - b.re, a.im - b.im);
export const cmul = (a: Complex, b: Complex) => cx(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
export const cabs = (a: Complex) => Math.hypot(a.re, a.im);
export const cdiv = (a: Complex, b: Complex): Complex => {
  const d = b.re * b.re + b.im * b.im;
  return cx((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d);
};

/** Drop leading zeros, always keeping at least one coefficient. */
export function trim(p: Poly): Poly {
  let i = 0;
  while (i < p.length - 1 && p[i] === 0) i++;
  return i === 0 ? p : p.slice(i);
}

export const degree = (p: Poly) => trim(p).length - 1;
export const isZero = (p: Poly) => p.every((c) => c === 0);

export function polyAdd(a: Poly, b: Poly): Poly {
  const n = Math.max(a.length, b.length);
  const out = new Array<number>(n).fill(0);
  a.forEach((c, i) => (out[n - a.length + i] += c));
  b.forEach((c, i) => (out[n - b.length + i] += c));
  return trim(out);
}

export function polyMul(a: Poly, b: Poly): Poly {
  const out = new Array<number>(a.length + b.length - 1).fill(0);
  a.forEach((x, i) => b.forEach((y, j) => (out[i + j] += x * y)));
  return trim(out);
}

export const polyScale = (a: Poly, k: number): Poly => trim(a.map((c) => c * k));

export function polyDeriv(p: Poly): Poly {
  const n = p.length - 1;
  return n === 0 ? [0] : p.slice(0, n).map((c, i) => c * (n - i));
}

export const polyVal = (p: Poly, x: number) => p.reduce((acc, c) => acc * x + c, 0);

export function polyValC(p: Poly, s: Complex): Complex {
  let re = 0;
  let im = 0;
  for (const c of p) {
    const r = re * s.re - im * s.im + c;
    im = re * s.im + im * s.re;
    re = r;
  }
  return cx(re, im);
}

/** Monic real polynomial from roots; complex roots must come in conjugate pairs. */
export function polyFromRoots(rts: Complex[]): Poly {
  let p: Complex[] = [cx(1)];
  for (const r of rts) {
    const next = [...p, cx(0)];
    p.forEach((c, i) => (next[i + 1] = csub(next[i + 1], cmul(c, r))));
    p = next;
  }
  return p.map((c) => c.re);
}

/**
 * All roots by Aberth iteration on a scaled polynomial.
 *
 * Repeated roots converge to a small ring around the true value. A ring whose
 * centre is itself a root, to rounding error, is collapsed onto that centre.
 */
export function roots(input: Poly): Complex[] {
  let p = trim(input);
  if (isZero(p)) return [];
  const out: Complex[] = [];
  while (p.length > 1 && p[p.length - 1] === 0) {
    out.push(cx(0));
    p = p.slice(0, -1);
  }
  const n = p.length - 1;
  if (n === 0) return out;
  if (n === 1) return [...out, cx(-p[1] / p[0])];
  if (n === 2) {
    const [a, b, c] = p;
    const disc = b * b - 4 * a * c;
    if (Math.abs(disc) <= 1e-14 * b * b) return [...out, cx(-b / (2 * a)), cx(-b / (2 * a))];
    if (disc < 0) {
      const re = -b / (2 * a);
      const im = Math.sqrt(-disc) / Math.abs(2 * a);
      return [...out, cx(re, im), cx(re, -im)];
    }
    const q = -0.5 * (b + (b >= 0 ? 1 : -1) * Math.sqrt(disc));
    return [...out, cx(q / a), cx(c / q)];
  }

  // Substitute s = rho·z so that the root magnitudes have geometric mean 1.
  const rho = Math.pow(Math.abs(p[n] / p[0]), 1 / n);
  const q = p.map((c, i) => (c / p[0]) * Math.pow(rho, -i));
  const dq = polyDeriv(q);
  const absQ = q.map(Math.abs);
  const bound = 1 + Math.max(...q.slice(1).map(Math.abs));
  const start = Math.min(bound, 2);
  const z = Array.from({ length: n }, (_, k) => {
    const a = (2 * Math.PI * k) / n + 0.4;
    const r = start * (0.4 + (0.6 * (k + 1)) / n);
    return cx(r * Math.cos(a), r * Math.sin(a));
  });
  for (let it = 0; it < 400; it++) {
    let move = 0;
    for (let i = 0; i < n; i++) {
      const f = polyValC(q, z[i]);
      // At rounding level further steps are noise. Repeated roots stop here.
      if (cabs(f) <= 2e-16 * polyVal(absQ, cabs(z[i]))) continue;
      const d = polyValC(dq, z[i]);
      const w = cabs(d) === 0 ? cx(1e-3, 1e-3) : cdiv(f, d);
      let sum = cx(0);
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const diff = csub(z[i], z[j]);
        if (diff.re !== 0 || diff.im !== 0) sum = cadd(sum, cdiv(cx(1), diff));
      }
      const denom = csub(cx(1), cmul(w, sum));
      const step = cabs(denom) < 1e-300 ? w : cdiv(w, denom);
      z[i] = csub(z[i], step);
      move = Math.max(move, cabs(step) / Math.max(cabs(z[i]), 1e-12));
    }
    if (move < 1e-15) break;
  }
  collapseClusters(q, z);
  return [...out, ...pairConjugates(z).map((r) => cx(r.re * rho, r.im * rho))];
}

function collapseClusters(q: Poly, z: Complex[]) {
  // Higher multiplicity spreads a ring wider, so try wide rings first.
  for (const radius of [0.12, 0.02, 0.003]) collapseWithin(q, z, radius);
}

function collapseWithin(q: Poly, z: Complex[], radius: number) {
  const used = new Array<boolean>(z.length).fill(false);
  for (let i = 0; i < z.length; i++) {
    if (used[i]) continue;
    const near = z
      .map((r, j) => ({ j, d: cabs(csub(r, z[i])) }))
      .filter((o) => !used[o.j] && o.d < radius * Math.max(cabs(z[i]), 1e-9));
    if (near.length < 2) continue;
    const c = near.reduce((acc, o) => cadd(acc, z[o.j]), cx(0));
    const centre = cx(c.re / near.length, c.im / near.length);
    if (Math.abs(centre.im) < 1e-6 * cabs(centre)) centre.im = 0;
    // A root of multiplicity m is a simple root of the (m−1)th derivative, where
    // Newton's method regains full precision.
    let d = q;
    for (let k = 1; k < near.length; k++) d = polyDeriv(d);
    const d1 = polyDeriv(d);
    for (let k = 0; k < 6; k++) {
      const slope = polyValC(d1, centre);
      if (cabs(slope) === 0) break;
      const step = cdiv(polyValC(d, centre), slope);
      if (cabs(step) > radius * cabs(centre)) break;
      centre.re -= step.re;
      centre.im -= step.im;
    }
    const noise = polyVal(q.map(Math.abs), cabs(centre)) * 1e-14 * q.length;
    if (cabs(polyValC(q, centre)) > noise) continue;
    near.forEach((o) => {
      z[o.j] = cx(centre.re, centre.im);
      used[o.j] = true;
    });
  }
}

/** Force exact conjugate symmetry, which real coefficients guarantee. */
function pairConjugates(z: Complex[]): Complex[] {
  const rest = [...z];
  const out: Complex[] = [];
  while (rest.length) {
    const a = rest.pop()!;
    if (Math.abs(a.im) <= 1e-9 * Math.max(cabs(a), 1e-9)) {
      out.push(cx(a.re));
      continue;
    }
    let best = -1;
    let bestD = Infinity;
    rest.forEach((b, i) => {
      const d = Math.hypot(a.re - b.re, a.im + b.im);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best < 0 || bestD > 1e-3 * Math.max(cabs(a), 1e-6)) {
      out.push(cx(a.re));
      continue;
    }
    const b = rest.splice(best, 1)[0];
    const re = (a.re + b.re) / 2;
    const im = Math.abs(a.im - b.im) / 2;
    out.push(cx(re, im), cx(re, -im));
  }
  return out.sort((a, b) => a.re - b.re || a.im - b.im);
}

/**
 * Read a polynomial in s: either coefficients ("1 3 3 1" or "1, 3, 3, 1") or an
 * expression ("(s+1)^3", "2s^2 + 0.4s + 1"). Throws an Error fit to show a user.
 */
export function parsePoly(text: string): Poly {
  const src = text.trim();
  if (!src) throw new Error('Enter coefficients such as 1 3 2, or an expression such as (s+1)(s+2).');
  const number = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
  if (new RegExp(`^\\[?\\s*${number}(?:(?:\\s*,\\s*|\\s+)${number})*\\s*\\]?$`, 'i').test(src)) {
    return finish(src.replace(/[[\]]/g, '').trim().split(/[\s,]+/).map(Number));
  }

  const tokens = src.match(/\d+\.?\d*(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?|\*\*|[s()+\-*^]|\S/gi) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const expr = (): Poly => {
    let acc = term();
    while (peek() === '+' || peek() === '-') {
      const minus = tokens[i++] === '-';
      acc = polyAdd(acc, polyScale(term(), minus ? -1 : 1));
    }
    return acc;
  };
  const term = (): Poly => {
    let sign = 1;
    while (peek() === '-' || peek() === '+') if (tokens[i++] === '-') sign = -sign;
    let acc = factor();
    for (;;) {
      const t = peek();
      if (t === '*') {
        i++;
        acc = polyMul(acc, factor());
      } else if (t !== undefined && (t === '(' || /^[s\d.]/i.test(t))) {
        acc = polyMul(acc, factor());
      } else break;
    }
    return polyScale(acc, sign);
  };
  const factor = (): Poly => {
    const t = tokens[i++];
    let base: Poly;
    if (t === undefined) throw new Error('The expression ends too early.');
    if (t === '(') {
      base = expr();
      if (tokens[i++] !== ')') throw new Error('A bracket is not closed.');
    } else if (/^s$/i.test(t)) base = [1, 0];
    else if (/^[\d.]/.test(t)) base = [Number(t)];
    else throw new Error(`“${t}” is not expected here. Use numbers, s, + − * ^ and brackets.`);
    if (peek() === '^' || peek() === '**') {
      i++;
      const e = Number(tokens[i++]);
      if (!Number.isInteger(e) || e < 0 || e > 8) throw new Error('Powers must be whole numbers from 0 to 8.');
      let r: Poly = [1];
      for (let k = 0; k < e; k++) r = polyMul(r, base);
      base = r;
    }
    return base;
  };
  const result = expr();
  if (i < tokens.length) throw new Error(`“${tokens[i]}” is not expected here.`);
  return finish(result);

  function finish(p: Poly): Poly {
    if (p.some((c) => !Number.isFinite(c))) throw new Error('One of the numbers is too large.');
    const t = trim(p.map((c) => c || 0)); // turns −0 into 0
    if (t.length > 9) throw new Error('The order is limited to 8.');
    return t;
  }
}
