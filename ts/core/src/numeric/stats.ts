/**
 * Statistics with the exact arithmetic of the Python reference:
 * - astropy 8.0 SigmaClip fast path (stats/src/compute_bounds.c, wirth_select.c), used by photutils Background2D;
 * - numpy 2.5 pairwise summation (float32 and float64), np.nanmedian and np.nanstd on float32 data.
 */

const f32 = Math.fround;

/**
 * N. Wirth's kth_smallest as in astropy (wirth_select.c). Reorders a[0..n) in place; the permutation it leaves
 * matters because astropy sums the mean in that order.
 */
export function kthSmallest(a: Float64Array | Float32Array, n: number, k: number): number {
  let l = 0;
  let m = n - 1;
  while (l < m) {
    const x = a[k];
    let i = l;
    let j = m;
    do {
      while (a[i] < x) i++;
      while (x < a[j]) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    } while (i <= j);
    if (j < k) l = i;
    if (k < i) m = j;
  }
  return a[k];
}

export function wirthMedian(a: Float64Array, n: number): number {
  if (n % 2 === 0) return 0.5 * (kthSmallest(a, n, n / 2) + kthSmallest(a, n, n / 2 - 1));
  return kthSmallest(a, n, (n - 1) / 2);
}

/**
 * compute_sigma_clipped_bounds with cenfunc "median", stdfunc "std" (astropy's fast path). `buf` holds the
 * `count` finite, unmasked values (as float64) and is overwritten. Returns [lower, upper]; bounds are inclusive.
 */
export function sigmaClipBounds(buf: Float64Array, count: number, sigma = 3.0, maxiters = 10): [number, number] {
  if (count <= 0) return [Number.NaN, Number.NaN];
  let iteration = 0;
  let lo = 0;
  let hi = 0;
  while (true) {
    const median = wirthMedian(buf, count);
    let mean = 0;
    for (let i = 0; i < count; i++) mean += buf[i];
    mean /= count;
    let std = 0;
    for (let i = 0; i < count; i++) std += (buf[i] - mean) * (buf[i] - mean);
    std = Math.sqrt(std / count);
    lo = median - sigma * std;
    hi = median + sigma * std;
    let nc = 0;
    for (let i = 0; i < count; i++) {
      if (buf[i] >= lo && buf[i] <= hi) buf[nc++] = buf[i];
    }
    if (nc === count) return [lo, hi];
    count = nc;
    iteration += 1;
    if (maxiters !== -1 && iteration >= maxiters) return [lo, hi];
  }
}

/**
 * SigmaClip(sigma, maxiters)(data, axis=-1, masked=False) on one row (the C fast path): values outside the bounds,
 * and non-finite values, become NaN in `row` (float32, in place). Returns the bounds.
 */
export function sigmaClipRow(row: Float32Array, sigma = 3.0, maxiters = 10, scratch?: Float64Array): [number, number] {
  const n = row.length;
  const buf = scratch && scratch.length >= n ? scratch : new Float64Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const v = row[i];
    if (Number.isFinite(v)) buf[count++] = v;
  }
  const [lo, hi] = sigmaClipBounds(buf, count, sigma, maxiters);
  for (let i = 0; i < n; i++) {
    const v = row[i];
    // mask |= ~isfinite; mask |= data < lo; mask |= data > hi (NaN bounds compare false)
    if (!Number.isFinite(v) || v < lo || v > hi) row[i] = Number.NaN;
  }
  return [lo, hi];
}

// ---------------------------------------------------------------------------------------------------------------
// numpy pairwise summation (numpy/_core/src/umath/loops_utils.h.src), contiguous data

const PW_BLOCKSIZE = 128;

function pairwiseF32(a: ArrayLike<number>, off: number, n: number): number {
  if (n < 8) {
    let res = f32(-0.0);
    for (let i = 0; i < n; i++) res = f32(res + a[off + i]);
    return res;
  }
  if (n <= PW_BLOCKSIZE) {
    const r = [a[off], a[off + 1], a[off + 2], a[off + 3], a[off + 4], a[off + 5], a[off + 6], a[off + 7]].map(f32);
    let i = 8;
    for (; i < n - (n % 8); i += 8) {
      for (let u = 0; u < 8; u++) r[u] = f32(r[u] + a[off + i + u]);
    }
    let res = f32(f32(f32(r[0] + r[1]) + f32(r[2] + r[3])) + f32(f32(r[4] + r[5]) + f32(r[6] + r[7])));
    for (; i < n; i++) res = f32(res + a[off + i]);
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return f32(pairwiseF32(a, off, n2) + pairwiseF32(a, off + n2, n - n2));
}

function pairwiseF64(a: ArrayLike<number>, off: number, n: number): number {
  if (n < 8) {
    let res = -0.0;
    for (let i = 0; i < n; i++) res += a[off + i];
    return res;
  }
  if (n <= PW_BLOCKSIZE) {
    const r = [a[off], a[off + 1], a[off + 2], a[off + 3], a[off + 4], a[off + 5], a[off + 6], a[off + 7]];
    let i = 8;
    for (; i < n - (n % 8); i += 8) {
      for (let u = 0; u < 8; u++) r[u] += a[off + i + u];
    }
    let res = r[0] + r[1] + (r[2] + r[3]) + (r[4] + r[5] + (r[6] + r[7]));
    for (; i < n; i++) res += a[off + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return pairwiseF64(a, off, n2) + pairwiseF64(a, off + n2, n - n2);
}

/** np.sum of a contiguous float32 array (or slice): 0 + pairwise sum, in float32. */
export function sumF32(a: ArrayLike<number>, off = 0, n = a.length - off): number {
  return f32(0 + pairwiseF32(a, off, n));
}

/** np.sum of a contiguous float64 array (or slice). */
export function sumF64(a: ArrayLike<number>, off = 0, n = a.length - off): number {
  return 0 + pairwiseF64(a, off, n);
}

// ---------------------------------------------------------------------------------------------------------------
// medians

/** k-th smallest of a[0..n) by selection (reorders a). NaN must have been removed. */
function select(a: Float64Array | Float32Array, n: number, k: number): number {
  return kthSmallest(a, n, k);
}

/**
 * np.median / np.nanmedian of float32 values, returning a float32 value: the two middle values are averaged in
 * float32. With `nan: true` NaNs are dropped first (all-NaN gives NaN); otherwise any NaN gives NaN.
 */
export function medianOfF32(values: ArrayLike<number>, opts: { nan?: boolean } = {}): number {
  const n0 = values.length;
  const buf = new Float32Array(n0);
  let n = 0;
  for (let i = 0; i < n0; i++) {
    const v = values[i];
    if (Number.isNaN(v)) {
      if (!opts.nan) return Number.NaN;
      continue;
    }
    buf[n++] = v;
  }
  if (n === 0) return Number.NaN;
  const h = n >> 1;
  if (n > RADIX_MIN) {
    // large samples (the MAD of a whole frame): exact selection by radix on the float32 bits
    const hi = radixSelectF32(buf, n, h);
    return n % 2 ? hi : f32(f32(radixSelectF32(buf, n, h - 1) + hi) / 2);
  }
  if (n % 2) return select(buf, n, h);
  const hi = select(buf, n, h);
  // after selecting h, the elements below h are <= a[h]: the (h-1)-th is their maximum
  let lo = -Infinity;
  for (let i = 0; i < h; i++) if (buf[i] > lo) lo = buf[i];
  return f32(f32(lo + hi) / 2);
}

const RADIX_MIN = 100_000;

/**
 * k-th smallest of n float32 values (no NaN) by a two-pass radix selection on order-preserving keys of their bits:
 * linear time, and the value is exactly the one any selection or sort gives. Does not reorder `a`.
 */
export function radixSelectF32(a: Float32Array, n: number, k: number): number {
  const u = new Uint32Array(a.buffer, a.byteOffset, n);
  // key: flip all bits of negatives, the sign bit of positives
  const key = (b: number) => (b & 0x80000000 ? ~b : b | 0x80000000) >>> 0;
  const hist = new Uint32Array(65536);
  for (let i = 0; i < n; i++) hist[key(u[i]) >>> 16]++;
  let hiBin = 0;
  let below = 0;
  while (below + hist[hiBin] <= k) below += hist[hiBin++];
  hist.fill(0);
  for (let i = 0; i < n; i++) {
    const kk = key(u[i]);
    if (kk >>> 16 === hiBin) hist[kk & 0xffff]++;
  }
  let lo = 0;
  while (below + hist[lo] <= k) below += hist[lo++];
  const kk = ((hiBin << 16) | lo) >>> 0;
  const bits = kk & 0x80000000 ? kk & 0x7fffffff : ~kk >>> 0;
  const out = new Float32Array(new Uint32Array([bits]).buffer);
  return out[0];
}

/** np.nanmedian of float64 values (two middle values averaged in float64). */
export function nanmedianF64(values: ArrayLike<number>): number {
  const n0 = values.length;
  const buf = new Float64Array(n0);
  let n = 0;
  for (let i = 0; i < n0; i++) if (!Number.isNaN(values[i])) buf[n++] = values[i];
  if (n === 0) return Number.NaN;
  const h = n >> 1;
  if (n % 2) return select(buf, n, h);
  const hi = select(buf, n, h);
  let lo = -Infinity;
  for (let i = 0; i < h; i++) if (buf[i] > lo) lo = buf[i];
  return (lo + hi) / 2;
}

/**
 * np.nanstd of one contiguous float32 row (ddof 0), as numpy computes it: NaNs replaced by 0, float32 pairwise
 * sums, the mean divided in float64 and stored as float32.
 */
export function nanstdF32(row: ArrayLike<number>): number {
  const n = row.length;
  const arr = new Float32Array(n);
  let cnt = 0;
  let anyNan = false;
  for (let i = 0; i < n; i++) {
    const v = row[i];
    if (Number.isNaN(v)) anyNan = true;
    else {
      arr[i] = v;
      cnt++;
    }
  }
  if (cnt === 0) return Number.NaN;
  const avg = f32(sumF32(arr) / cnt);
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(row[i])) arr[i] = 0;
    else {
      const d = f32(arr[i] - avg);
      arr[i] = f32(d * d);
    }
  }
  const v = f32(sumF32(arr) / (anyNan ? cnt : n));
  return f32(Math.sqrt(v));
}

/**
 * np.percentile(values, qs) ("linear") of float32 values, as numpy 2.5 returns it: float64, with b - a computed in
 * float32 (_lerp on the float32 order statistics, gamma in float64). NaN anywhere gives NaN.
 */
export function percentileF32(values: ArrayLike<number>, qs: number[]): number[] {
  const n = values.length;
  const buf = Float32Array.from(values);
  if (n === 0 || buf.some(Number.isNaN)) return qs.map(() => Number.NaN);
  return qs.map((q) => {
    const virt = (n - 1) * (q / 100);
    let prev = Math.floor(virt);
    let next = prev + 1;
    const gamma = virt - prev;
    if (virt >= n - 1) prev = next = n - 1;
    if (virt < 0) prev = next = 0;
    const a = kthSmallest(buf, n, prev);
    const b = kthSmallest(buf, n, next);
    const diff = f32(b - a);
    return gamma >= 0.5 ? b - diff * (1 - gamma) : a + diff * gamma;
  });
}
