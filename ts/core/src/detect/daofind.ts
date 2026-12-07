/**
 * photutils 3.0 DAOStarFinder, with the arithmetic of the reference (numpy 2.5, scipy 1.17):
 *
 * - kernel: _StarFinderKernel (float64; np.exp is glibc's exp, see numeric/libm.ts; sums are numpy pairwise sums);
 * - convolution: scipy.ndimage.convolve(mode="constant", cval=0) of the float32 data, float32 output;
 * - peaks: find_peaks(min_separation=2.5 fwhm) -> _fast_circular_peaks (two box maximum filters and a ring check);
 * - catalog: _DAOStarFinderCatalog. Sums over a cut-out (axis=(1, 2)) are pairwise sums over its C-order pixels,
 *   also on the non-contiguous quadrants; float32 data stays float32 where numpy keeps it (flux, roundness1).
 *   Single-axis sums are pairwise along the inner axis and sequential along the outer one;
 * - filters: finite values, then the inclusive sharpness and roundness bounds. roundness1 is float32 and NEP 50
 *   casts the Python bounds to float32 before comparing.
 *
 * mag and daofind_mag (float32 log10) are not computed: ascal uses x, y, flux and peak.
 */

import { exp } from "../numeric/libm.ts";
import { convolve, maximumFilter } from "../numeric/ndimage.ts";
import { arange } from "../numeric/pymath.ts";
import { sumF32, sumF64 } from "../numeric/stats.ts";

const f32 = Math.fround;

/** astropy.stats.gaussian_fwhm_to_sigma */
export const GAUSSIAN_FWHM_TO_SIGMA = 1.0 / (2.0 * Math.sqrt(2.0 * Math.log(2.0)));

export interface DaoKernel {
  fwhm: number;
  nx: number;
  ny: number;
  xSigma: number;
  ySigma: number;
  /** 1 inside the elliptical footprint (or within 2 px of the centre) */
  mask: Uint8Array;
  nPixels: number;
  /** exp(-elliptical_radius), row-major ny x nx */
  unmasked: Float64Array;
  /** zero-sum normalised kernel */
  data: Float64Array;
  relErr: number;
}

/** photutils _StarFinderKernel(fwhm, ratio, theta, sigma_radius). theta != 0 uses Math.cos/sin (not glibc's). */
export function daoKernel(fwhm: number, ratio = 1.0, theta = 0.0, sigmaRadius = 1.5): DaoKernel {
  if (!(fwhm > 0)) throw new Error("fwhm must be positive");
  const th = ((theta % 360) + 360) % 360;
  const xSigma = fwhm * GAUSSIAN_FWHM_TO_SIGMA;
  const ySigma = xSigma * ratio;
  const rad = th * (Math.PI / 180);
  const cost = th === 0 ? 1 : Math.cos(rad);
  const sint = th === 0 ? 0 : Math.sin(rad);
  const xs2 = xSigma * xSigma;
  const ys2 = ySigma * ySigma;
  const a = (cost * cost) / (2.0 * xs2) + (sint * sint) / (2.0 * ys2);
  const b = 0.5 * cost * sint * (1.0 / xs2 - 1.0 / ys2);
  const c = (sint * sint) / (2.0 * xs2) + (cost * cost) / (2.0 * ys2);
  const f = (sigmaRadius * sigmaRadius) / 2.0;
  const det = a * c - b * b;
  const nx = 2 * Math.trunc(Math.max(2, Math.sqrt((c * f) / det))) + 1;
  const ny = 2 * Math.trunc(Math.max(2, Math.sqrt((a * f) / det))) + 1;
  const xc = nx >> 1;
  const yc = ny >> 1;
  const n = nx * ny;
  const mask = new Uint8Array(n);
  const unmasked = new Float64Array(n);
  const gk = new Float64Array(n);
  let nPixels = 0;
  for (let yy = 0; yy < ny; yy++) {
    for (let xx = 0; xx < nx; xx++) {
      const dx = xx - xc;
      const dy = yy - yc;
      const er = a * (dx * dx) + 2.0 * b * dx * dy + c * (dy * dy);
      const circ = Math.sqrt(dx * dx + dy * dy);
      const i = yy * nx + xx;
      mask[i] = er <= f || circ <= 2.0 ? 1 : 0;
      nPixels += mask[i];
      unmasked[i] = exp(-er);
      gk[i] = unmasked[i] * mask[i];
    }
  }
  const sq = gk.map((v) => v * v);
  const s = sumF64(gk);
  const denom = sumF64(sq) - (s * s) / nPixels;
  const relErr = 1.0 / Math.sqrt(denom);
  const mean = s / nPixels;
  const data = gk.map((v, i) => ((v - mean) / denom) * mask[i]);
  return { fwhm, nx, ny, xSigma, ySigma, mask, nPixels, unmasked, data, relErr };
}

// ---------------------------------------------------------------------------------------------------------------
// peaks

/**
 * photutils find_peaks(data, threshold, min_separation=radius) on float32 data: (x, y) pairs in C order.
 * `threshold` is compared in float64 (it is a numpy float64 scalar in DAOStarFinder). null when the data are
 * constant or nothing is found.
 */
export function findPeaksCircular(
  input: Float32Array,
  w: number,
  h: number,
  radius: number,
  threshold: number,
): Int32Array | null {
  const first = input[0];
  if (input.every((v) => v === first)) return null;
  let data = input;
  let nanMask: Uint8Array | null = null;
  if (input.some(Number.isNaN)) {
    // nanmin replaces the NaNs, which are then masked
    let m = Number.POSITIVE_INFINITY;
    for (const v of input) if (v < m) m = v;
    data = input.slice();
    nanMask = new Uint8Array(input.length);
    for (let i = 0; i < data.length; i++) {
      if (Number.isNaN(data[i])) {
        data[i] = m;
        nanMask[i] = 1;
      }
    }
  }
  const peak = circularPeaks(data, w, h, radius);
  const out: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (peak[i] && !nanMask?.[i] && data[i] > threshold) out.push(i % w, (i / w) | 0);
  }
  return out.length ? Int32Array.from(out) : null;
}

/** photutils _fast_circular_peaks. */
function circularPeaks(data: Float32Array, w: number, h: number, radius: number): Uint8Array {
  const idx = arange(-radius, radius + 1, 1);
  const size = idx.length;
  const rsq = radius * radius;
  const fp = new Uint8Array(size * size);
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) fp[r * size + c] = idx[c] ** 2 + idx[r] ** 2 <= rsq ? 1 : 0;
  const half = size >> 1;
  const img = { data, width: w, height: h };
  const boxMax = maximumFilter(img, size, size, 0.0);
  const halfSide = Math.floor(size % 2 === 0 ? radius / Math.SQRT2 - 0.5 : radius / Math.SQRT2);
  const side = Math.max(2 * halfSide + 1, 3);
  const inscMax = maximumFilter(img, side, side, 0.0);
  const peak = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const v = data[i];
    if (v === boxMax[i]) peak[i] = 1;
    else if (v === inscMax[i]) {
      // ring candidate: maximum over the circular footprint, with the out-of-image part counted as 0
      const y = (i / w) | 0;
      const x = i - y * w;
      const y0 = y - half;
      const x0 = x - half;
      const dy0 = Math.max(0, y0);
      const dy1 = Math.min(h, y0 + size);
      const dx0 = Math.max(0, x0);
      const dx1 = Math.min(w, x0 + size);
      let m = Number.NEGATIVE_INFINITY;
      for (let yy = dy0; yy < dy1; yy++) {
        for (let xx = dx0; xx < dx1; xx++) {
          if (fp[(yy - y0) * size + (xx - x0)] && data[yy * w + xx] > m) m = data[yy * w + xx];
        }
      }
      const clipped = dy0 > y0 || dy1 < y0 + size || dx0 > x0 || dx1 < x0 + size;
      if (clipped) m = Math.max(m, 0.0);
      if (v === m) peak[i] = 1;
    }
  }
  return peak;
}

// ---------------------------------------------------------------------------------------------------------------
// catalog

export interface DaoOptions {
  threshold: number;
  fwhm: number;
  sharpnessRange?: [number, number] | null;
  roundnessRange?: [number, number] | null;
  /** default 2.5 fwhm */
  minSeparation?: number;
}

export interface DaoTable {
  /** peak pixel of each source */
  xPeak: Int32Array;
  yPeak: Int32Array;
  x_centroid: Float64Array;
  y_centroid: Float64Array;
  sharpness: Float64Array;
  roundness1: Float32Array;
  roundness2: Float64Array;
  peak: Float32Array;
  flux: Float32Array;
  nPixels: number;
}

/** Cut-out of ky x kx pixels centred on (x, y), 0 outside the image (photutils _make_cutouts). */
function cutout(
  src: Float32Array,
  w: number,
  h: number,
  x: number,
  y: number,
  kx: number,
  ky: number,
  out: Float32Array,
) {
  const hx = kx >> 1;
  const hy = ky >> 1;
  for (let r = 0; r < ky; r++) {
    const yy = y + r - hy;
    for (let c = 0; c < kx; c++) {
      const xx = x + c - hx;
      out[r * kx + c] = yy >= 0 && yy < h && xx >= 0 && xx < w ? src[yy * w + xx] : 0;
    }
  }
}

/** Pairwise float32 sum of the sub-block rows [r0, r1) x cols [c0, c1) of a ky x kx cut-out, in C order. */
function blockSumF32(a: Float32Array, kx: number, r0: number, r1: number, c0: number, c1: number, buf: Float32Array) {
  let n = 0;
  for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) buf[n++] = a[r * kx + c];
  return sumF32(buf, 0, n);
}

interface Marginal {
  wt: Float64Array;
  /** 2-D weights (ky x kx) */
  wts: Float64Array;
  size: number;
  sigma: number;
  dxx: Float64Array;
  ks: Float64Array;
  dk: Float64Array;
  wtSum: number;
  kernSum: number;
  kern2Sum: number;
  dkernDxSum: number;
  dkernDx2Sum: number;
  kernDkernDxSum: number;
}

/** _marginal_weights and _marginal_kernel_sums for axis 1 (x) or 0 (y). */
function marginal(k: DaoKernel, axis: 0 | 1): Marginal {
  const { nx, ny } = k;
  const xcen = (nx - 1) >> 1;
  const ycen = (ny - 1) >> 1;
  const xx = Float64Array.from({ length: nx }, (_, i) => xcen - Math.abs(i - xcen) + 1);
  const yy = Float64Array.from({ length: ny }, (_, i) => ycen - Math.abs(i - ycen) + 1);
  const wts = new Float64Array(nx * ny);
  for (let r = 0; r < ny; r++) for (let c = 0; c < nx; c++) wts[r * nx + c] = axis === 0 ? xx[c] : yy[r];
  const size = axis === 0 ? ny : nx;
  const center = axis === 0 ? ycen : xcen;
  const wt = axis === 0 ? yy : xx;
  const sigma = axis === 0 ? k.ySigma : k.xSigma;
  const dxx = Float64Array.from({ length: size }, (_, i) => (axis === 0 ? i - center : center - i));
  const dx = Float64Array.from({ length: size }, (_, i) => center - i);
  // kern_sum_1d = sum(unmasked * wts, axis=1 - axis)
  const ks = new Float64Array(size);
  const row = new Float64Array(Math.max(nx, ny));
  if (axis === 1) {
    // over rows (outer axis): sequential
    for (let c = 0; c < nx; c++) {
      let s = 0;
      for (let r = 0; r < ny; r++) s += k.unmasked[r * nx + c] * wts[r * nx + c];
      ks[c] = s;
    }
  } else {
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) row[c] = k.unmasked[r * nx + c] * wts[r * nx + c];
      ks[r] = sumF64(row, 0, nx);
    }
  }
  const dk = ks.map((v, i) => v * dx[i]);
  const s = (f: (i: number) => number) => sumF64(Float64Array.from({ length: size }, (_, i) => f(i)));
  return {
    wt,
    wts,
    size,
    sigma,
    dxx,
    ks,
    dk,
    wtSum: s((i) => wt[i]),
    kernSum: s((i) => ks[i] * wt[i]),
    kern2Sum: s((i) => ks[i] * ks[i] * wt[i]),
    dkernDxSum: s((i) => dk[i] * wt[i]),
    dkernDx2Sum: s((i) => dk[i] * dk[i] * wt[i]),
    kernDkernDxSum: s((i) => ks[i] * dk[i] * wt[i]),
  };
}

/** daofind_marginal_fit for one cut-out: [d, h]. */
function marginalFit(
  m: Marginal,
  cut: Float32Array,
  nx: number,
  ny: number,
  axis: 0 | 1,
  d1: Float64Array,
): [number, number] {
  const size = m.size;
  // data_sum_1d = sum(cutout * wts, axis=2 - axis)
  if (axis === 1) {
    for (let c = 0; c < nx; c++) {
      let s = 0;
      for (let r = 0; r < ny; r++) s += cut[r * nx + c] * m.wts[r * nx + c];
      d1[c] = s;
    }
  } else {
    const row = new Float64Array(nx);
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) row[c] = cut[r * nx + c] * m.wts[r * nx + c];
      d1[r] = sumF64(row, 0, nx);
    }
  }
  const t = new Float64Array(size);
  const s = (f: (i: number) => number) => {
    for (let i = 0; i < size; i++) t[i] = f(i);
    return sumF64(t, 0, size);
  };
  const dataSum = s((i) => d1[i] * m.wt[i]);
  const dataKernSum = s((i) => d1[i] * m.ks[i] * m.wt[i]);
  const dataDkernDxSum = s((i) => d1[i] * m.dk[i] * m.wt[i]);
  const dataDxSum = s((i) => d1[i] * m.dxx[i] * m.wt[i]);
  // _marginal_lstsq
  const numer = dataKernSum - (dataSum * m.kernSum) / m.wtSum;
  const denom = m.kern2Sum - (m.kernSum * m.kernSum) / m.wtSum;
  const bad = numer <= 0.0 || denom <= 0.0;
  let hx = numer / denom;
  let dx =
    (m.kernDkernDxSum - (dataDkernDxSum - m.dkernDxSum * dataSum)) / ((hx * m.dkernDx2Sum) / (m.sigma * m.sigma));
  const dx2 = dataDxSum / dataSum;
  const hsize = size / 2.0;
  if (Math.abs(dx) > hsize) dx = dataSum === 0.0 ? 0.0 : dx2;
  if (Math.abs(dx) > hsize) dx = 0.0;
  if (bad) {
    hx = Number.NaN;
    dx = Number.NaN;
  }
  return [dx, hx];
}

/**
 * DAOStarFinder(threshold, fwhm, sharpness_range, roundness_range)(data) on float32 data (w x h). Returns the
 * filtered sources in find_peaks order, or null when there are none.
 */
export function daoStarFinder(data: Float32Array, w: number, h: number, opts: DaoOptions): DaoTable | null {
  const k = daoKernel(opts.fwhm);
  const thresholdEff = opts.threshold * k.relErr;
  const conv = convolve({ data, width: w, height: h }, k.data, k.ny, k.nx, 0.0);
  const minSep = opts.minSeparation ?? 2.5 * opts.fwhm;
  const xy = findPeaksCircular(conv, w, h, minSep, thresholdEff);
  if (!xy) return null;
  return daoCatalog(data, conv, w, h, xy, k, opts);
}

/** _DAOStarFinderCatalog(...).apply_all_filters() for peaks (x, y pairs) on data and its convolution. */
export function daoCatalog(
  data: Float32Array,
  conv: Float32Array,
  w: number,
  h: number,
  xy: Int32Array,
  k: DaoKernel,
  opts: DaoOptions,
): DaoTable | null {
  const { nx, ny } = k;
  const cx = (nx - 1) >> 1;
  const cy = (ny - 1) >> 1;
  const npk = xy.length / 2;
  const mx = marginal(k, 1);
  const my = marginal(k, 0);
  const cut = new Float32Array(nx * ny);
  const cc = new Float32Array(nx * ny);
  const buf32 = new Float32Array(nx * ny);
  const buf64 = new Float64Array(nx * ny);
  const d1 = new Float64Array(Math.max(nx, ny));
  const sr = opts.sharpnessRange === undefined ? [0.2, 1.0] : opts.sharpnessRange;
  const rr = opts.roundnessRange === undefined ? [-1.0, 1.0] : opts.roundnessRange;
  const r1lo = rr ? f32(rr[0]) : 0;
  const r1hi = rr ? f32(rr[1]) : 0;
  const keep: number[] = [];
  const cols = { xc: [] as number[], yc: [] as number[], sh: [] as number[], r1: [] as number[], r2: [] as number[] };
  const pk: number[] = [];
  const fl: number[] = [];
  for (let s = 0; s < npk; s++) {
    const x = xy[2 * s];
    const y = xy[2 * s + 1];
    cutout(data, w, h, x, y, nx, ny, cut);
    cutout(conv, w, h, x, y, nx, ny, cc);
    const peak = cut[cy * nx + cx];
    const convPeak = cc[cy * nx + cx];
    // roundness1
    cc[cy * nx + cx] = 0;
    const q1 = blockSumF32(cc, nx, 0, cy + 1, cx + 1, nx, buf32);
    const q2 = blockSumF32(cc, nx, 0, cy, 0, cx + 1, buf32);
    const q3 = blockSumF32(cc, nx, cy, ny, 0, cx, buf32);
    const q4 = blockSumF32(cc, nx, cy + 1, ny, cx, nx, buf32);
    const sum2 = f32(f32(f32(-q1 + q2) - q3) + q4);
    for (let i = 0; i < nx * ny; i++) buf32[i] = Math.abs(cc[i]);
    const sum4 = sumF32(buf32, 0, nx * ny);
    const r1 = f32(f32(2.0 * sum2) / sum4);
    // sharpness
    for (let i = 0; i < nx * ny; i++) buf64[i] = cut[i] * k.mask[i];
    const dataMean = (sumF64(buf64, 0, nx * ny) - peak) / (k.nPixels - 1);
    const sharp = (peak - dataMean) / convPeak;
    const flux = sumF32(cut, 0, nx * ny);
    const [dx, hx] = marginalFit(mx, cut, nx, ny, 1, d1);
    const [dy, hy] = marginalFit(my, cut, nx, ny, 0, d1);
    const xc = x + dx;
    const yc = y + dy;
    const r2 = (2.0 * (hx - hy)) / (hx + hy);
    const finite =
      [xc, yc, hx, hy, sharp, r1, r2, peak].every(Number.isFinite) && (thresholdZero(opts, k) || Number.isFinite(flux));
    if (!finite) continue;
    if (sr && !(sharp >= sr[0] && sharp <= sr[1])) continue;
    if (rr && !(r1 >= r1lo && r1 <= r1hi && r2 >= rr[0] && r2 <= rr[1])) continue;
    keep.push(s);
    cols.xc.push(xc);
    cols.yc.push(yc);
    cols.sh.push(sharp);
    cols.r1.push(r1);
    cols.r2.push(r2);
    pk.push(peak);
    fl.push(flux);
  }
  if (keep.length === 0) return null;
  return {
    xPeak: Int32Array.from(keep, (s) => xy[2 * s]),
    yPeak: Int32Array.from(keep, (s) => xy[2 * s + 1]),
    x_centroid: Float64Array.from(cols.xc),
    y_centroid: Float64Array.from(cols.yc),
    sharpness: Float64Array.from(cols.sh),
    roundness1: Float32Array.from(cols.r1),
    roundness2: Float64Array.from(cols.r2),
    peak: Float32Array.from(pk),
    flux: Float32Array.from(fl),
    nPixels: nx * ny,
  };
}

/** apply_filters skips the flux check when every threshold_eff is 0. */
function thresholdZero(opts: DaoOptions, k: DaoKernel): boolean {
  return opts.threshold * k.relErr === 0;
}
