/**
 * scipy.optimize.least_squares(method="trf") without bounds, tr_solver="exact", jac="2-point", loss "linear" or
 * "soft_l1", explicit x_scale: a line-by-line port of scipy 1.17 (_lsq/trf.py::trf_no_bounds, _lsq/common.py,
 * _numdiff.py::approx_derivative, least_squares.py::construct_loss_function).
 */
import { dot, matTvec, matvec, norm, normInf, svdTall } from "./linalg.ts";

const EPS = 2.220446049250313e-16;

export type Residuals = (x: Float64Array) => Float64Array;

export interface LsqOptions {
  loss?: "linear" | "soft_l1";
  fScale?: number;
  xScale: Float64Array;
  ftol?: number;
  xtol?: number;
  gtol?: number;
  maxNfev?: number;
  /** called with x after every accepted step (scipy's callback) */
  callback?: (x: Float64Array) => void;
}

export interface LsqResult {
  x: Float64Array;
  cost: number;
  fun: Float64Array;
  nfev: number;
  njev: number;
  status: number;
  optimality: number;
}

/** approx_derivative(fun, x0, method="2-point", f0=f0), row-major m x n. */
export function jac2point(fun: Residuals, x0: Float64Array, f0: Float64Array): Float64Array {
  const n = x0.length;
  const m = f0.length;
  const rstep = EPS ** 0.5;
  const J = new Float64Array(m * n);
  for (let i = 0; i < n; i++) {
    const sign = x0[i] >= 0 ? 1.0 : -1.0;
    const h = rstep * sign * Math.max(1.0, Math.abs(x0[i]));
    const x1 = Float64Array.from(x0);
    x1[i] = x0[i] + h;
    const f1 = fun(x1);
    const dx = x0[i] + h - x0[i];
    for (let r = 0; r < m; r++) J[r * n + i] = (f1[r] - f0[r]) / dx;
  }
  return J;
}

interface Rho {
  r0: Float64Array;
  r1: Float64Array;
  r2: Float64Array;
}

function softL1(f: Float64Array, fScale: number): Rho {
  const m = f.length;
  const r0 = new Float64Array(m);
  const r1 = new Float64Array(m);
  const r2 = new Float64Array(m);
  const fs2 = fScale * fScale;
  for (let i = 0; i < m; i++) {
    const q = f[i] / fScale;
    const t = 1 + q * q;
    r0[i] = 2 * (Math.sqrt(t) - 1) * fs2;
    r1[i] = t ** -0.5;
    r2[i] = (-0.5 * t ** -1.5) / fs2;
  }
  return { r0, r1, r2 };
}

function softL1Cost(f: Float64Array, fScale: number): number {
  let s = 0;
  for (let i = 0; i < f.length; i++) {
    const q = f[i] / fScale;
    s += 2 * (Math.sqrt(1 + q * q) - 1);
  }
  return 0.5 * (fScale * fScale) * s;
}

function sum(a: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s;
}

/** scale_for_robust_loss_function: J and f scaled in place. */
function scaleForRobustLoss(J: Float64Array, n: number, f: Float64Array, rho: Rho): void {
  for (let i = 0; i < f.length; i++) {
    let js = rho.r1[i] + 2 * rho.r2[i] * (f[i] * f[i]);
    if (js < EPS) js = EPS;
    js = Math.sqrt(js);
    f[i] *= rho.r1[i] / js;
    const o = i * n;
    for (let j = 0; j < n; j++) J[o + j] *= js;
  }
}

function solveLsqTrustRegion(
  n: number,
  m: number,
  uf: Float64Array,
  s: Float64Array,
  V: Float64Array,
  Delta: number,
  initialAlpha: number | null,
  rtol = 0.01,
  maxIter = 10,
): { p: Float64Array; alpha: number; nIter: number } {
  const suf = Float64Array.from(s, (si, i) => si * uf[i]);
  const phiAndDerivative = (alpha: number): [number, number] => {
    let pn = 0;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const denom = s[i] * s[i] + alpha;
      const v = suf[i] / denom;
      pn += v * v;
      sq += (suf[i] * suf[i]) / (denom * denom * denom);
    }
    const pNorm = Math.sqrt(pn);
    return [pNorm - Delta, -sq / pNorm];
  };
  const Vdot = (w: Float64Array): Float64Array => {
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let j = 0; j < n; j++) acc += V[i * n + j] * w[j];
      out[i] = acc;
    }
    return out;
  };
  let fullRank = false;
  if (m >= n) fullRank = s[n - 1] > EPS * m * s[0];
  if (fullRank) {
    const p = Vdot(Float64Array.from(uf, (u, i) => u / s[i]));
    for (let i = 0; i < n; i++) p[i] = -p[i];
    if (norm(p) <= Delta) return { p, alpha: 0.0, nIter: 0 };
  }
  let alphaUpper = norm(suf) / Delta;
  let alphaLower = 0.0;
  if (fullRank) {
    const [phi, phiPrime] = phiAndDerivative(0.0);
    alphaLower = -phi / phiPrime;
  }
  let alpha: number;
  if (initialAlpha === null || (!fullRank && initialAlpha === 0)) {
    alpha = Math.max(0.001 * alphaUpper, (alphaLower * alphaUpper) ** 0.5);
  } else {
    alpha = initialAlpha;
  }
  let it = 0;
  for (it = 0; it < maxIter; it++) {
    if (alpha < alphaLower || alpha > alphaUpper)
      alpha = Math.max(0.001 * alphaUpper, (alphaLower * alphaUpper) ** 0.5);
    const [phi, phiPrime] = phiAndDerivative(alpha);
    if (phi < 0) alphaUpper = alpha;
    const ratio = phi / phiPrime;
    alphaLower = Math.max(alphaLower, alpha - ratio);
    alpha -= ((phi + Delta) * ratio) / Delta;
    if (Math.abs(phi) < rtol * Delta) break;
  }
  if (it === maxIter) it = maxIter - 1;
  const p = Vdot(Float64Array.from(suf, (v, i) => v / (s[i] * s[i] + alpha)));
  const k = Delta / norm(p);
  for (let i = 0; i < n; i++) p[i] = -p[i] * k;
  return { p, alpha, nIter: it + 1 };
}

function updateTrRadius(
  Delta: number,
  actual: number,
  predicted: number,
  stepNorm: number,
  boundHit: boolean,
): [number, number] {
  let ratio: number;
  if (predicted > 0) ratio = actual / predicted;
  else if (predicted === actual && actual === 0) ratio = 1;
  else ratio = 0;
  if (ratio < 0.25) Delta = 0.25 * stepNorm;
  else if (ratio > 0.75 && boundHit) Delta *= 2.0;
  return [Delta, ratio];
}

function checkTermination(
  dF: number,
  F: number,
  dxNorm: number,
  xNorm: number,
  ratio: number,
  ftol: number,
  xtol: number,
): number | null {
  const ftolOk = dF < ftol * F && ratio > 0.25;
  const xtolOk = dxNorm < xtol * (xtol + xNorm);
  if (ftolOk && xtolOk) return 4;
  if (ftolOk) return 2;
  if (xtolOk) return 3;
  return null;
}

export function leastSquares(fun: Residuals, x0in: ArrayLike<number>, opts: LsqOptions): LsqResult {
  const ftol = opts.ftol ?? 1e-8;
  const xtol = opts.xtol ?? 1e-8;
  const gtol = opts.gtol ?? 1e-8;
  const fScale = opts.fScale ?? 1.0;
  const robust = (opts.loss ?? "linear") === "soft_l1";
  const x0 = Float64Array.from(x0in);
  const n = x0.length;
  const maxNfev = opts.maxNfev ?? n * 100;
  let f = fun(x0);
  if (!f.every(Number.isFinite)) throw new Error("Residuals are not finite in the initial point.");
  const m = f.length;
  let J = jac2point(fun, x0, f);
  let x = Float64Array.from(x0);
  let fTrue = Float64Array.from(f);
  let nfev = 1;
  let njev = 1;
  let cost: number;
  f = Float64Array.from(f);
  if (robust) {
    const rho = softL1(f, fScale);
    cost = 0.5 * sum(rho.r0);
    scaleForRobustLoss(J, n, f, rho);
  } else {
    cost = 0.5 * dot(f, f);
  }
  let g = matTvec(J, m, n, f);
  const scale = opts.xScale;
  const scaleInv = Float64Array.from(scale, (v) => 1 / v);
  let Delta = norm(Float64Array.from(x0, (v, i) => v * scaleInv[i]));
  if (Delta === 0) Delta = 1.0;
  let alpha = 0.0;
  let status: number | null = null;
  let gNorm = 0;
  while (true) {
    gNorm = normInf(g);
    if (gNorm < gtol) status = 1;
    if (status !== null || nfev === maxNfev) break;
    const d = scale;
    const gh = Float64Array.from(g, (v, i) => d[i] * v);
    const Jh = new Float64Array(m * n);
    for (let r = 0; r < m; r++) for (let c = 0; c < n; c++) Jh[r * n + c] = J[r * n + c] * d[c];
    const { s, V, utb: uf } = svdTall(Jh, m, n, f);
    let actual = -1;
    let xNew = x;
    let fNew = f;
    let costNew = cost;
    while (actual <= 0 && nfev < maxNfev) {
      const sol = solveLsqTrustRegion(n, m, uf, s, V, Delta, alpha);
      const stepH = sol.p;
      alpha = sol.alpha;
      // evaluate_quadratic(J_h, g_h, step_h)
      const Js = matvec(Jh, m, n, stepH);
      const predicted = -(0.5 * dot(Js, Js) + dot(stepH, gh));
      const step = Float64Array.from(stepH, (v, i) => d[i] * v);
      xNew = Float64Array.from(x, (v, i) => v + step[i]);
      fNew = fun(xNew);
      nfev += 1;
      const stepHNorm = norm(stepH);
      if (!fNew.every(Number.isFinite)) {
        Delta = 0.25 * stepHNorm;
        continue;
      }
      costNew = robust ? softL1Cost(fNew, fScale) : 0.5 * dot(fNew, fNew);
      actual = cost - costNew;
      const [DeltaNew, ratio] = updateTrRadius(Delta, actual, predicted, stepHNorm, stepHNorm > 0.95 * Delta);
      const stepNorm = norm(step);
      status = checkTermination(actual, cost, stepNorm, norm(x), ratio, ftol, xtol);
      if (status !== null) break;
      alpha *= Delta / DeltaNew;
      Delta = DeltaNew;
    }
    if (actual > 0) {
      x = xNew;
      f = fNew;
      fTrue = Float64Array.from(f);
      cost = costNew;
      J = jac2point(fun, x, f);
      njev += 1;
      f = Float64Array.from(f);
      if (robust) {
        const rho = softL1(f, fScale);
        scaleForRobustLoss(J, n, f, rho);
      }
      g = matTvec(J, m, n, f);
    }
    opts.callback?.(x);
  }
  return { x, cost, fun: fTrue, nfev, njev, status: status ?? 0, optimality: gNorm };
}
