/**
 * numpy 2.5's default argsort (kind="quicksort") for the dtypes without a SIMD argsort (int8/16, uint8/16; numpy
 * uses x86-simd-sort only for 32 and 64-bit types): introsort with median-of-3 partitions, insertion sort below 16
 * elements and heapsort when the depth limit is reached (npysort/quicksort.hpp aquicksort_, npysort_heapsort.h).
 * The order of equal values is numpy's, which matters where the Python code takes the first elements of an argsort
 * with ties (raster_pose).
 */

const SMALL_QUICKSORT = 15;

function getMsb(n: number): number {
  let d = 0;
  while ((n = Math.floor(n / 2)) > 0) d++;
  return d;
}

function aheapsort(v: ArrayLike<number>, a: Int32Array, off: number, n: number): void {
  // a[off - 1 + k] for k = 1..n (1-based heap)
  const base = off - 1;
  let i: number;
  let j: number;
  let tmp: number;
  for (let l = n >> 1; l > 0; --l) {
    tmp = a[base + l];
    for (i = l, j = l << 1; j <= n; ) {
      if (j < n && v[a[base + j]] < v[a[base + j + 1]]) j += 1;
      if (v[tmp] < v[a[base + j]]) {
        a[base + i] = a[base + j];
        i = j;
        j += j;
      } else break;
    }
    a[base + i] = tmp;
  }
  for (; n > 1; ) {
    tmp = a[base + n];
    a[base + n] = a[base + 1];
    n -= 1;
    for (i = 1, j = 2; j <= n; ) {
      if (j < n && v[a[base + j]] < v[a[base + j + 1]]) j++;
      if (v[tmp] < v[a[base + j]]) {
        a[base + i] = a[base + j];
        i = j;
        j += j;
      } else break;
    }
    a[base + i] = tmp;
  }
}

/** np.argsort(v) (ascending, default kind) for integer values (no NaN). */
export function argsortNumpyQuick(v: ArrayLike<number>): Int32Array {
  const num = v.length;
  const t = Int32Array.from({ length: num }, (_, i) => i);
  if (num < 2) return t;
  let pl = 0;
  let pr = num - 1;
  const stack: number[] = [];
  const depth: number[] = [];
  let cdepth = getMsb(num) * 2;
  const swap = (x: number, y: number) => {
    const s = t[x];
    t[x] = t[y];
    t[y] = s;
  };
  for (;;) {
    let popped = false;
    if (cdepth < 0) {
      aheapsort(v, t, pl, pr - pl + 1);
      popped = true;
    }
    if (!popped) {
      while (pr - pl > SMALL_QUICKSORT) {
        const pm = pl + ((pr - pl) >> 1);
        if (v[t[pm]] < v[t[pl]]) swap(pm, pl);
        if (v[t[pr]] < v[t[pm]]) swap(pr, pm);
        if (v[t[pm]] < v[t[pl]]) swap(pm, pl);
        const vp = v[t[pm]];
        let pi = pl;
        let pj = pr - 1;
        swap(pm, pj);
        for (;;) {
          do ++pi;
          while (v[t[pi]] < vp);
          do --pj;
          while (vp < v[t[pj]]);
          if (pi >= pj) break;
          swap(pi, pj);
        }
        const pk = pr - 1;
        swap(pi, pk);
        // push the largest partition on the stack
        if (pi - pl < pr - pi) {
          stack.push(pi + 1, pr);
          pr = pi - 1;
        } else {
          stack.push(pl, pi - 1);
          pl = pi + 1;
        }
        depth.push(--cdepth);
      }
      // insertion sort
      for (let pi = pl + 1; pi <= pr; ++pi) {
        const vi = t[pi];
        const vp = v[vi];
        let pj = pi;
        let pk = pi - 1;
        while (pj > pl && vp < v[t[pk]]) t[pj--] = t[pk--];
        t[pj] = vi;
      }
    }
    if (stack.length === 0) break;
    pr = stack.pop() as number;
    pl = stack.pop() as number;
    cdepth = depth.pop() as number;
  }
  return t;
}
