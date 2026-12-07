/**
 * Single-precision fused multiply-add, fmaf(a, b, c) = round_f32(a * b + c) with one rounding, as the FMA3
 * instructions OpenCV's AVX2 code uses. a * b is exact in a double (24 + 24 bits); the sum is rounded to double and
 * then to float32, which is only wrong when the double sum lands exactly on a float32 midpoint while the exact sum
 * is not there: the TwoSum error term decides that case.
 */

const f32 = new Float32Array(1);
const i32 = new Int32Array(f32.buffer);

/** The float32 next to `x` (a float32) in the direction of `toward`. */
function nextF32(x: number, up: boolean): number {
  if (x === 0) return up ? 1.401298464324817e-45 : -1.401298464324817e-45;
  f32[0] = x;
  i32[0] += x > 0 === up ? 1 : -1;
  return f32[0];
}

export function fmaf(a: number, b: number, c: number): number {
  const p = a * b;
  const s = p + c;
  const r = Math.fround(s);
  if (r === s || !Number.isFinite(s)) return r;
  const bb = s - p;
  const e = p - (s - bb) + (c - bb);
  if (e === 0) return r;
  const other = nextF32(r, s > r);
  if (s - r !== other - s) return r; // not a midpoint: the double rounding cannot have crossed one
  return e > 0 === other > r ? other : r;
}
