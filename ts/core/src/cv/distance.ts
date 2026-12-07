/**
 * cv2.distanceTransform(src, DIST_L2, 3) on uint8: the two-pass 3x3 chamfer of OpenCV 5.0 (distransform.cpp,
 * distanceTransform_3x3) with weights a = 0.955 and b = 1.3693 in 16.16 fixed point; the result is
 * float(value) * 2^-16 in float32. Distances are to the nearest zero pixel.
 */
import { cvRound } from "./gauss.ts";

const SHIFT = 16;

export function distanceTransformL2x3(src: Uint8Array, width: number, height: number): Float32Array {
  const HV = cvRound(Math.fround(0.955) * (1 << SHIFT));
  const DIAG = cvRound(Math.fround(1.3693) * (1 << SHIFT));
  const MAX = 0xffffffff - DIAG;
  const step = width + 2;
  // temp: (height + 2) x (width + 2), border rows at DIST_MAX; values fit in doubles exactly
  const t = new Float64Array((height + 2) * step);
  for (let j = 0; j < step; j++) {
    t[j] = MAX;
    t[(height + 1) * step + j] = MAX;
  }
  for (let i = 0; i < height; i++) {
    const row = (i + 1) * step + 1;
    const top = row - step;
    t[row - 1] = MAX;
    t[row + width] = MAX;
    let left = MAX;
    for (let j = 0; j < width; j++) {
      if (!src[i * width + j]) {
        t[row + j] = 0;
        left = 0;
      } else {
        // unsigned 32-bit sums wrap in C; with MAX = UINT_MAX - DIAG they never do
        let m = t[top + j - 1] + DIAG;
        const t1 = t[top + j] + HV;
        const t2 = t[top + j + 1] + DIAG;
        const t3 = left + HV;
        if (t1 < m) m = t1;
        if (t2 < m) m = t2;
        if (t3 < m) m = t3;
        t[row + j] = m > MAX ? MAX : m;
        left = t[row + j];
      }
    }
  }
  const out = new Float32Array(width * height);
  const scale = Math.fround(1 / (1 << SHIFT));
  for (let i = height - 1; i >= 0; i--) {
    const cur = (i + 1) * step + 1;
    const bottom = cur + step;
    let right = t[cur + width];
    for (let j = width - 1; j >= 0; j--) {
      let t0 = t[cur + j];
      if (t0 > HV) {
        let m = t[bottom + j + 1] + DIAG;
        const b2 = t[bottom + j] + HV;
        const b3 = t[bottom + j - 1] + DIAG;
        const r = right + HV;
        if (b2 < m) m = b2;
        if (b3 < m) m = b3;
        if (r < m) m = r;
        if (m < t0) {
          t0 = m;
          t[cur + j] = t0;
        }
      }
      right = t[cur + j];
    }
    for (let j = 0; j < width; j++) out[i * width + j] = Math.fround(Math.fround(t[cur + j]) * scale);
  }
  return out;
}

/**
 * The same 3x3 chamfer computed in float32 (weights 0.955f and 1.3693f). opencv-python runs
 * ippiDistanceTransform_3x3_8u32f instead of the code above when IPP is available; this float version is the closest
 * model of it found: on the examples' distance maps it agrees except for 1-3 ulp on some far pixels (IPP propagates
 * along rows with fewer roundings). raster_pose only compares the map with a tolerance, so the counts are the same
 * unless a value lies within a few ulp of it (checked on every pose cube of the reference dumps).
 */
export function distanceChamferF32(src: Uint8Array, W: number, H: number): Float32Array {
  const a = Math.fround(0.955);
  const b = Math.fround(1.3693);
  const f = Math.fround;
  const d = new Float32Array(W * H);
  const INF = 3.4e38;
  for (let i = 0; i < W * H; i++) d[i] = src[i] ? INF : 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!src[i]) continue;
      let m = d[i];
      if (x > 0) m = Math.min(m, f(d[i - 1] + a));
      if (y > 0) {
        m = Math.min(m, f(d[i - W] + a));
        if (x > 0) m = Math.min(m, f(d[i - W - 1] + b));
        if (x < W - 1) m = Math.min(m, f(d[i - W + 1] + b));
      }
      d[i] = m;
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      const i = y * W + x;
      let m = d[i];
      if (m === 0) continue;
      if (x < W - 1) m = Math.min(m, f(d[i + 1] + a));
      if (y < H - 1) {
        m = Math.min(m, f(d[i + W] + a));
        if (x < W - 1) m = Math.min(m, f(d[i + W + 1] + b));
        if (x > 0) m = Math.min(m, f(d[i + W - 1] + b));
      }
      d[i] = m;
    }
  }
  return d;
}
