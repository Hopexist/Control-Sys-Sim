import { type Complex, type Poly, degree, polyAdd, polyFromRoots, polyScale, roots, trim } from './poly';
import { type TF, isStable, tf } from './tf';

export type Matrix = number[][];

/** Single-input, single-output: ẋ = Ax + Bu, y = Cx + Du. B is n×1 and C is 1×n. */
export interface SS {
  A: Matrix;
  B: Matrix;
  C: Matrix;
  D: number;
}

export const zeros = (r: number, c: number): Matrix => Array.from({ length: r }, () => new Array<number>(c).fill(0));
export const eye = (n: number): Matrix => zeros(n, n).map((row, i) => row.map((_, j) => (i === j ? 1 : 0)));
export const transpose = (m: Matrix): Matrix => m[0].map((_, j) => m.map((row) => row[j]));
export const madd = (a: Matrix, b: Matrix, k = 1): Matrix => a.map((r, i) => r.map((v, j) => v + k * b[i][j]));
export const mscale = (a: Matrix, k: number): Matrix => a.map((r) => r.map((v) => v * k));
export const matmul = (a: Matrix, b: Matrix): Matrix =>
  a.map((row) => b[0].map((_, j) => row.reduce((s, v, k) => s + v * b[k][j], 0)));
const norm1 = (a: Matrix) => Math.max(...a[0].map((_, j) => a.reduce((s, r) => s + Math.abs(r[j]), 0)));

/** Solve AX = B by elimination with row scaling and partial pivoting. Null if singular. */
export function solve(a: Matrix, b: Matrix): Matrix | null {
  const n = a.length;
  const m = a.map((r, i) => {
    const s = Math.max(...r.map(Math.abs)) || 1;
    return [...r, ...b[i]].map((v) => v / s);
  });
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < 1e-13) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      if (f !== 0) for (let k = c; k < m[r].length; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((r, i) => r.slice(n).map((v) => v / r[i]));
}

/** Rank with columns scaled to unit length, so units do not affect the result. */
export function rank(a: Matrix, tol = 1e-9): number {
  let m = transpose(transpose(a).map((col) => {
    const s = Math.hypot(...col);
    return s > 0 ? col.map((v) => v / s) : col;
  }));
  let r = 0;
  const rows = m.length;
  const cols = m[0].length;
  const usedCols = new Set<number>();
  while (r < Math.min(rows, cols)) {
    let best = 0;
    let bi = r;
    let bj = 0;
    for (let i = r; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        if (!usedCols.has(j) && Math.abs(m[i][j]) > best) {
          best = Math.abs(m[i][j]);
          bi = i;
          bj = j;
        }
      }
    }
    if (best < tol) break;
    [m[r], m[bi]] = [m[bi], m[r]];
    usedCols.add(bj);
    m = m.map((row, i) => (i <= r ? row : row.map((v, j) => v - (row[bj] / m[r][bj]) * m[r][j])));
    r++;
  }
  return r;
}

/** Matrix exponential by scaling and squaring with a Padé approximant. */
export function expm(a: Matrix): Matrix {
  const s = Math.max(0, Math.ceil(Math.log2(norm1(a) || 1e-300)) + 1);
  const x = mscale(a, Math.pow(2, -s));
  const q = 8;
  let c = 1;
  let pow = eye(a.length);
  let N = pow;
  let D = pow;
  for (let k = 1; k <= q; k++) {
    c *= (q - k + 1) / (k * (2 * q - k + 1));
    pow = matmul(pow, x);
    N = madd(N, pow, c);
    D = madd(D, pow, k % 2 ? -c : c);
  }
  let e = solve(D, N)!;
  for (let k = 0; k < s; k++) e = matmul(e, e);
  return e;
}

/** Characteristic polynomial and the adjugate series of (sI − A), by Faddeev–LeVerrier. */
function faddeev(A: Matrix): { poly: Poly; M: Matrix[] } {
  const n = A.length;
  const poly = [1];
  const M: Matrix[] = [eye(n)];
  for (let k = 1; k <= n; k++) {
    const AM = matmul(A, M[k - 1]);
    const c = -AM.reduce((s, r, i) => s + r[i], 0) / k;
    poly.push(c);
    if (k < n) M.push(madd(AM, eye(n), c));
  }
  return { poly, M };
}

export const charPoly = (A: Matrix): Poly => faddeev(A).poly;
export const eig = (A: Matrix): Complex[] => roots(charPoly(A));

/** Controllable canonical form. The transfer function must be proper and free of dead time. */
export function tf2ss(g: TF): SS {
  const n = degree(g.den);
  const den = g.den.map((c) => c / g.den[0]);
  const num = [...new Array<number>(n + 1 - g.num.length).fill(0), ...g.num.map((c) => c / g.den[0])];
  const D = num[0];
  const A = zeros(n, n);
  for (let j = 0; j < n; j++) A[0][j] = -den[j + 1];
  for (let i = 1; i < n; i++) A[i][i - 1] = 1;
  const B = zeros(n, 1);
  B[0][0] = 1;
  return { A, B, C: [num.slice(1).map((c, i) => c - D * den[i + 1])], D };
}

export function ss2tf(s: SS): TF {
  const { poly, M } = faddeev(s.A);
  const num = M.map((m) => matmul(matmul(s.C, m), s.B)[0][0]);
  const scale = Math.max(...num.map(Math.abs));
  // Leading terms that cancel exactly on paper leave rounding residue.
  const clean = num.map((c) => (Math.abs(c) < 1e-12 * scale ? 0 : c));
  return tf(trim(polyAdd(clean, polyScale(poly, s.D))), poly);
}

export function ctrb(A: Matrix, B: Matrix): Matrix {
  const cols = [B];
  for (let i = 1; i < A.length; i++) cols.push(matmul(A, cols[i - 1]));
  return A.map((_, r) => cols.map((c) => c[r][0]));
}
export const obsv = (A: Matrix, C: Matrix): Matrix => transpose(ctrb(transpose(A), transpose(C)));

/** Ackermann's formula. Null when the pair is not controllable. */
export function place(A: Matrix, B: Matrix, poles: Complex[]): Matrix | null {
  const n = A.length;
  const W = ctrb(A, B);
  if (rank(W) < n) return null;
  let phi = zeros(n, n);
  for (const c of polyFromRoots(poles)) phi = madd(matmul(phi, A), eye(n), c);
  const last = eye(n).map((r) => [r[n - 1]]);
  const v = solve(transpose(W), last);
  return v && matmul(transpose(v), phi);
}

/** Estimator gain, by duality with `place`. */
export function placeObserver(A: Matrix, C: Matrix, poles: Complex[]): Matrix | null {
  const k = place(transpose(A), transpose(C), poles);
  return k && transpose(k);
}

/**
 * LQR gain for ∫(xᵀQx + r·u²)dt, from the matrix sign function of the
 * Hamiltonian. Null when no stabilizing solution exists.
 */
export function lqr(A: Matrix, B: Matrix, Q: Matrix, r: number): { K: Matrix; P: Matrix } | null {
  const n = A.length;
  const G = mscale(matmul(B, transpose(B)), 1 / r);
  let Z = zeros(2 * n, 2 * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      Z[i][j] = A[i][j];
      Z[i][j + n] = -G[i][j];
      Z[i + n][j] = -Q[i][j];
      Z[i + n][j + n] = -A[j][i];
    }
  }
  const I = eye(2 * n);
  let done = false;
  for (let it = 0; it < 100 && !done; it++) {
    const inv = solve(Z, I);
    if (!inv) return null;
    const c = Math.sqrt(norm1(inv) / norm1(Z));
    const next = madd(mscale(Z, c / 2), inv, 1 / (2 * c));
    done = norm1(madd(next, Z, -1)) < 1e-13 * norm1(next);
    Z = next;
    if (!Number.isFinite(norm1(Z))) return null;
  }
  // The stable subspace [I; P] satisfies (sign(H) + I)[I; P] = 0.
  const S = madd(Z, I);
  const lhs = S.map((row) => row.slice(n));
  const rhs = S.map((row) => row.slice(0, n).map((v) => -v));
  const Lt = transpose(lhs);
  const P0 = solve(matmul(Lt, lhs), matmul(Lt, rhs));
  if (!P0) return null;
  const P = mscale(madd(P0, transpose(P0)), 0.5);
  const K = mscale(matmul(transpose(B), P), 1 / r);
  return isStable(eig(madd(A, matmul(B, K), -1))) ? { K, P } : null;
}

/** Reference gain that makes the closed loop settle on r. Null when the plant has a zero at s = 0. */
export function referenceGain(s: SS, K: Matrix): number | null {
  const Acl = madd(s.A, matmul(s.B, K), -1);
  const x = solve(mscale(Acl, -1), s.B);
  if (!x) return null;
  const g = matmul(madd(s.C, mscale(K, s.D), -1), x)[0][0] + s.D;
  return Math.abs(g) < 1e-10 ? null : 1 / g;
}

/**
 * Pole pattern for n states: a dominant pair with the given damping and natural
 * frequency, and the rest real and further left.
 */
export function dominantPoles(n: number, zeta: number, wn: number): Complex[] {
  if (n === 1) return [{ re: -wn, im: 0 }];
  const re = -zeta * wn;
  const d = wn * Math.sqrt(Math.abs(1 - zeta * zeta));
  const out: Complex[] = zeta < 1
    ? [{ re, im: d }, { re, im: -d }]
    : [{ re: re - d, im: 0 }, { re: re + d, im: 0 }];
  for (let k = 0; k < n - 2; k++) out.push({ re: -wn * Math.max(1, zeta) * (4 + k * 0.5), im: 0 });
  return out;
}

export interface FeedbackRun {
  t: Float64Array;
  y: Float64Array;
  u: Float64Array;
  /** Estimated output, when an estimator is used. */
  yHat?: Float64Array;
  diverged: boolean;
}

/** Unit reference step under u = N·r − K·x, or −K·x̂ with an estimator. Exact between samples. */
export function simulateFeedback(s: SS, K: Matrix, N: number, duration: number, L?: Matrix, xHat0?: number[], steps = 1500): FeedbackRun {
  const n = s.A.length;
  const BK = matmul(s.B, K);
  const m = L ? 2 * n : n;
  const A = zeros(m + 1, m + 1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (L) {
        // The estimator knows u, so D drops out of its correction term.
        const LC = L[i][0] * s.C[0][j];
        A[i][j] = s.A[i][j];
        A[i][j + n] = -BK[i][j];
        A[i + n][j] = LC;
        A[i + n][j + n] = s.A[i][j] - BK[i][j] - LC;
      } else A[i][j] = s.A[i][j] - BK[i][j];
    }
    A[i][m] = s.B[i][0] * N;
    if (L) A[i + n][m] = s.B[i][0] * N;
  }
  const dt = duration / steps;
  const Phi = expm(mscale(A, dt));
  let x = new Array<number>(m + 1).fill(0);
  if (L && xHat0) xHat0.forEach((v, i) => (x[n + i] = v));
  x[m] = 1;
  const t = new Float64Array(steps + 1);
  const y = new Float64Array(steps + 1);
  const u = new Float64Array(steps + 1);
  const yHat = L ? new Float64Array(steps + 1) : undefined;
  let used = steps;
  let diverged = false;
  for (let k = 0; k <= steps; k++) {
    const off = L ? n : 0;
    let uk = N;
    let yk = 0;
    let yh = 0;
    for (let i = 0; i < n; i++) {
      uk -= K[0][i] * x[off + i];
      yk += s.C[0][i] * x[i];
      yh += s.C[0][i] * x[off + i];
    }
    t[k] = k * dt;
    u[k] = uk;
    y[k] = yk + s.D * uk;
    if (yHat) yHat[k] = yh + s.D * uk;
    if (!(Math.abs(y[k]) < 1e6)) {
      used = k;
      diverged = true;
      break;
    }
    x = Phi.map((row) => row.reduce((acc, v, j) => acc + v * x[j], 0));
  }
  const cut = (a: Float64Array) => a.subarray(0, used + 1);
  return { t: cut(t), y: cut(y), u: cut(u), yHat: yHat && cut(yHat), diverged };
}

/** Read "1 2; 3 4" or one row per line. Throws an Error fit to show a user. */
export function parseMatrix(text: string, name: string): Matrix {
  const rows = text.trim().split(/[;\n]+/).map((r) => r.trim()).filter(Boolean)
    .map((r) => r.replace(/[[\]]/g, '').trim().split(/[\s,]+/).map(Number));
  if (!rows.length) throw new Error(`Enter values for ${name}.`);
  if (rows.some((r) => r.some((v) => !Number.isFinite(v)))) throw new Error(`${name} contains something that is not a number.`);
  if (rows.some((r) => r.length !== rows[0].length)) throw new Error(`Every row of ${name} needs the same number of entries.`);
  return rows;
}

/** Check that the matrices fit together. Returns a message, or null. */
export function ssProblem(s: SS): string | null {
  const n = s.A.length;
  if (s.A[0].length !== n) return `A must be square. It is ${n} × ${s.A[0].length}.`;
  if (n > 6) return 'The number of states is limited to 6.';
  if (s.B.length !== n || s.B[0].length !== 1) return `B must have ${n} rows and 1 column.`;
  if (s.C.length !== 1 || s.C[0].length !== n) return `C must have 1 row and ${n} columns.`;
  if (!Number.isFinite(s.D)) return 'D must be a number.';
  return null;
}
