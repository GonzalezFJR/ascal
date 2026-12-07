/**
 * MINPACK lmdif (Levenberg-Marquardt with a forward-difference Jacobian), as used by scipy.optimize.curve_fit with
 * method="lm": a line-by-line port of scipy 1.17's C translation (optimize/__minpack.c: LMDIF, fdjac2, lmpar, qrfac,
 * qrsolv, enorm). Matrices are column-major with leading dimension m, as in the C code.
 */

const EPSMCH = 2.220446049250313e-16;
const DWARF = 2.2250738585072014e-308;

/** C's fmax/fmin: a NaN argument is ignored (Math.max/min would return NaN). */
function fmax(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return a > b ? a : b;
}
function fmin(a: number, b: number): number {
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return a < b ? a : b;
}

/** Euclidean norm of x[off .. off+n) with MINPACK's scaling (enorm). Reads past the end return 0, see qrfac. */
export function enorm(n: number, x: ArrayLike<number>, off = 0): number {
  const rgiant = 2 ** 63.5;
  const rdwarf = 0.5 / rgiant;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let x1max = 0;
  let x3max = 0;
  const agiant = rgiant / n;
  for (let i = 0; i < n; i++) {
    const xabs = Math.abs(x[off + i] ?? 0);
    if (xabs <= rdwarf || xabs >= agiant) {
      if (xabs > rdwarf) {
        if (xabs > x1max) {
          const q = x1max / xabs;
          s1 = 1.0 + s1 * (q * q);
          x1max = xabs;
        } else {
          const q = xabs / x1max;
          s1 += q * q;
        }
      } else if (xabs > x3max) {
        const q = x3max / xabs;
        s3 = 1.0 + s3 * (q * q);
        x3max = xabs;
      } else if (xabs !== 0.0) {
        const q = xabs / x3max;
        s3 += q * q;
      }
    } else {
      s2 += xabs * xabs;
    }
  }
  if (s1 !== 0.0) return x1max * Math.sqrt(s1 + s2 / x1max / x1max);
  if (s2 !== 0.0) {
    if (s2 >= x3max) return Math.sqrt(s2 * (1.0 + (x3max / s2) * (x3max * s3)));
    return Math.sqrt(x3max * (s2 / x3max + x3max * s3));
  }
  return x3max * Math.sqrt(s3);
}

function qrfac(
  m: number,
  n: number,
  a: Float64Array,
  ipvt: Int32Array,
  rdiag: Float64Array,
  acnorm: Float64Array,
  wa: Float64Array,
): void {
  const lda = m;
  for (let j = 0; j < n; j++) {
    acnorm[j] = enorm(m, a, j * lda);
    rdiag[j] = acnorm[j];
    wa[j] = rdiag[j];
    ipvt[j] = j;
  }
  const minmn = Math.min(m, n);
  for (let j = 0; j < minmn; j++) {
    let kmax = j;
    for (let k = j; k < n; k++) if (rdiag[k] > rdiag[kmax]) kmax = k;
    if (kmax !== j) {
      for (let i = 0; i < m; i++) {
        const t = a[i + lda * j];
        a[i + lda * j] = a[i + lda * kmax];
        a[i + lda * kmax] = t;
      }
      rdiag[kmax] = rdiag[j];
      wa[kmax] = wa[j];
      const k = ipvt[j];
      ipvt[j] = ipvt[kmax];
      ipvt[kmax] = k;
    }
    let ajnorm = enorm(m - j, a, lda * j + j);
    if (ajnorm === 0.0) {
      rdiag[j] = -ajnorm;
      continue;
    }
    if (a[lda * j + j] < 0.0) ajnorm = -ajnorm;
    for (let i = j; i < m; i++) a[i + lda * j] /= ajnorm;
    a[j + lda * j] += 1.0;
    if (j === n - 1) {
      rdiag[j] = -ajnorm;
      continue;
    }
    for (let k = j + 1; k < n; k++) {
      let ssum = 0.0;
      for (let i = j; i < m; i++) ssum += a[i + lda * j] * a[i + lda * k];
      const temp = ssum / a[j + lda * j];
      for (let i = j; i < m; i++) a[i + lda * k] -= temp * a[i + lda * j];
      if (rdiag[k] !== 0.0) {
        const t = a[j + lda * k] / rdiag[k];
        rdiag[k] *= Math.sqrt(fmax(0.0, 1.0 - t * t));
        const q = rdiag[k] / wa[k];
        if (0.05 * (q * q) <= EPSMCH) {
          // scipy's C translation reads m-j elements from row j+1 (one more than the Fortran original): the last
          // one is the first element of the next column. Reproduced; past the end of the array it reads 0.
          rdiag[k] = enorm(m - j, a, j + 1 + lda * k);
          wa[k] = rdiag[k];
        }
      }
    }
    rdiag[j] = -ajnorm;
  }
}

function qrsolv(
  n: number,
  r: Float64Array,
  ldr: number,
  ipvt: Int32Array,
  diag: Float64Array,
  qtb: Float64Array,
  x: Float64Array,
  sdiag: Float64Array,
  wa: Float64Array,
): void {
  for (let j = 0; j < n; j++) {
    for (let i = j; i < n; i++) r[i + j * ldr] = r[j + i * ldr];
    x[j] = r[j + j * ldr];
    wa[j] = qtb[j];
  }
  for (let j = 0; j < n; j++) {
    const l = ipvt[j];
    if (diag[l] !== 0.0) {
      for (let k = j; k < n; k++) sdiag[k] = 0.0;
      sdiag[j] = diag[l];
      let qtbpj = 0.0;
      for (let k = j; k < n; k++) {
        if (sdiag[k] !== 0.0) {
          let ccos: number;
          let ssin: number;
          if (Math.abs(r[ldr * k + k]) < Math.abs(sdiag[k])) {
            const ccotan = r[ldr * k + k] / sdiag[k];
            ssin = 0.5 / Math.sqrt(0.25 + 0.25 * (ccotan * ccotan));
            ccos = ssin * ccotan;
          } else {
            const ttan = sdiag[k] / r[ldr * k + k];
            ccos = 0.5 / Math.sqrt(0.25 + 0.25 * (ttan * ttan));
            ssin = ccos * ttan;
          }
          r[ldr * k + k] *= ccos;
          r[ldr * k + k] += ssin * sdiag[k];
          const temp = ccos * wa[k] + ssin * qtbpj;
          qtbpj = -ssin * wa[k] + ccos * qtbpj;
          wa[k] = temp;
          for (let i = k + 1; i < n; i++) {
            const t = ccos * r[i + ldr * k] + ssin * sdiag[i];
            sdiag[i] = -ssin * r[i + ldr * k] + ccos * sdiag[i];
            r[i + ldr * k] = t;
          }
        }
      }
    }
    sdiag[j] = r[ldr * j + j];
    r[ldr * j + j] = x[j];
  }
  let nsing = n;
  for (let j = 0; j < n; j++) {
    if (sdiag[j] === 0.0 && nsing === n) nsing = j;
    if (nsing < n) wa[j] = 0;
  }
  for (let k = 1; k <= nsing; k++) {
    const j = nsing - k;
    let ssum = 0.0;
    for (let i = j + 1; i < nsing; i++) ssum += r[i + j * ldr] * wa[i];
    wa[j] = (wa[j] - ssum) / sdiag[j];
  }
  for (let j = 0; j < n; j++) x[ipvt[j]] = wa[j];
}

function lmpar(
  n: number,
  r: Float64Array,
  ldr: number,
  ipvt: Int32Array,
  diag: Float64Array,
  qtb: Float64Array,
  delta: number,
  par: number,
  x: Float64Array,
  sdiag: Float64Array,
  wa1: Float64Array,
  wa2: Float64Array,
): number {
  let nsing = n;
  for (let j = 0; j < n; j++) {
    wa1[j] = qtb[j];
    if (r[j + j * ldr] === 0.0 && nsing === n) nsing = j;
    if (nsing < n) wa1[j] = 0.0;
  }
  for (let k = 1; k <= nsing; k++) {
    const j = nsing - k;
    wa1[j] /= r[j + j * ldr];
    const temp = wa1[j];
    for (let i = 0; i < j; i++) wa1[i] -= r[i + j * ldr] * temp;
  }
  for (let j = 0; j < n; j++) x[ipvt[j]] = wa1[j];
  let iter = 0;
  for (let j = 0; j < n; j++) wa2[j] = diag[j] * x[j];
  let dxnorm = enorm(n, wa2);
  let fp = dxnorm - delta;
  if (fp <= 0.1 * delta) return 0.0;
  let parl = 0.0;
  if (nsing === n) {
    for (let j = 0; j < n; j++) {
      const l = ipvt[j];
      wa1[j] = diag[l] * (wa2[l] / dxnorm);
    }
    for (let j = 0; j < n; j++) {
      let ssum = 0.0;
      for (let i = 0; i < j; i++) ssum += r[i + j * ldr] * wa1[i];
      wa1[j] = (wa1[j] - ssum) / r[j + j * ldr];
    }
    const temp = enorm(n, wa1);
    parl = fp / delta / temp / temp;
  }
  for (let j = 0; j < n; j++) {
    let ssum = 0.0;
    for (let i = 0; i <= j; i++) ssum += r[i + j * ldr] * qtb[i];
    wa1[j] = ssum / diag[ipvt[j]];
  }
  const gnorm = enorm(n, wa1);
  let paru = gnorm / delta;
  if (paru === 0.0) paru = DWARF / fmin(delta, 0.1);
  par = fmin(fmax(par, parl), paru);
  if (par === 0.0) par = gnorm / dxnorm;
  while (true) {
    iter++;
    if (par === 0) par = fmax(DWARF, paru * 0.001);
    let temp = Math.sqrt(par);
    for (let j = 0; j < n; j++) wa1[j] = temp * diag[j];
    qrsolv(n, r, ldr, ipvt, wa1, qtb, x, sdiag, wa2);
    for (let j = 0; j < n; j++) wa2[j] = diag[j] * x[j];
    dxnorm = enorm(n, wa2);
    temp = fp;
    fp = dxnorm - delta;
    if (Math.abs(fp) <= 0.1 * delta || (parl === 0.0 && fp <= temp && temp < 0.0) || iter === 10) return par;
    for (let j = 0; j < n; j++) {
      const l = ipvt[j];
      wa1[j] = diag[l] * (wa2[l] / dxnorm);
    }
    for (let j = 0; j < n; j++) {
      wa1[j] /= sdiag[j];
      const t = wa1[j];
      for (let i = j + 1; i < n; i++) wa1[i] -= r[i + j * ldr] * t;
    }
    temp = enorm(n, wa1);
    const parc = fp / delta / temp / temp;
    if (fp > 0) parl = fmax(parl, par);
    if (fp < 0) paru = fmin(paru, par);
    par = fmax(parl, par + parc);
  }
}

export interface LmdifOptions {
  ftol?: number;
  xtol?: number;
  gtol?: number;
  maxfev?: number;
  epsfcn?: number;
  factor?: number;
}

export interface LmdifResult {
  x: Float64Array;
  fvec: Float64Array;
  info: number;
  nfev: number;
}

/**
 * lmdif with mode = 1 (internal scaling), nprint = 0. fcn(x) returns the m residuals.
 * Defaults are those of scipy.optimize.leastsq (ftol = xtol = 1.49012e-8, gtol = 0, maxfev = 200 (n+1),
 * epsfcn = float64 eps, factor = 100).
 */
export function lmdif(fcn: (x: Float64Array) => ArrayLike<number>, x0: ArrayLike<number>, opts: LmdifOptions = {}) {
  const n = x0.length;
  const ftol = opts.ftol ?? 1.49012e-8;
  const xtol = opts.xtol ?? 1.49012e-8;
  const gtol = opts.gtol ?? 0.0;
  const maxfev = opts.maxfev ?? 200 * (n + 1);
  const epsfcn = opts.epsfcn ?? EPSMCH;
  const factor = opts.factor ?? 100;
  const x = Float64Array.from(x0);
  let fvec = Float64Array.from(fcn(x));
  const m = fvec.length;
  let nfev = 1;
  let info = 0;
  if (n <= 0 || m < n || ftol < 0 || xtol < 0 || gtol < 0 || maxfev <= 0 || factor <= 0) {
    return { x, fvec, info: 0, nfev };
  }
  const fjac = new Float64Array(m * n);
  const ipvt = new Int32Array(n);
  const diag = new Float64Array(n);
  const qtf = new Float64Array(n);
  const wa1 = new Float64Array(n);
  const wa2 = new Float64Array(n);
  const wa3 = new Float64Array(n);
  let wa4 = new Float64Array(m);
  const eps = Math.sqrt(fmax(epsfcn, EPSMCH));
  let fnorm = enorm(m, fvec);
  let par = 0.0;
  let iter = 1;
  let delta = 0.0;
  let xnorm = 0.0;
  outer: while (true) {
    // fdjac2
    for (let j = 0; j < n; j++) {
      const temp = x[j];
      let h = eps * Math.abs(temp);
      if (h === 0.0) h = eps;
      x[j] = temp + h;
      const wa = fcn(x);
      x[j] = temp;
      for (let i = 0; i < m; i++) fjac[i + m * j] = (wa[i] - fvec[i]) / h;
    }
    nfev += n;
    qrfac(m, n, fjac, ipvt, wa1, wa2, wa3);
    if (iter === 1) {
      for (let j = 0; j < n; j++) diag[j] = wa2[j] === 0.0 ? 1.0 : wa2[j];
      for (let j = 0; j < n; j++) wa3[j] = diag[j] * x[j];
      xnorm = enorm(n, wa3);
      delta = factor * xnorm;
      if (delta === 0.0) delta = factor;
    }
    wa4.set(fvec);
    for (let j = 0; j < n; j++) {
      if (fjac[j + m * j] !== 0.0) {
        let ssum = 0.0;
        for (let i = j; i < m; i++) ssum += fjac[i + m * j] * wa4[i];
        const temp = -ssum / fjac[j + m * j];
        for (let i = j; i < m; i++) wa4[i] += fjac[i + m * j] * temp;
      }
      fjac[j + m * j] = wa1[j];
      qtf[j] = wa4[j];
    }
    let gnorm = 0.0;
    if (fnorm !== 0.0) {
      for (let j = 0; j < n; j++) {
        const l = ipvt[j];
        if (wa2[l] !== 0.0) {
          let ssum = 0.0;
          for (let i = 0; i <= j; i++) ssum += fjac[i + m * j] * (qtf[i] / fnorm);
          gnorm = fmax(gnorm, Math.abs(ssum / wa2[l]));
        }
      }
    }
    if (gnorm <= gtol) info = 4;
    if (info !== 0) break;
    for (let j = 0; j < n; j++) diag[j] = fmax(diag[j], wa2[j]);
    let ratio: number;
    do {
      par = lmpar(n, fjac, m, ipvt, diag, qtf, delta, par, wa1, wa2, wa3, wa4);
      for (let j = 0; j < n; j++) {
        wa1[j] = -wa1[j];
        wa2[j] = x[j] + wa1[j];
        wa3[j] = diag[j] * wa1[j];
      }
      const pnorm = enorm(n, wa3);
      if (iter === 1) delta = fmin(delta, pnorm);
      const f1 = Float64Array.from(fcn(wa2));
      nfev += 1;
      const fnorm1 = enorm(m, f1);
      let actred = -1.0;
      if (0.1 * fnorm1 < fnorm) {
        const q = fnorm1 / fnorm;
        actred = 1.0 - q * q;
      }
      for (let j = 0; j < n; j++) {
        wa3[j] = 0.0;
        const temp = wa1[ipvt[j]];
        for (let i = 0; i <= j; i++) wa3[i] += fjac[i + m * j] * temp;
      }
      const temp1 = enorm(n, wa3) / fnorm;
      const temp2 = (Math.sqrt(par) * pnorm) / fnorm;
      const prered = temp1 * temp1 + (temp2 * temp2) / 0.5;
      const dirder = -(temp1 * temp1 + temp2 * temp2);
      ratio = prered !== 0.0 ? actred / prered : 0.0;
      if (ratio <= 0.25) {
        let temp = actred < 0.0 ? (0.5 * dirder) / (dirder + 0.5 * actred) : 0.5;
        if (0.1 * fnorm1 >= fnorm || temp < 0.1) temp = 0.1;
        delta = temp * fmin(delta, pnorm / 0.1);
        par /= temp;
      } else if (par === 0.0 || ratio >= 0.75) {
        delta = pnorm / 0.5;
        par *= 0.5;
      }
      if (ratio >= 0.0001) {
        for (let j = 0; j < n; j++) {
          x[j] = wa2[j];
          wa2[j] = diag[j] * x[j];
        }
        fvec = f1;
        wa4 = new Float64Array(m);
        xnorm = enorm(n, wa2);
        fnorm = fnorm1;
        iter++;
      } else {
        wa4 = f1;
      }
      const fOk = Math.abs(actred) <= ftol && prered <= ftol && 0.5 * ratio <= 1.0;
      if (fOk) info = 1;
      if (delta <= xtol * xnorm) info = 2;
      if (fOk && info === 2) info = 3;
      if (info !== 0) break outer;
      if (nfev >= maxfev) info = 5;
      if (Math.abs(actred) <= EPSMCH && prered <= EPSMCH && 0.5 * ratio <= 1.0) info = 6;
      if (delta <= EPSMCH * xnorm) info = 7;
      if (gnorm <= EPSMCH) info = 8;
      if (info !== 0) break outer;
    } while (ratio < 0.0001);
  }
  return { x, fvec, info, nfev };
}

/**
 * scipy.optimize.curve_fit(f, xdata, ydata, p0, maxfev) without bounds or sigma (method "lm"): residuals
 * f(p) - ydata. Returns null when scipy raises (ier not in 1..4).
 */
export function curveFit(
  model: (p: Float64Array) => ArrayLike<number>,
  ydata: ArrayLike<number>,
  p0: ArrayLike<number>,
  maxfev?: number,
): { popt: Float64Array; info: number; nfev: number } | null {
  const m = ydata.length;
  if (p0.length > m) return null;
  const res = lmdif(
    (p) => {
      const f = model(p);
      const r = new Float64Array(m);
      for (let i = 0; i < m; i++) r[i] = f[i] - ydata[i];
      return r;
    },
    p0,
    { maxfev },
  );
  if (res.info < 1 || res.info > 4) return null;
  return { popt: res.x, info: res.info, nfev: res.nfev };
}
