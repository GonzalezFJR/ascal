/**
 * The scipy.ndimage 1.17 operations that photutils uses, on 2-D row-major images, with scipy's arithmetic:
 * - convolve (NI_Correlate: taps in C order of the flipped kernel, |w| <= DBL_EPSILON skipped, float64
 *   accumulation, output cast to float32), mode "constant";
 * - maximum_filter with a full box, mode "constant";
 * - generic_filter(np.nanmedian, size=(3, 3), mode="constant", cval=NaN), output cast to float32;
 * - zoom(order=3, mode="reflect", grid_mode=True) with its B-spline prefilter (ni_splines.c, ni_interpolation.c).
 */
import { nanmedianF64 } from "./stats.ts";

const DBL_EPSILON = 2.220446049250313e-16;
const f32 = Math.fround;

export interface Image {
  data: Float32Array | Float64Array;
  width: number;
  height: number;
}

/**
 * scipy.ndimage.convolve(input, weights, mode="constant", cval) for an odd-sized kernel (kh x kw, row-major),
 * output float32. Optional `rows` restricts the output to rows [r0, r1) (for tiling); the result has full width.
 */
export function convolve(
  img: Image,
  kernel: ArrayLike<number>,
  kh: number,
  kw: number,
  cval = 0.0,
  rows: [number, number] = [0, img.height],
): Float32Array {
  if (kh % 2 !== 1 || kw % 2 !== 1) throw new Error("convolve: odd kernel sizes only");
  const { data, width: w, height: h } = img;
  // convolution = correlation with the flipped kernel; origins stay 0 for odd sizes
  const taps: { dy: number; dx: number; w: number }[] = [];
  for (let i = 0; i < kh; i++) {
    for (let j = 0; j < kw; j++) {
      const wt = kernel[(kh - 1 - i) * kw + (kw - 1 - j)];
      if (Math.abs(wt) > DBL_EPSILON) taps.push({ dy: i - (kh >> 1), dx: j - (kw >> 1), w: wt });
    }
  }
  const nt = taps.length;
  const tdy = Int32Array.from(taps, (t) => t.dy);
  const tdx = Int32Array.from(taps, (t) => t.dx);
  const tw = Float64Array.from(taps, (t) => t.w);
  const [r0, r1] = rows;
  const out = new Float32Array((r1 - r0) * w);
  // Each output row accumulates the taps one after another over the whole row: every pixel adds its taps in the
  // same (C) order as NI_Correlate, so the float64 sums are the same. With cval = 0 the taps outside the image add
  // +-0, which leaves the sum unchanged, so they are skipped; another cval is added explicitly.
  const acc = new Float64Array(w);
  for (let y = r0; y < r1; y++) {
    acc.fill(0);
    for (let t = 0; t < nt; t++) {
      const yy = y + tdy[t];
      const dx = tdx[t];
      const wt = tw[t];
      const xa = Math.max(0, -dx);
      const xb = Math.min(w, w - dx);
      if (yy < 0 || yy >= h) {
        if (cval !== 0) for (let x = 0; x < w; x++) acc[x] += cval * wt;
        continue;
      }
      if (cval !== 0) {
        for (let x = 0; x < xa; x++) acc[x] += cval * wt;
        for (let x = xb; x < w; x++) acc[x] += cval * wt;
      }
      const o = yy * w + dx;
      for (let x = xa; x < xb; x++) acc[x] += data[o + x] * wt;
    }
    out.set(acc, (y - r0) * w);
  }
  return out;
}

/** Sliding maximum along a line of n samples with stride, window [i - before, i + after], constant cval. */
function maxLine(
  src: ArrayLike<number>,
  dst: Float32Array | Float64Array,
  off: number,
  stride: number,
  n: number,
  before: number,
  after: number,
  cval: number,
  scratch: MaxScratch,
): void {
  const k = before + after + 1;
  const m = n + k - 1;
  const { p, g, hh } = scratch.get(m);
  let nan = Number.isNaN(cval);
  for (let j = 0; j < m; j++) {
    const i = j - before;
    const v = i < 0 || i >= n ? cval : src[off + i * stride];
    if (Number.isNaN(v)) nan = true;
    p[j] = v;
  }
  if (nan) {
    // NaN: the plain scan (any NaN in the window gives NaN)
    for (let i = 0; i < n; i++) {
      let mx = Number.NEGATIVE_INFINITY;
      for (let j = i; j < i + k; j++) {
        const v = p[j];
        if (v > mx || Number.isNaN(v)) mx = v;
        if (Number.isNaN(mx)) break;
      }
      dst[off + i * stride] = mx;
    }
    return;
  }
  // van Herk / Gil-Werman: prefix maxima g and suffix maxima hh inside blocks of k samples
  for (let b0 = 0; b0 < m; b0 += k) {
    const b1 = Math.min(b0 + k, m);
    g[b0] = p[b0];
    for (let j = b0 + 1; j < b1; j++) g[j] = p[j] > g[j - 1] ? p[j] : g[j - 1];
    hh[b1 - 1] = p[b1 - 1];
    for (let j = b1 - 2; j >= b0; j--) hh[j] = p[j] > hh[j + 1] ? p[j] : hh[j + 1];
  }
  for (let i = 0; i < n; i++) {
    const a = hh[i];
    const b = g[i + k - 1];
    dst[off + i * stride] = a > b ? a : b;
  }
}

/**
 * The column pass of maxLine for all columns at once, without NaN: van Herk / Gil-Werman along y, processed in
 * vertical strips so that the rows are read contiguously (the strided column scan is cache-hostile on large frames).
 */
function maxColumns(
  src: ArrayLike<number>,
  dst: Float32Array | Float64Array,
  w: number,
  h: number,
  before: number,
  after: number,
  cval: number,
): void {
  const k = before + after + 1;
  const m = h + k - 1; // padded rows: j = y + before
  const SW = Math.min(w, 256);
  const g = new Float64Array(m * SW);
  const hh = new Float64Array(m * SW);
  for (let x0 = 0; x0 < w; x0 += SW) {
    const sw = Math.min(SW, w - x0);
    const row = (j: number, out: Float64Array, o: number) => {
      const y = j - before;
      if (y < 0 || y >= h) out.fill(cval, o, o + sw);
      else for (let x = 0; x < sw; x++) out[o + x] = src[y * w + x0 + x];
    };
    for (let b0 = 0; b0 < m; b0 += k) {
      const b1 = Math.min(b0 + k, m);
      // prefix maxima downwards
      row(b0, g, b0 * SW);
      for (let j = b0 + 1; j < b1; j++) {
        row(j, g, j * SW);
        const o = j * SW;
        const p = o - SW;
        for (let x = 0; x < sw; x++) if (!(g[o + x] > g[p + x])) g[o + x] = g[p + x];
      }
      // suffix maxima upwards
      row(b1 - 1, hh, (b1 - 1) * SW);
      for (let j = b1 - 2; j >= b0; j--) {
        row(j, hh, j * SW);
        const o = j * SW;
        const p = o + SW;
        for (let x = 0; x < sw; x++) if (!(hh[o + x] > hh[p + x])) hh[o + x] = hh[p + x];
      }
    }
    for (let y = 0; y < h; y++) {
      const a = y * SW;
      const b = (y + k - 1) * SW;
      for (let x = 0; x < sw; x++) dst[y * w + x0 + x] = hh[a + x] > g[b + x] ? hh[a + x] : g[b + x];
    }
  }
}

class MaxScratch {
  p = new Float64Array(0);
  g = new Float64Array(0);
  hh = new Float64Array(0);
  get(m: number) {
    if (this.p.length < m) {
      this.p = new Float64Array(m);
      this.g = new Float64Array(m);
      this.hh = new Float64Array(m);
    }
    return this;
  }
}

/**
 * scipy.ndimage.maximum_filter(input, size=(sy, sx), mode="constant", cval) (separable, as scipy does for a full
 * box). Output has the input's precision (float32 for Float32Array input).
 */
export function maximumFilter(img: Image, sy: number, sx: number, cval = 0.0): Float32Array | Float64Array {
  const { data, width: w, height: h } = img;
  const make = (n: number) => (data instanceof Float32Array ? new Float32Array(n) : new Float64Array(n));
  // origin 0: the window is [i - size//2, i - size//2 + size - 1]
  const tmp = make(w * h);
  // scipy filters the axes in order: axis 0 (columns) first, then axis 1 (rows)
  const sc = new MaxScratch();
  let nan = Number.isNaN(cval);
  for (let i = 0; !nan && i < data.length; i++) if (Number.isNaN(data[i])) nan = true;
  if (nan) for (let x = 0; x < w; x++) maxLine(data, tmp, x, w, h, sy >> 1, sy - 1 - (sy >> 1), cval, sc);
  else maxColumns(data, tmp, w, h, sy >> 1, sy - 1 - (sy >> 1), cval);
  const out = make(w * h);
  for (let y = 0; y < h; y++) maxLine(tmp, out, y * w, 1, w, sx >> 1, sx - 1 - (sx >> 1), cval, sc);
  return out;
}

/**
 * generic_filter(data, np.nanmedian, size=(3, 3), mode="constant", cval=NaN) on a float32 mesh: the footprint
 * values are passed to nanmedian as float64; the result is stored as float32 (the input dtype).
 */
export function nanmedianFilter3x3(mesh: Float32Array, ny: number, nx: number): Float32Array {
  const out = new Float32Array(ny * nx);
  const buf = new Float64Array(9);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          buf[k++] = yy < 0 || yy >= ny || xx < 0 || xx >= nx ? Number.NaN : mesh[yy * nx + xx];
        }
      }
      out[y * nx + x] = nanmedianF64(buf);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// B-spline prefilter and zoom (order 3, mode "reflect")

const POLE3 = -0.2679491924311227; // scipy: -0.267949192431122706472553658494127633 (same double)

/** apply_filter for order 3 and mode reflect on one line (in place). */
function splineFilterLineReflect(c: Float64Array, n: number): void {
  if (n <= 1) return;
  const z = POLE3;
  const gain = (1.0 - z) * (1.0 - 1.0 / z);
  for (let i = 0; i < n; i++) c[i] *= gain;
  // _init_causal_reflect
  let zi = z;
  const zn = z ** n;
  const c0 = c[0];
  c[0] = c[0] + zn * c[n - 1];
  for (let i = 1; i < n; i++) {
    c[0] += zi * (c[i] + zn * c[n - 1 - i]);
    zi *= z;
  }
  c[0] *= z / (1 - zn * zn);
  c[0] += c0;
  for (let i = 1; i < n; i++) c[i] += z * c[i - 1];
  // _init_anticausal_reflect
  c[n - 1] *= z / (z - 1);
  for (let i = n - 2; i >= 0; i--) c[i] = z * (c[i + 1] - c[i]);
}

/** spline_filter(input, order=3, output=float64, mode="reflect"): axis 0 then axis 1. */
export function splineFilterReflect(mesh: ArrayLike<number>, ny: number, nx: number): Float64Array {
  const c = Float64Array.from(mesh);
  const line = new Float64Array(Math.max(nx, ny));
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) line[y] = c[y * nx + x];
    splineFilterLineReflect(line, ny);
    for (let y = 0; y < ny; y++) c[y * nx + x] = line[y];
  }
  for (let y = 0; y < ny; y++) {
    const row = c.subarray(y * nx, (y + 1) * nx);
    line.set(row);
    splineFilterLineReflect(line, nx);
    row.set(line.subarray(0, nx));
  }
  return c;
}

/** map_coordinate(in, len, NI_EXTEND_REFLECT) for coordinates outside [0, len - 1]. */
function mapReflect(x: number, len: number): number {
  if (x < 0) {
    if (len <= 1) return 0;
    const sz2 = 2 * len;
    if (x < -sz2) x = sz2 * Math.trunc(-x / sz2) + x;
    return x < -len ? x + sz2 : (x > -1e-15 ? 1e-15 : -x) - 1;
  }
  if (x > len - 1) {
    if (len <= 1) return 0;
    const sz2 = 2 * len;
    x -= sz2 * Math.trunc(x / sz2);
    if (x >= len) x = sz2 - x - 1;
  }
  return x;
}

/** get_spline_interpolation_weights(x, 3) */
function cubicWeights(x: number, w: Float64Array, o: number): void {
  x -= Math.floor(x);
  const y = x;
  const z = 1.0 - x;
  w[o + 1] = (y * y * (y - 2.0) * 3.0 + 4.0) / 6.0;
  w[o + 2] = (z * z * (z - 2.0) * 3.0 + 4.0) / 6.0;
  w[o] = (z * z * z) / 6.0;
  w[o + 3] = 1.0 - w[o] - w[o + 1] - w[o + 2];
}

/** Per output index along one axis: the 4 input indices (reflected) and the 4 spline weights. */
function axisTaps(nOut: number, nIn: number, zoom: number): { idx: Int32Array; w: Float64Array } {
  const idx = new Int32Array(nOut * 4);
  const w = new Float64Array(nOut * 4);
  for (let k = 0; k < nOut; k++) {
    let cc = k;
    cc += 0.5;
    cc *= zoom;
    cc -= 0.5;
    cc = mapReflect(cc, nIn);
    // cc > -1 always holds for reflect
    const start = Math.floor(cc) - 1;
    for (let h = 0; h < 4; h++) {
      let i = start + h;
      if (start < 0 || start + 3 >= nIn) i = mapReflect(i, nIn);
      idx[k * 4 + h] = i;
    }
    cubicWeights(cc, w, k * 4);
  }
  return { idx, w };
}

/**
 * photutils' _BkgZoomInterpolator(order=3, mode="reflect", clip=True) on a float32 mesh (ny x nx) with box size
 * (by, bx): scipy.ndimage.zoom(mesh, (by, bx), grid_mode=True) cropped to (height, width) and clipped to the mesh
 * range. Rows [r0, r1) only, if given. Output float32.
 */
export function zoomMesh(
  mesh: Float32Array,
  ny: number,
  nx: number,
  by: number,
  bx: number,
  height: number,
  width: number,
  rows: [number, number] = [0, height],
): Float32Array {
  const [r0, r1] = rows;
  const out = new Float32Array((r1 - r0) * width);
  let mn = Infinity;
  let mx = -Infinity;
  for (let i = 0; i < mesh.length; i++) {
    if (mesh[i] < mn) mn = mesh[i];
    if (mesh[i] > mx) mx = mesh[i];
  }
  if (mx - mn === 0) {
    out.fill(mn);
    return out;
  }
  const coef = splineFilterReflect(mesh, ny, nx);
  // output shape int(round(ny * by)); zoom factor = ny / (ny * by)
  const oy = Math.round(ny * by);
  const ox = Math.round(nx * bx);
  const ty = axisTaps(Math.min(oy, height), ny, oy !== 0 ? ny / oy : 1);
  const tx = axisTaps(Math.min(ox, width), nx, ox !== 0 ? nx / ox : 1);
  const lo = f32(mn);
  const hi = f32(mx);
  for (let y = r0; y < r1; y++) {
    for (let x = 0; x < width; x++) {
      let t = 0.0;
      for (let a = 0; a < 4; a++) {
        const row = ty.idx[y * 4 + a] * nx;
        const wy = ty.w[y * 4 + a];
        for (let b = 0; b < 4; b++) {
          let coeff = coef[row + tx.idx[x * 4 + b]];
          coeff *= wy;
          coeff *= tx.w[x * 4 + b];
          t += coeff;
        }
      }
      // cast to float32, then np.clip(result, min, max)
      let v = f32(t);
      if (v < lo) v = lo;
      else if (v > hi) v = hi;
      out[(y - r0) * width + x] = v;
    }
  }
  return out;
}
