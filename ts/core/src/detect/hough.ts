/**
 * ascal.config.robust_disc_candidates (Hough circles on a downsampled, log-stretched frame, ranked by the contrast
 * across the circle) and ascal.fast.disc_hypotheses.
 *
 * dtypes follow the reference: np.percentile of the float32 frame is float64 (numpy 2.5), so the stretch runs in
 * float64 with glibc's log1p; the circles are np.float32, so NEP 50 casts the Python floats they are compared with
 * (and multiplied by) to float32.
 */
import { gaussianBlurU8 } from "../cv/gauss.ts";
import { houghCircles } from "../cv/hough.ts";
import { resizeAreaF32 } from "../cv/resize.ts";
import { hypot, log1p } from "../numeric/libm.ts";
import { median, rint } from "../numeric/pymath.ts";
import { percentileF32 } from "../numeric/stats.ts";
import type { Disc } from "./disc.ts";

const f32 = Math.fround;

/** The 8-bit, blurred, log-stretched copy HoughCircles runs on, and the float64 stretch it comes from. */
export function houghInput(
  gray: Float32Array,
  w: number,
  h: number,
): { s8: Uint8Array; s: Float64Array; sw: number; sh: number; scale: number } {
  const scale = Math.max(1, rint(Math.min(h, w) / 480));
  const sw = Math.floor(w / scale);
  const sh = Math.floor(h / scale);
  const small = scale === 1 && sw === w && sh === h ? gray : resizeAreaF32(gray, w, h, sw, sh);
  const [lo, hi] = percentileF32(small, [1, 99.5]);
  const den = Math.max(hi - lo, 1e-6);
  const l30 = log1p(30);
  const s = new Float64Array(sw * sh);
  const u8 = new Uint8Array(sw * sh);
  for (let i = 0; i < s.length; i++) {
    let v = (small[i] - lo) / den;
    v = v < 0 ? 0 : v > 1 ? 1 : v; // np.clip (NaN stays NaN)
    v = log1p(30 * v) / l30;
    s[i] = v;
    u8[i] = Math.trunc(255 * v); // astype(np.uint8)
  }
  return { s8: gaussianBlurU8(u8, sw, sh, 2), s, sw, sh, scale };
}

/** robust_disc_candidates(gray, n): up to n discs (cx, cy, r) in full-frame pixels, best first. */
export function robustDiscCandidates(gray: Float32Array, w: number, h: number, n = 4): Disc[] {
  const { s8, s, sw, sh, scale } = houghInput(gray, w, h);
  const m = Math.min(sh, sw);
  const cands: [number, number, number][] = [];
  for (const p2 of [60, 45, 30, 20]) {
    const c = houghCircles(s8, sw, sh, {
      dp: 1.5,
      minDist: m * 0.05,
      param1: 60,
      param2: p2,
      minRadius: Math.trunc(0.3 * m),
      maxRadius: Math.trunc(0.75 * Math.max(sh, sw)),
    });
    cands.push(...c.slice(0, 40));
    if (cands.length >= 20) break;
  }
  const scored: [number, number, number, number][] = [];
  const inn: number[] = [];
  const out: number[] = [];
  const core: number[] = [];
  for (const [cx, cy, r] of cands) {
    // np.float32 against Python floats: compared in float32
    if (!(cx > f32(0.15 * sw) && cx < f32(0.85 * sw) && cy > f32(0.15 * sh) && cy < f32(0.85 * sh))) continue;
    const r88 = f32(f32(0.88) * r);
    const r97 = f32(f32(0.97) * r);
    const r103 = f32(f32(1.03) * r);
    const r112 = f32(f32(1.12) * r);
    const r50 = f32(f32(0.5) * r);
    inn.length = 0;
    out.length = 0;
    core.length = 0;
    for (let y = 0; y < sh; y++) {
      const dy = y - cy;
      for (let x = 0; x < sw; x++) {
        const dx = x - cx;
        // np.hypot of quarter-pixel offsets: the sum of squares is exact, so this is the correctly rounded value
        const d = Math.sqrt(dx * dx + dy * dy);
        const v = s[y * sw + x];
        if (d > r88 && d < r97) inn.push(v);
        if (d > r103 && d < r112) out.push(v);
        if (d < r50) core.push(v);
      }
    }
    if (inn.length < 50 || out.length < 50) continue;
    const mi = median(inn);
    const contrast = mi - median(out);
    const sim = -Math.abs(mi - median(core));
    scored.push([contrast + 0.5 * sim, f32(cx * scale), f32(cy * scale), f32(r * scale)]);
  }
  scored.sort((a, b) => b[0] - a[0]); // stable, as Python's sort on -score
  const res: Disc[] = [];
  for (const [, cx, cy, r] of scored) {
    const lim = f32(f32(0.05) * r);
    if (
      res.every(([a, b, c]) => f32(Math.abs(f32(cx - a)) + Math.abs(f32(cy - b))) > lim || Math.abs(f32(r - c)) > lim)
    )
      res.push([cx, cy, r]);
    if (res.length >= n) break;
  }
  return res;
}

/**
 * disc_hypotheses: the detected disc, the circumscribed and inscribed circles and (with the image) two Hough
 * candidates, without near-duplicates.
 */
export function discHypotheses(w: number, h: number, disc: Disc, gray?: Float32Array | null): [string, Disc][] {
  const lazy = discHypothesesLazy(w, h, disc, gray);
  const out: [string, Disc][] = [];
  for (let k = 0; lazy.get(k); k++) out.push(lazy.get(k) as [string, Disc]);
  return out;
}

/**
 * disc_hypotheses with the Hough candidates computed only when they are asked for (the cascade reaches them on few
 * frames). The list is the same: the first three entries never depend on the Hough ones.
 */
export function discHypothesesLazy(
  w: number,
  h: number,
  disc: Disc,
  gray?: Float32Array | null,
): { get(k: number): [string, Disc] | null } {
  const uniq: [string, Disc][] = [];
  const add = (name: string, d: Disc) => {
    if (uniq.every(([, u]) => hypot(d[0] - u[0], d[1] - u[1]) > 0.06 * u[2] || Math.abs(d[2] - u[2]) > 0.08 * u[2]))
      uniq.push([name, d]);
  };
  add("sky_disc", [disc[0], disc[1], disc[2]]);
  add("circumscribed", [w / 2.0, h / 2.0, 0.45 * hypot(w, h)]);
  add("inscribed", [w / 2.0, h / 2.0, 0.5 * Math.min(w, h)]);
  let houghDone = !gray;
  return {
    get(k: number) {
      if (k >= uniq.length && !houghDone) {
        houghDone = true;
        const c = robustDiscCandidates(gray as Float32Array, w, h, 2);
        for (let i = 0; i < c.length; i++) add(`hough${i + 1}`, c[i]);
      }
      return k < uniq.length ? uniq[k] : null;
    },
  };
}
