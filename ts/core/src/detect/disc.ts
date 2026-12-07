/**
 * ascal.detect.sky_disc and disc_mask: the illuminated disc of a fisheye frame.
 */
import { contourArea, findExternalContours, minEnclosingCircle } from "../cv/contours.ts";
import { gaussianBlurF32 } from "../cv/gauss.ts";
import { resizeAreaF32 } from "../cv/resize.ts";
import { medianF32 } from "../numeric/pymath.ts";

export type Disc = [cx: number, cy: number, r: number];

/** Python slice bounds [start:stop] on an axis of length n (negative indices count from the end). */
function pySlice(start: number | null, stop: number | null, n: number): [number, number] {
  const norm = (v: number) => (v < 0 ? Math.max(0, v + n) : Math.min(v, n));
  const a = start === null ? 0 : norm(start);
  const b = stop === null ? n : norm(stop);
  return [a, Math.max(a, b)];
}

function block(img: Float32Array, w: number, h: number, ys: [number, number], xs: [number, number], out: number[]) {
  for (let y = ys[0]; y < ys[1]; y++) for (let x = xs[0]; x < xs[1]; x++) out.push(img[y * w + x]);
  void h;
}

/** sky_disc(gray): centre and radius in pixels. `fixed` is config "disc". */
export function skyDisc(gray: Float32Array, width: number, height: number, fixed?: Disc | null): Disc {
  if (fixed) return [fixed[0], fixed[1], fixed[2]];
  const scale = 8;
  const w = Math.floor(width / scale);
  const h = Math.floor(height / scale);
  let small = resizeAreaF32(gray, width, height, w, h);
  small = gaussianBlurF32(small, w, h, 3);
  const c: number[] = [];
  block(small, w, h, pySlice((h >> 1) - 20, (h >> 1) + 20, h), pySlice((w >> 1) - 20, (w >> 1) + 20, w), c);
  const centre = medianF32(c);
  const k: number[] = [];
  block(small, w, h, pySlice(null, 15, h), pySlice(null, 15, w), k);
  block(small, w, h, pySlice(null, 15, h), pySlice(-15, null, w), k);
  block(small, w, h, pySlice(-15, null, h), pySlice(null, 15, w), k);
  block(small, w, h, pySlice(-15, null, h), pySlice(-15, null, w), k);
  const corners = medianF32(k);
  // numpy 2 (NEP 50): the Python float threshold is cast to float32 for the comparison
  const thr = Math.fround(0.5 * (centre + corners));
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = small[i] > thr ? 1 : 0;
  const contours = findExternalContours(mask, w, h);
  if (contours.length === 0) return [width / 2.0, height / 2.0, 0.475 * Math.min(width, height)];
  let best = contours[0];
  let bestArea = contourArea(best);
  for (let i = 1; i < contours.length; i++) {
    const a = contourArea(contours[i]);
    if (a > bestArea) {
      best = contours[i];
      bestArea = a;
    }
  }
  const [cx, cy, r] = minEnclosingCircle(best);
  return [cx * scale, cy * scale, r * scale];
}

/** disc_mask(shape, cx, cy, radius, margin): (xx - cx)^2 + (yy - cy)^2 <= (radius - margin)^2, in float64. */
export function discMask(
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  margin = 0.0,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const rm = radius - margin;
  const r2 = rm * rm;
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      out[y * width + x] = dx * dx + dy2 <= r2 ? 1 : 0;
    }
  }
  return out;
}
