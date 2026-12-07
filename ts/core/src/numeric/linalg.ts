/**
 * Small dense linear algebra for tall matrices (m x n, n <= ~12), row-major Float64Array.
 *
 * The SVD is a Householder QR followed by a one-sided Jacobi SVD of R: as accurate as LAPACK's dgesdd for these
 * sizes (it works on the matrix, not on J^T J). Python uses BLAS/LAPACK, so results agree to rounding, not to the bit.
 */

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export function norm(a: ArrayLike<number>): number {
  return Math.sqrt(dot(a, a));
}

export function normInf(a: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const v = Math.abs(a[i]);
    if (v > m || Number.isNaN(v)) m = v;
  }
  return m;
}

/** y = A x for A (m x n). */
export function matvec(A: Float64Array, m: number, n: number, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    let s = 0;
    const o = i * n;
    for (let j = 0; j < n; j++) s += A[o + j] * x[j];
    y[i] = s;
  }
  return y;
}

/** y = A^T x for A (m x n). */
export function matTvec(A: Float64Array, m: number, n: number, x: ArrayLike<number>): Float64Array {
  const y = new Float64Array(n);
  for (let i = 0; i < m; i++) {
    const o = i * n;
    const xi = x[i];
    for (let j = 0; j < n; j++) y[j] += A[o + j] * xi;
  }
  return y;
}

export interface SVD {
  /** singular values, descending */
  s: Float64Array;
  /** right singular vectors as columns: V (n x n, row-major), A = U diag(s) V^T */
  V: Float64Array;
  /** U^T b for the vector given to svd() */
  utb: Float64Array;
}

/**
 * Thin SVD of A (m x n, m >= n) and U^T b, without forming U.
 * For m < n the matrix is padded with zero rows (the singular values beyond m are zero).
 */
export function svdTall(Ain: Float64Array, m: number, n: number, b: ArrayLike<number>): SVD {
  const rows = Math.max(m, n);
  const A = new Float64Array(rows * n);
  A.set(Ain.subarray(0, m * n));
  const qb = new Float64Array(rows);
  for (let i = 0; i < m; i++) qb[i] = b[i];
  // Householder QR: A = Q R; qb <- Q^T b
  for (let k = 0; k < n; k++) {
    let alpha = 0;
    for (let i = k; i < rows; i++) alpha += A[i * n + k] * A[i * n + k];
    alpha = Math.sqrt(alpha);
    if (alpha === 0) continue;
    const akk = A[k * n + k];
    if (akk > 0) alpha = -alpha;
    // v = x - alpha e1, stored in column k from row k
    const v0 = akk - alpha;
    A[k * n + k] = v0;
    let vnorm2 = v0 * v0;
    for (let i = k + 1; i < rows; i++) vnorm2 += A[i * n + k] * A[i * n + k];
    if (vnorm2 === 0) {
      A[k * n + k] = alpha;
      continue;
    }
    for (let j = k + 1; j < n; j++) {
      let s = 0;
      for (let i = k; i < rows; i++) s += A[i * n + k] * A[i * n + j];
      const f = (2 * s) / vnorm2;
      for (let i = k; i < rows; i++) A[i * n + j] -= f * A[i * n + k];
    }
    let s = 0;
    for (let i = k; i < rows; i++) s += A[i * n + k] * qb[i];
    const f = (2 * s) / vnorm2;
    for (let i = k; i < rows; i++) qb[i] -= f * A[i * n + k];
    A[k * n + k] = alpha;
  }
  // R (n x n), upper triangular
  const R = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) R[i * n + j] = A[i * n + j];
  // one-sided Jacobi on the columns of R: R V = W, columns of W orthogonal; s = |w_j|, U_r = W / s
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;
  const W = R;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < n; i++) {
          const wp = W[i * n + p];
          const wq = W[i * n + q];
          alpha += wp * wp;
          beta += wq * wq;
          gamma += wp * wq;
        }
        if (gamma === 0 || Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta)) continue;
        off = Math.max(off, Math.abs(gamma) / Math.sqrt(alpha * beta));
        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const sn = c * t;
        for (let i = 0; i < n; i++) {
          const wp = W[i * n + p];
          const wq = W[i * n + q];
          W[i * n + p] = c * wp - sn * wq;
          W[i * n + q] = sn * wp + c * wq;
          const vp = V[i * n + p];
          const vq = V[i * n + q];
          V[i * n + p] = c * vp - sn * vq;
          V[i * n + q] = sn * vp + c * vq;
        }
      }
    }
    if (off <= 1e-15) break;
  }
  const sv = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += W[i * n + j] * W[i * n + j];
    sv[j] = Math.sqrt(s);
  }
  // U_r = W / s;  U^T b = U_r^T (Q^T b)[:n]
  const order = Array.from({ length: n }, (_, i) => i).sort((a, c) => sv[c] - sv[a]);
  const s = new Float64Array(n);
  const Vs = new Float64Array(n * n);
  const utb = new Float64Array(n);
  order.forEach((j, k) => {
    s[k] = sv[j];
    for (let i = 0; i < n; i++) Vs[i * n + k] = V[i * n + j];
    let acc = 0;
    if (sv[j] > 0) for (let i = 0; i < n; i++) acc += (W[i * n + j] / sv[j]) * qb[i];
    utb[k] = acc;
  });
  return { s, V: Vs, utb };
}

/**
 * np.linalg.lstsq(A, b, rcond=None)[0] for A (m x n, row-major): minimum-norm least-squares solution by SVD,
 * singular values below max(m, n) * eps * s_max treated as zero (numpy's default rcond).
 */
export function lstsq(A: Float64Array, m: number, n: number, b: ArrayLike<number>): Float64Array {
  const { s, V, utb } = svdTall(A, m, n, b);
  const tol = Math.max(m, n) * 2.220446049250313e-16 * (s[0] ?? 0);
  const x = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    if (!(s[j] > tol)) continue;
    const c = utb[j] / s[j];
    for (let i = 0; i < n; i++) x[i] += V[i * n + j] * c;
  }
  return x;
}
