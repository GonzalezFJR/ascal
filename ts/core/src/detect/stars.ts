/**
 * ascal.detect star detection: detect_stars (Background2D + DAOStarFinder), its tiled variant, estimate_fwhm and
 * detection_fwhm, with the reference's arithmetic (float32 where numpy keeps float32, NEP 50 casts of Python
 * floats compared with float32 values).
 */
import * as config from "../config.ts";
import { exp } from "../numeric/libm.ts";
import { curveFit } from "../numeric/lm.ts";
import { argsortDesc, clip, linspace, median, pyRound, rint } from "../numeric/pymath.ts";
import { medianOfF32 } from "../numeric/stats.ts";
import { background2D, backgroundImage } from "./background.ts";
import { daoStarFinder } from "./daofind.ts";
import { type Disc, discMask } from "./disc.ts";

const f32 = Math.fround;

/** Detection kernel: FWHM_FACTOR x the measured FWHM, within [DEFAULT_FWHM, FWHM_MAX]. */
export const DEFAULT_FWHM = 4.0;
export const FWHM_FACTOR = 1.3;
export const FWHM_MAX = 12.0;

export interface Detections {
  x: Float64Array;
  y: Float64Array;
  flux: Float64Array;
  peak: Float64Array;
  background: number;
  noise: number;
}

export interface DetectOptions {
  /** detection mask (non-zero = inside), width x height; null = everywhere */
  mask?: Uint8Array | null;
  fwhm?: number;
  thresholdSigma?: number;
  boxSize?: number;
  sharpness?: [number, number];
  roundness?: [number, number];
  tiles?: number;
  overlap?: number;
}

const empty = (background = 0, noise = 0): Detections => {
  const e = new Float64Array(0);
  return { x: e, y: e, flux: e, peak: e, background, noise };
};

/** Indices by decreasing flux (Detections.order, np.argsort(-flux)). */
export function detectionOrder(d: Detections): Int32Array {
  return argsortDesc(d.flux);
}

/** detect_stars(gray, mask, fwhm, threshold_sigma, box_size, sharpness, roundness, tiles, overlap). */
export function detectStars(gray: Float32Array, w: number, h: number, opts: DetectOptions = {}): Detections {
  const tiles = opts.tiles ?? 1;
  if (tiles > 1) return detectTiled(gray, w, h, opts);
  const fwhm = opts.fwhm ?? 4.0;
  const thresholdSigma = opts.thresholdSigma ?? 4.0;
  const boxSize = opts.boxSize ?? 128;
  const data = gray.slice();
  const n = w * h;
  const inside = new Uint8Array(n);
  if (opts.mask) for (let i = 0; i < n; i++) inside[i] = opts.mask[i] > 0 ? 1 : 0;
  else inside.fill(1);
  const outside = inside.map((v) => 1 - v);
  const bkg = background2D(data, w, h, boxSize, outside);
  const bg = backgroundImage(bkg);
  for (let i = 0; i < n; i++) data[i] = f32(data[i] - bg[i]);
  let noise = bkg.backgroundRmsMedian;
  let anyInside = false;
  for (let i = 0; i < n; i++) {
    if (inside[i]) {
      anyInside = true;
      break;
    }
  }
  if (config.get("noise") === "mad" && anyInside) {
    // Background2D's rms includes the large-scale gradient inside each box: use the residual
    let m = 0;
    for (let i = 0; i < n; i++) if (inside[i] && Number.isFinite(data[i])) m++;
    const r = new Float32Array(m);
    for (let i = 0, k = 0; i < n; i++) if (inside[i] && Number.isFinite(data[i])) r[k++] = data[i];
    if (m) {
      const med = medianOfF32(r);
      for (let i = 0; i < m; i++) r[i] = Math.abs(f32(r[i] - med));
      noise = Math.max(1.4826 * medianOfF32(r), 1e-3);
    } else noise = Math.max(noise, 1e-3);
  }
  let background = 0.0;
  if (anyInside) {
    let m = 0;
    for (let i = 0; i < n; i++) if (inside[i]) m++;
    const v = new Float32Array(m);
    for (let i = 0, k = 0; i < n; i++) if (inside[i]) v[k++] = bg[i];
    background = medianOfF32(v);
  }
  for (let i = 0; i < n; i++) if (!inside[i]) data[i] = 0.0;
  const t = daoStarFinder(data, w, h, {
    fwhm,
    threshold: thresholdSigma * Math.max(noise, 1e-3),
    sharpnessRange: opts.sharpness ?? [0.2, 1.0],
    roundnessRange: opts.roundness ?? [-0.7, 0.7],
  });
  if (!t) return empty(background, noise);
  return {
    x: t.x_centroid,
    y: t.y_centroid,
    flux: Float64Array.from(t.flux),
    peak: Float64Array.from(t.peak),
    background,
    noise,
  };
}

/** One tile of _detect_tiled: the sub-image, its mask and where its core lies in the frame. */
export interface TileJob {
  sub: Float32Array;
  width: number;
  height: number;
  mask: Uint8Array | null;
  x0: number;
  y0: number;
  /** core: [ax, bx) x [ay, by) in frame pixels */
  core: [number, number, number, number];
}

/** The tiles of _detect_tiled (tiles x tiles pieces with `overlap` px), skipping tiles without mask pixels. */
export function tileJobs(gray: Float32Array, w: number, h: number, opts: DetectOptions): TileJob[] {
  const tiles = opts.tiles ?? 1;
  const overlap = opts.overlap ?? 96;
  const xs = Array.from(linspace(0, w, tiles + 1), Math.trunc);
  const ys = Array.from(linspace(0, h, tiles + 1), Math.trunc);
  const jobs: TileJob[] = [];
  for (let j = 0; j < tiles; j++) {
    for (let i = 0; i < tiles; i++) {
      const x0 = Math.max(0, xs[i] - overlap);
      const x1 = Math.min(w, xs[i + 1] + overlap);
      const y0 = Math.max(0, ys[j] - overlap);
      const y1 = Math.min(h, ys[j + 1] + overlap);
      const tw = x1 - x0;
      const th = y1 - y0;
      let subMask: Uint8Array | null = null;
      if (opts.mask) {
        subMask = new Uint8Array(tw * th);
        let any = false;
        for (let y = 0; y < th; y++) {
          for (let x = 0; x < tw; x++) {
            const v = opts.mask[(y0 + y) * w + x0 + x];
            subMask[y * tw + x] = v;
            if (v) any = true;
          }
        }
        if (!any) continue;
      }
      const sub = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) sub.set(gray.subarray((y0 + y) * w + x0, (y0 + y) * w + x1), y * tw);
      jobs.push({ sub, width: tw, height: th, mask: subMask, x0, y0, core: [xs[i], xs[i + 1], ys[j], ys[j + 1]] });
    }
  }
  return jobs;
}

/** The detection options of one tile (the frame's options with the tile's mask and no further tiling). */
export function tileOptions(opts: DetectOptions, job: TileJob): DetectOptions {
  return { ...opts, mask: job.mask, tiles: 1 };
}

/**
 * The merge of _detect_tiled: each tile keeps the sources whose frame position falls in its core; background and noise
 * are the medians over the tiles with detections.
 */
export function mergeTiles(jobs: TileJob[], results: Detections[]): Detections {
  const parts: Detections[] = [];
  jobs.forEach((job, t) => {
    const d = results[t];
    if (d.x.length === 0) return;
    const [ax, bx, ay, by] = job.core;
    const keep: number[] = [];
    for (let k = 0; k < d.x.length; k++) {
      const gx = d.x[k] + job.x0;
      const gy = d.y[k] + job.y0;
      if (gx >= ax && gx < bx && gy >= ay && gy < by) keep.push(k);
    }
    parts.push({
      x: Float64Array.from(keep, (k) => d.x[k] + job.x0),
      y: Float64Array.from(keep, (k) => d.y[k] + job.y0),
      flux: Float64Array.from(keep, (k) => d.flux[k]),
      peak: Float64Array.from(keep, (k) => d.peak[k]),
      background: d.background,
      noise: d.noise,
    });
  });
  if (!parts.length) return empty();
  const cat = (key: "x" | "y" | "flux" | "peak") => {
    const out = new Float64Array(parts.reduce((s, p) => s + p[key].length, 0));
    let o = 0;
    for (const p of parts) {
      out.set(p[key], o);
      o += p[key].length;
    }
    return out;
  };
  return {
    x: cat("x"),
    y: cat("y"),
    flux: cat("flux"),
    peak: cat("peak"),
    background: median(parts.map((p) => p.background)),
    noise: median(parts.map((p) => p.noise)),
  };
}

/**
 * _detect_tiled: tiles x tiles overlapping pieces (overlap px), each detected alone; a source belongs to the tile
 * whose core contains it. Background and noise are the medians over the tiles with detections.
 */
export function detectTiled(gray: Float32Array, w: number, h: number, opts: DetectOptions): Detections {
  const jobs = tileJobs(gray, w, h, opts);
  return mergeTiles(
    jobs,
    jobs.map((j) => detectStars(j.sub, j.width, j.height, tileOptions(opts, j))),
  );
}

/**
 * _detect_tiled with the tiles detected by `run` (for example in parallel workers, as Python's process pool does),
 * at most `concurrency` at a time. Same result as detectTiled.
 */
export async function detectTiledAsync(
  gray: Float32Array,
  w: number,
  h: number,
  opts: DetectOptions,
  run: (job: TileJob, opts: DetectOptions) => Promise<Detections>,
  concurrency = 3,
): Promise<Detections> {
  const jobs = tileJobs(gray, w, h, opts);
  const results: Detections[] = new Array(jobs.length);
  let next = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const t = next++;
      results[t] = await run(jobs[t], tileOptions(opts, jobs[t]));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length)) }, lane));
  return mergeTiles(jobs, results);
}

/** Python slice [start:stop] on a length-n axis: the [begin, end) actually taken. */
function pySlice(start: number, stop: number, n: number): [number, number] {
  const norm = (v: number) => (v < 0 ? Math.max(0, v + n) : Math.min(v, n));
  const b = norm(start);
  return [b, Math.max(b, norm(stop))];
}

/**
 * estimate_fwhm(gray, disc, n_stars, half): median FWHM of unsaturated stars from circular Gaussian fits in the
 * central square of the disc; [NaN, 0] when nothing could be fitted.
 */
export function estimateFwhm(
  gray: Float32Array,
  w: number,
  h: number,
  disc: Disc,
  nStars = 200,
  half = 8,
): [number, number] {
  const [cx, cy, r] = disc;
  const s = Math.trunc(0.6 * r);
  const x0 = Math.max(0, Math.trunc(cx) - s);
  const y0 = Math.max(0, Math.trunc(cy) - s);
  const [ya, yb] = pySlice(y0, Math.trunc(cy) + s, h);
  const [xa, xb] = pySlice(x0, Math.trunc(cx) + s, w);
  const sw = xb - xa;
  const sh = yb - ya;
  const sub = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) sub.set(gray.subarray((ya + y) * w + xa, (ya + y) * w + xb), y * sw);
  const mask = discMask(sw, sh, cx - x0, cy - y0, r, 0.02 * r);
  const det = detectStars(sub, sw, sh, {
    mask,
    fwhm: 6.0,
    thresholdSigma: 5.0,
    sharpness: [0.0, 2.0],
    roundness: [-2.0, 2.0],
    boxSize: Math.min(128, Math.max(16, Math.floor(Math.min(sh, sw) / 4))),
  });
  let gmax = Number.NEGATIVE_INFINITY;
  for (const v of gray) if (v > gmax || Number.isNaN(v)) gmax = v;
  // c.max() >= saturation: a float32 scalar against a Python float, compared in float32 (NEP 50)
  const saturation = f32(0.97 * gmax);
  const side = 2 * half + 1;
  const np = side * side;
  const model = gaussModel(half);
  const fwhm: number[] = [];
  const c = new Float32Array(np);
  for (const i of detectionOrder(det)) {
    const xi = rint(det.x[i]);
    const yi = rint(det.y[i]);
    const [r0, r1] = pySlice(yi - half, yi + half + 1, sh);
    const [c0, c1] = pySlice(xi - half, xi + half + 1, sw);
    if (r1 - r0 !== side || c1 - c0 !== side) continue;
    let cmax = Number.NEGATIVE_INFINITY;
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const v = sub[(r0 + y) * sw + c0 + x];
        c[y * side + x] = v;
        if (v > cmax || Number.isNaN(v)) cmax = v;
      }
    }
    if (cmax >= saturation) continue;
    const edge: number[] = [];
    for (let x = 0; x < side; x++) edge.push(c[x]);
    for (let x = 0; x < side; x++) edge.push(c[(side - 1) * side + x]);
    for (let y = 0; y < side; y++) edge.push(c[y * side]);
    for (let y = 0; y < side; y++) edge.push(c[y * side + side - 1]);
    const b0 = medianOfF32(edge);
    const fit = curveFit(model, c, [f32(cmax - b0), 0.0, 0.0, 1.5, b0], 400);
    if (!fit) continue;
    const p = fit.popt;
    if (p[0] > 0 && 0.4 < Math.abs(p[3]) && Math.abs(p[3]) < half / 2 && Math.hypot(p[1], p[2]) < 2)
      fwhm.push(2.3548 * Math.abs(p[3]));
    if (fwhm.length >= nStars) break;
  }
  return fwhm.length ? [median(fwhm), fwhm.length] : [Number.NaN, 0];
}

/**
 * The circular Gaussian plus constant of estimate_fwhm on the (2 half + 1)^2 grid, p = [a, xc, yc, sigma, b]:
 * a * exp(-((x - xc)^2 + (y - yc)^2) / (2 sigma sigma)) + b, with glibc's exp as np.exp.
 */
export function gaussModel(half: number): (p: Float64Array) => Float64Array {
  const side = 2 * half + 1;
  const np = side * side;
  const xx = new Float64Array(np);
  const yy = new Float64Array(np);
  for (let i = 0; i < np; i++) {
    yy[i] = Math.floor(i / side) - half;
    xx[i] = (i % side) - half;
  }
  return (p) => {
    const [a, xc, yc, sigma, b] = p;
    const d = 2 * sigma * sigma;
    const out = new Float64Array(np);
    for (let i = 0; i < np; i++) {
      const dx = xx[i] - xc;
      const dy = yy[i] - yc;
      out[i] = a * exp(-(dx * dx + dy * dy) / d) + b;
    }
    return out;
  };
}

/** detection_fwhm: DAOStarFinder kernel FWHM for stars of the measured FWHM. */
export function detectionFwhm(measured: number): number {
  if (!Number.isFinite(measured)) return DEFAULT_FWHM;
  return pyRound(clip(FWHM_FACTOR * measured, DEFAULT_FWHM, FWHM_MAX), 2);
}
