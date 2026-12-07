/**
 * cv2.GaussianBlur for float32 images (OpenCV 5.0 smooth.dispatch.cpp and filter.simd.hpp), as it runs on x86-64
 * with AVX2 + FMA3: getGaussianKernel in softdouble, then a separable filter with BORDER_REFLECT_101 whose row and
 * column passes accumulate in the kernel order. Where OpenCV's code (built by GCC for the AVX2 dispatch) fuses a
 * multiply-add was measured against opencv-python-headless 5.0.0.93 on an AVX2 + FMA3 CPU
 * (ts/parity/unit/make_detect.py covers each case):
 *
 * - vector loops (the first width - width % 8 columns): fused, in the order of the vector code;
 * - row pass, scalar loops unrolled by 4 (RowFilter) or 2 (SymmRowSmallFilter): fused, like the vector code;
 * - row pass, one-column loop: GCC vectorises the reduction over the taps in blocks of 4 (RowFilter) or 2
 *   (SymmRowSmallFilter) products without FMA and fuses the leftover taps;
 * - column pass, scalar loops: separate multiply and add, except the 3-tap filter (SymmColumnSmallFilter), which
 *   fuses as its vector code does.
 *
 * Other CPUs (no FMA, AVX-512, NEON) and other OpenCV builds can differ in the last bit.
 */
import { fmaf } from "./fma.ts";
import { roundHalfEven, softExp } from "./softfloat.ts";

/** cvRound for doubles (round half to even, as the SSE conversion). */
export const cvRound = roundHalfEven;

/** getGaussianKernelBitExact(n, sigma) as doubles. */
export function gaussianKernel(n: number, sigma: number): Float64Array {
  const out = new Float64Array(n);
  if (sigma <= 0) {
    const fixed: Record<number, number[]> = {
      1: [1],
      3: [0.25, 0.5, 0.25],
      5: [0.0625, 0.25, 0.375, 0.25, 0.0625],
      7: [0.03125, 0.109375, 0.21875, 0.28125, 0.21875, 0.109375, 0.03125],
      9: [4 / 256, 13 / 256, 30 / 256, 51 / 256, 60 / 256, 51 / 256, 30 / 256, 13 / 256, 4 / 256],
    };
    if (fixed[n]) {
      out.set(fixed[n]);
      return out;
    }
  }
  if (!(sigma > 0)) throw new Error("gaussianKernel: sigma <= 0 with n > 9 is not ported");
  const scale2X = -0.125 / (sigma * sigma);
  const n2 = (n - 1) >> 1;
  const values = new Float64Array(n2 + 1);
  let sum = 0;
  for (let i = 0, x = 1 - n; i < n2; i++, x += 2) {
    const t = softExp(x * x * scale2X);
    values[i] = t;
    sum += t;
  }
  sum *= 2;
  sum += 1;
  if ((n & 1) === 0) sum += 1;
  const mul1 = 1 / sum;
  for (let i = 0; i < n2; i++) {
    const t = values[i] * mul1;
    out[i] = t;
    out[n - 1 - i] = t;
  }
  out[n2] = mul1;
  if ((n & 1) === 0) out[n2 + 1] = out[n2];
  return out;
}

/** Kernel size OpenCV derives from sigma when ksize is (0, 0). */
export function gaussianKsize(sigma: number, uint8: boolean): number {
  return cvRound(sigma * (uint8 ? 3 : 4) * 2 + 1) | 1;
}

/** borderInterpolate(p, len, BORDER_REFLECT_101). */
export function reflect101(p: number, len: number): number {
  if (len === 1) return 0;
  while (p < 0 || p >= len) p = p < 0 ? -p : 2 * len - 2 - p;
  return p;
}

const fr = Math.fround;

/** Row pass of sepFilter2D for a symmetric float32 kernel `k` (n taps) on the row extended by reflection. */
function rowPass(c: Float32Array, x: number, k: Float32Array, n: number, fused: boolean): number {
  // c[x .. x + n - 1] are the taps of output x; `fused`: vector or unrolled loop
  const h = n >> 1;
  if (n <= 5) {
    // SymmRowSmallFilter + SymmRowSmallVec_32f
    const p1 = fr(c[x + h - 1] + c[x + h + 1]);
    if (fused) {
      if (n === 3) return fmaf(c[x + 1], k[1], fr(p1 * k[0]));
      return fmaf(fr(c[x] + c[x + 4]), k[0], fmaf(c[x + 2], k[2], fr(p1 * k[1])));
    }
    // one-column loop: s = k_c*S0; s += k_j*(S_j + S_-j), pairs of taps vectorised without FMA
    let s = fr(k[h] * c[x + h]);
    const plain = h - (h % 2);
    for (let j = 1; j <= h; j++) {
      const p = fr(c[x + h + j] + c[x + h - j]);
      s = j <= plain ? fr(s + fr(k[h + j] * p)) : fmaf(k[h + j], p, s);
    }
    return s;
  }
  // RowFilter + RowVec_32f: s = S0*k0, then s += S_j*k_j in kernel order
  let s = fr(c[x] * k[0]);
  if (fused) for (let j = 1; j < n; j++) s = fmaf(c[x + j], k[j], s);
  else {
    const plain = n - 1 - ((n - 1) % 4);
    for (let j = 1; j < n; j++) s = j <= plain ? fr(s + fr(k[j] * c[x + j])) : fmaf(k[j], c[x + j], s);
  }
  return s;
}

/**
 * GaussianBlur(src, (0, 0), sigma) on a float32 image (sigmaY = sigmaX, BORDER_REFLECT_101).
 */
export function gaussianBlurF32(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  // GaussianBlur sets the kernel size to 1 along an axis of length 1
  const nx = width === 1 ? 1 : gaussianKsize(sigma, false);
  const ny = height === 1 ? 1 : gaussianKsize(sigma, false);
  if (nx === 1 && ny === 1) return src.slice();
  const tmp = nx === 1 ? src.slice() : rowFilter(src, width, height, nx, sigma);
  return ny === 1 ? tmp : columnFilter(tmp, width, height, ny, sigma);
}

/** Columns [0, end) of a pass use fused multiply-adds: vector loop, then the scalar loop unrolled by `unroll`. */
function fusedEnd(width: number, unroll: number): number {
  const vec = width - (width % 8);
  return vec + (width - vec - ((width - vec) % unroll));
}

function rowFilter(src: Float32Array, width: number, height: number, n: number, sigma: number): Float32Array {
  const k = Float32Array.from(gaussianKernel(n, sigma));
  const half = n >> 1;
  const fused = fusedEnd(width, n <= 5 ? 2 : 4);
  // horizontal pass
  const tmp = new Float32Array(width * height);
  const ext = new Float32Array(width + n - 1);
  const xs = new Int32Array(width + n - 1);
  for (let i = 0; i < xs.length; i++) xs[i] = reflect101(i - half, width);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let i = 0; i < ext.length; i++) ext[i] = src[row + xs[i]];
    for (let x = 0; x < width; x++) tmp[row + x] = rowPass(ext, x, k, n, x < fused);
  }
  return tmp;
}

function columnFilter(tmp: Float32Array, width: number, height: number, n: number, sigma: number): Float32Array {
  const k = Float32Array.from(gaussianKernel(n, sigma));
  const half = n >> 1;
  const fused = width - (width % 8); // vector loops; the scalar loops do not fuse (except 3 taps)
  // vertical pass (symmetric kernel), c[j] = k[half + j]
  const out = new Float32Array(width * height);
  const c = k.subarray(half);
  const rows = new Int32Array(height + n - 1);
  for (let i = 0; i < rows.length; i++) rows[i] = reflect101(i - half, height) * width;
  for (let y = 0; y < height; y++) {
    const r0 = rows[y + half];
    for (let x = 0; x < width; x++) {
      if (n === 3) {
        // SymmColumnSmallFilter + SymmColumnSmallVec_32f
        const pair = fr(tmp[rows[y] + x] + tmp[rows[y + 2] + x]);
        const mid = fr(tmp[r0 + x] * c[0]);
        out[y * width + x] = fmaf(pair, c[1], mid);
        continue;
      }
      // SymmColumnFilter + SymmColumnVec_32f: s = S0*c0, then s += (S_j + S_-j)*c_j
      let s = fr(tmp[r0 + x] * c[0]);
      for (let j = 1; j <= half; j++) {
        const pair = fr(tmp[rows[y + half + j] + x] + tmp[rows[y + half - j] + x]);
        s = x < fused ? fmaf(pair, c[j], s) : fr(s + fr(c[j] * pair));
      }
      out[y * width + x] = s;
    }
  }
  return out;
}

/**
 * getGaussianKernelFixedPoint_ED: the bit-exact kernel in unsigned 8.8 fixed point with error diffusion
 * (ufixedpoint16), as integers summing to 256.
 */
export function gaussianKernelFixed16(n: number, sigma: number): Int32Array {
  const k = gaussianKernel(n, sigma);
  const out = new Int32Array(n);
  const mul = 256;
  let err = 0;
  let sum = 0;
  const h = n >> 1;
  for (let i = 0; i < h; i++) {
    const adj = k[i] * mul + err; // softdouble arithmetic = IEEE double
    const v0 = cvRound(adj);
    err = adj - v0;
    out[i] = v0;
    out[n - 1 - i] = v0;
    sum += v0;
  }
  out[h] = mul - 2 * sum;
  return out;
}

/**
 * cv2.GaussianBlur(src, (0, 0), sigma) on uint8 (GaussianBlurFixedPoint): separable integer convolution with the
 * 8.8 fixed-point kernel, horizontal then vertical, BORDER_REFLECT_101, result (v + 2^15) >> 16.
 */
export function gaussianBlurU8(src: Uint8Array, width: number, height: number, sigma: number): Uint8Array {
  const nx = width === 1 ? 1 : gaussianKsize(sigma, true);
  const ny = height === 1 ? 1 : gaussianKsize(sigma, true);
  const kx = nx === 1 ? Int32Array.of(256) : gaussianKernelFixed16(nx, sigma);
  const ky = ny === 1 ? Int32Array.of(256) : gaussianKernelFixed16(ny, sigma);
  const hx = nx >> 1;
  const hy = ny >> 1;
  const tmp = new Uint32Array(width * height); // 8 fractional bits, <= 65280
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      if (x >= hx && x + hx < width) for (let i = 0; i < nx; i++) s += kx[i] * src[row + x + i - hx];
      else for (let i = 0; i < nx; i++) s += kx[i] * src[row + reflect101(x + i - hx, width)];
      tmp[row + x] = s;
    }
  }
  const out = new Uint8Array(width * height);
  const rows = new Int32Array(ny);
  for (let y = 0; y < height; y++) {
    for (let j = 0; j < ny; j++) rows[j] = reflect101(y + j - hy, height) * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let j = 0; j < ny; j++) s += ky[j] * tmp[rows[j] + x];
      const v = (s + 32768) >>> 16;
      out[y * width + x] = v > 255 ? 255 : v;
    }
  }
  return out;
}
