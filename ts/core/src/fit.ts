/**
 * Fitting of the camera model (port of ascal/model.py: fit, robust_fit, band_statistics).
 */
import { type CameraModel, PARAM_NAMES, residualNorms, residuals } from "./model.ts";
import { leastSquares } from "./numeric/lsq.ts";
import { median, percentile } from "./numeric/pymath.ts";

export type ParamName = (typeof PARAM_NAMES)[number] | "k" | "p";

export interface FitOptions {
  loss?: "linear" | "soft_l1";
  fScale?: number;
  fixed?: readonly ParamName[];
  maxNfev?: number;
}

/** Least-squares fit in pixel space (scipy trust-region reflective). */
export function fit(
  model: CameraModel,
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  opts: FitOptions = {},
): CameraModel {
  const loss = opts.loss ?? "soft_l1";
  const fScale = opts.fScale ?? 2.0;
  const fixed = new Set(opts.fixed ?? []);
  const p0 = model.toVector();
  const names: string[] = [
    ...PARAM_NAMES,
    ...Array(model.k.length).fill("k"),
    ...(model.decentering ? ["p", "p"] : []),
  ];
  const free = names.map((n) => !fixed.has(n as ParamName));
  const freeIdx = free.flatMap((f, i) => (f ? [i] : []));
  const full = (q: ArrayLike<number>): Float64Array => {
    const vec = Float64Array.from(p0);
    freeIdx.forEach((i, k) => {
      vec[i] = q[k];
    });
    return vec;
  };
  const fun = (q: Float64Array) => residuals(model.withVector(full(q)), alt, az, x, y);
  const scales = model.scales();
  const sol = leastSquares(
    fun,
    freeIdx.map((i) => p0[i]),
    { loss, fScale, xScale: Float64Array.from(freeIdx, (i) => scales[i]), maxNfev: opts.maxNfev ?? 400 },
  );
  const out = model.withVector(full(sol.x));
  Object.assign(out.meta, { fit_cost: sol.cost, fit_nfev: sol.nfev, fit_status: sol.status, n_pairs: alt.length });
  return out;
}

export const BANDS = [3, 10, 20, 30, 50, 70, 90] as const;

function take(a: ArrayLike<number>, idx: number[]): Float64Array {
  return Float64Array.from(idx, (i) => a[i]);
}

/**
 * Soft-L1 fit, per-altitude-band clipping (median + nSigma robust sigma, with a floor), final linear fit.
 * Returns the fitted model and the mask of retained pairs.
 */
export function robustFit(
  model: CameraModel,
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  opts: {
    bands?: readonly number[];
    nSigma?: number;
    floorPx?: number;
    rounds?: number;
    fixed?: readonly ParamName[];
  } = {},
): [CameraModel, Uint8Array] {
  const bands = opts.bands ?? BANDS;
  const nSigma = opts.nSigma ?? 3.5;
  const floorPx = opts.floorPx ?? 3.0;
  const rounds = opts.rounds ?? 4;
  const n = alt.length;
  let keep = new Uint8Array(n).fill(1);
  const sel = (k: Uint8Array) => {
    const idx: number[] = [];
    for (let i = 0; i < n; i++) if (k[i]) idx.push(i);
    return idx;
  };
  for (let it = 0; it < rounds; it++) {
    const idx = sel(keep);
    model = fit(model, take(alt, idx), take(az, idx), take(x, idx), take(y, idx), {
      loss: it === 0 ? "soft_l1" : "linear",
      fScale: 3.0,
      fixed: opts.fixed,
    });
    const d = residualNorms(model, alt, az, x, y);
    const nw = new Uint8Array(n);
    for (let b = 0; b < bands.length - 1; b++) {
      const lo = bands[b];
      const hi = bands[b + 1];
      const ref: number[] = [];
      for (let i = 0; i < n; i++) if (alt[i] >= lo && alt[i] < hi && keep[i]) ref.push(d[i]);
      if (ref.length) {
        const med = median(ref);
        const mad = median(ref.map((v) => Math.abs(v - med)));
        const limit = Math.max(floorPx, med + nSigma * 1.4826 * mad);
        for (let i = 0; i < n; i++) if (alt[i] >= lo && alt[i] < hi) nw[i] = d[i] < limit ? 1 : 0;
      }
    }
    // stars outside the band range are kept if they pass the global floor
    for (let i = 0; i < n; i++)
      if (alt[i] < bands[0] || alt[i] >= bands[bands.length - 1]) nw[i] = d[i] < floorPx ? 1 : 0;
    let same = true;
    for (let i = 0; i < n; i++)
      if (nw[i] !== keep[i]) {
        same = false;
        break;
      }
    if (same) break;
    keep = nw;
  }
  const idx = sel(keep);
  model = fit(model, take(alt, idx), take(az, idx), take(x, idx), take(y, idx), { loss: "linear", fixed: opts.fixed });
  return [model, keep];
}

export interface BandRow {
  band: string;
  n: number;
  median?: number;
  rms?: number;
  p90?: number;
  within_1px?: number;
}

const g = (v: number) => String(v); // Python's f"{v:g}" for the integer band edges

/** Median, rms, 90th percentile and fraction < 1 px of residuals per altitude band. */
export function bandStatistics(
  alt: ArrayLike<number>,
  d: ArrayLike<number>,
  bands: readonly number[] = BANDS,
): BandRow[] {
  const rows: BandRow[] = [];
  const pairs: [number, number][] = [];
  for (let b = 0; b < bands.length - 1; b++) pairs.push([bands[b], bands[b + 1]]);
  pairs.push([bands[0], bands[bands.length - 1]]);
  pairs.forEach(([lo, hi], k) => {
    const name = k === pairs.length - 1 ? "all" : `${g(lo)}-${g(hi)}`;
    const v: number[] = [];
    for (let i = 0; i < alt.length; i++) if (alt[i] >= lo && alt[i] < hi) v.push(d[i]);
    if (!v.length) {
      rows.push({ band: name, n: 0 });
      return;
    }
    let sq = 0;
    let w1 = 0;
    for (const e of v) {
      sq += e * e;
      if (e < 1.0) w1++;
    }
    rows.push({
      band: name,
      n: v.length,
      median: median(v),
      rms: Math.sqrt(sq / v.length),
      p90: percentile(v, 90),
      within_1px: w1 / v.length,
    });
  });
  return rows;
}
