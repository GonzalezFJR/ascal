/**
 * Association of catalogue stars with detections (port of ascal/match.py).
 */
import type { SkyStars } from "./catalog.ts";
import type { Detections } from "./detect/stars.ts";
import { detectionOrder } from "./detect/stars.ts";
import { type CameraModel, residualNorms } from "./model.ts";
import { KDTree } from "./numeric/kdtree.ts";
import { lstsq } from "./numeric/linalg.ts";
import { median } from "./numeric/pymath.ts";

/**
 * Pairs (i_pred, j_det) such that detection j is the only one within `radius` of prediction i and prediction i is
 * the nearest prediction to detection j (cKDTree queries, as Python).
 */
export function uniqueMutual(
  px: ArrayLike<number>,
  py: ArrayLike<number>,
  dx: ArrayLike<number>,
  dy: ArrayLike<number>,
  radius: number,
): [Int32Array, Int32Array] {
  const np = px.length;
  const nd = dx.length;
  if (np === 0 || nd === 0) return [new Int32Array(0), new Int32Array(0)];
  const tree = new KDTree(interleave(dx, dy), 2);
  const k = nd > 1 ? 2 : 1;
  const q = tree.queryXY(px, py, k);
  const ok = new Uint8Array(np);
  const j0 = new Int32Array(np);
  for (let i = 0; i < np; i++) {
    j0[i] = q.i[i * k];
    ok[i] = q.d[i * k] <= radius && (k === 1 || q.d[i * k + 1] > radius) ? 1 : 0;
  }
  const back = new KDTree(interleave(px, py), 2);
  const bq = back.queryXY(
    Float64Array.from(j0, (j) => dx[j]),
    Float64Array.from(j0, (j) => dy[j]),
    1,
  );
  const ii: number[] = [];
  const jj: number[] = [];
  for (let i = 0; i < np; i++) {
    if (ok[i] && bq.i[i] === i) {
      ii.push(i);
      jj.push(j0[i]);
    }
  }
  return [Int32Array.from(ii), Int32Array.from(jj)];
}

function interleave(x: ArrayLike<number>, y: ArrayLike<number>): Float64Array {
  const out = new Float64Array(2 * x.length);
  for (let i = 0; i < x.length; i++) {
    out[2 * i] = x[i];
    out[2 * i + 1] = y[i];
  }
  return out;
}

/** Photometric zero point of a frame: m_inst = a + m + k (X - 1). */
export interface ZeroPoint {
  a: number;
  k: number;
  sigma: number;
  n: number;
}

export function zpPredict(zp: ZeroPoint, mag: number, airmass: number): number {
  return zp.a + mag + zp.k * (airmass - 1.0);
}

/** zero_point: iterated least squares of m_inst - m on (1, X - 1) with MAD clipping. */
export function zeroPoint(
  mInst: ArrayLike<number>,
  mag: ArrayLike<number>,
  am: ArrayLike<number>,
  clip = 2.5,
  rounds = 4,
): ZeroPoint {
  const n = mInst.length;
  let keep = Array.from({ length: n }, (_, i) => Number.isFinite(mInst[i]));
  let a = 0;
  let k = 0;
  let sigma = 1.0;
  for (let r = 0; r < rounds; r++) {
    const idx = keep.flatMap((v, i) => (v ? [i] : []));
    if (idx.length < 3) break;
    const A = new Float64Array(idx.length * 2);
    const b = new Float64Array(idx.length);
    idx.forEach((i, t) => {
      A[2 * t] = 1;
      A[2 * t + 1] = am[i] - 1.0;
      b[t] = mInst[i] - mag[i];
    });
    [a, k] = lstsq(A, idx.length, 2, b);
    const res = Float64Array.from({ length: n }, (_, i) => mInst[i] - mag[i] - a - k * (am[i] - 1.0));
    const rk = idx.map((i) => res[i]);
    const m = median(rk);
    sigma = 1.4826 * median(rk.map((v) => Math.abs(v - m))) + 1e-3;
    keep = Array.from({ length: n }, (_, i) => Number.isFinite(mInst[i]) && Math.abs(res[i]) < clip * sigma);
  }
  return { a, k, sigma, n: keep.filter(Boolean).length };
}

/** Star-detection associations of one or several frames. */
export class Pairs {
  alt: Float64Array;
  az: Float64Array;
  x: Float64Array;
  y: Float64Array;
  mag: Float64Array;
  hip: Int32Array;
  flux: Float64Array;
  /** frame index of each pair */
  frame: Int32Array;

  constructor(
    alt: Float64Array,
    az: Float64Array,
    x: Float64Array,
    y: Float64Array,
    mag: Float64Array,
    hip: Int32Array,
    flux: Float64Array,
    frame: Int32Array,
  ) {
    this.alt = alt;
    this.az = az;
    this.x = x;
    this.y = y;
    this.mag = mag;
    this.hip = hip;
    this.flux = flux;
    this.frame = frame;
  }

  get length(): number {
    return this.alt.length;
  }

  subset(s: ArrayLike<number>): Pairs {
    const t = (a: Float64Array) => Float64Array.from(s, (i) => a[i]);
    const ti = (a: Int32Array) => Int32Array.from(s, (i) => a[i]);
    return new Pairs(
      t(this.alt),
      t(this.az),
      t(this.x),
      t(this.y),
      t(this.mag),
      ti(this.hip),
      t(this.flux),
      ti(this.frame),
    );
  }

  static empty(): Pairs {
    const e = () => new Float64Array(0);
    return new Pairs(e(), e(), e(), e(), e(), new Int32Array(0), e(), new Int32Array(0));
  }

  static concatenate(parts: Pairs[]): Pairs {
    const ps = parts.filter((p) => p.length);
    if (!ps.length) return Pairs.empty();
    const cat = <T extends Float64Array | Int32Array>(key: keyof Pairs, C: { new (n: number): T }): T => {
      const out = new C(ps.reduce((s, p) => s + p.length, 0));
      let o = 0;
      for (const p of ps) {
        out.set(p[key] as T, o);
        o += p.length;
      }
      return out;
    };
    return new Pairs(
      cat("alt", Float64Array),
      cat("az", Float64Array),
      cat("x", Float64Array),
      cat("y", Float64Array),
      cat("mag", Float64Array),
      cat("hip", Int32Array),
      cat("flux", Float64Array),
      cat("frame", Int32Array),
    );
  }

  residuals(model: CameraModel): Float64Array {
    return residualNorms(model, this.alt, this.az, this.x, this.y);
  }
}

/** -2.5 log10(max(flux, 1e-3)) (Detections.instrumental_mag). */
export function instrumentalMag(flux: number): number {
  return -2.5 * Math.log10(Math.max(flux, 1e-3));
}

export interface AssociateOptions {
  radius: number;
  nBrightest?: number | null;
  zp?: ZeroPoint | null;
  magTolerance?: number;
  lowAltTolerance?: number;
  lowAltDeg?: number;
  frameIndex?: number;
}

/**
 * associate: stars projected with `model` paired with detections (unique and mutual within `radius`), optionally
 * gated by a photometric zero point.
 */
export function associate(model: CameraModel, stars: SkyStars, det: Detections, opts: AssociateOptions): Pairs {
  const [x, y] = model.project(stars.alt, stars.az);
  const idx: number[] = [];
  for (let i = 0; i < x.length; i++) {
    const ok =
      Number.isFinite(x[i]) &&
      Number.isFinite(y[i]) &&
      x[i] >= 0 &&
      x[i] < model.width &&
      y[i] >= 0 &&
      y[i] < model.height &&
      (stars.inFrame === null || stars.inFrame[i] !== 0);
    if (ok) idx.push(i);
  }
  const nb = opts.nBrightest;
  const sel = nb ? detectionOrder(det).subarray(0, nb) : Int32Array.from({ length: det.x.length }, (_, i) => i);
  const [i, j] = uniqueMutual(
    Float64Array.from(idx, (s) => x[s]),
    Float64Array.from(idx, (s) => y[s]),
    Float64Array.from(sel, (s) => det.x[s]),
    Float64Array.from(sel, (s) => det.y[s]),
    opts.radius,
  );
  let si = Array.from(i, (v) => idx[v]);
  let dj = Array.from(j, (v) => sel[v]);
  const zp = opts.zp;
  if (zp && si.length) {
    const magTol = opts.magTolerance ?? 0.8;
    const lowTol = opts.lowAltTolerance ?? 1.2;
    const lowDeg = opts.lowAltDeg ?? 15.0;
    const good = si.map((s, t) => {
      const dm = instrumentalMag(det.flux[dj[t]]) - zpPredict(zp, stars.mag[s], stars.airmass[s]);
      return Math.abs(dm) <= (stars.alt[s] < lowDeg ? lowTol : magTol);
    });
    si = si.filter((_, t) => good[t]);
    dj = dj.filter((_, t) => good[t]);
  }
  const f = opts.frameIndex ?? 0;
  return new Pairs(
    Float64Array.from(si, (s) => stars.alt[s]),
    Float64Array.from(si, (s) => stars.az[s]),
    Float64Array.from(dj, (d) => det.x[d]),
    Float64Array.from(dj, (d) => det.y[d]),
    Float64Array.from(si, (s) => stars.mag[s]),
    Int32Array.from(si, (s) => stars.hip[s]),
    Float64Array.from(dj, (d) => det.flux[d]),
    new Int32Array(si.length).fill(f),
  );
}

/** frame_zero_point: zero point from the bright, high stars with a detection within `radius` of the prediction. */
export function frameZeroPoint(
  model: CameraModel,
  stars: SkyStars,
  det: Detections,
  minAlt = 30.0,
  maxMag = 4.5,
  radius = 12.0,
): ZeroPoint | null {
  const [x, y] = model.project(stars.alt, stars.az);
  const s: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (
      Number.isFinite(x[i]) &&
      Number.isFinite(y[i]) &&
      stars.alt[i] >= minAlt &&
      stars.mag[i] <= maxMag &&
      (stars.inFrame === null || stars.inFrame[i] !== 0)
    )
      s.push(i);
  }
  if (s.length < 5 || det.x.length === 0) return null;
  const tree = new KDTree(interleave(det.x, det.y), 2);
  const q = tree.queryXY(
    Float64Array.from(s, (i) => x[i]),
    Float64Array.from(s, (i) => y[i]),
    1,
  );
  const ok = s.map((_, t) => q.d[t] <= radius);
  if (ok.filter(Boolean).length < 5) return null;
  const sel = s.flatMap((i, t) => (ok[t] ? [[i, q.i[t]]] : []));
  return zeroPoint(
    sel.map(([, j]) => instrumentalMag(det.flux[j])),
    sel.map(([i]) => stars.mag[i]),
    sel.map(([i]) => stars.airmass[i]),
  );
}
