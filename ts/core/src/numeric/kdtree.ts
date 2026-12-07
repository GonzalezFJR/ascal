/**
 * scipy.spatial.cKDTree (scipy 1.17, defaults balanced_tree=True, compact_nodes=True, no periodic box) and its
 * k-nearest-neighbour query with p = 2 and eps = 0: a port of ckdtree/src/build.cxx and query.cxx.
 *
 * The port is exact, ties included. Which of several equidistant points a query returns depends on the order of the
 * indices in the leaves, which comes from libstdc++'s std::nth_element and std::partition, and on scipy's binary
 * heaps; both are reproduced here. This matters for photutils' IDW interpolation of the background mesh, which
 * queries 10 neighbours on an integer grid where equal distances are the rule.
 */

type Key = (i: number) => number;

// ---------------------------------------------------------------------------------------------------------------
// libstdc++ algorithms on an index array, comparing keys with `<` (stl_algo.h / stl_heap.h)

function iterSwap(a: Int32Array, i: number, j: number): void {
  const t = a[i];
  a[i] = a[j];
  a[j] = t;
}

function moveMedianToFirst(a: Int32Array, result: number, x: number, y: number, z: number, key: Key): void {
  const kx = key(a[x]);
  const ky = key(a[y]);
  const kz = key(a[z]);
  if (kx < ky) {
    if (ky < kz) iterSwap(a, result, y);
    else if (kx < kz) iterSwap(a, result, z);
    else iterSwap(a, result, x);
  } else if (kx < kz) iterSwap(a, result, x);
  else if (ky < kz) iterSwap(a, result, z);
  else iterSwap(a, result, y);
}

function unguardedPartition(a: Int32Array, first: number, last: number, pivot: number, key: Key): number {
  const kp = key(a[pivot]);
  while (true) {
    while (key(a[first]) < kp) first++;
    last--;
    while (kp < key(a[last])) last--;
    if (!(first < last)) return first;
    iterSwap(a, first, last);
    first++;
  }
}

function unguardedPartitionPivot(a: Int32Array, first: number, last: number, key: Key): number {
  const mid = first + Math.floor((last - first) / 2);
  moveMedianToFirst(a, first, first + 1, mid, last - 1, key);
  return unguardedPartition(a, first + 1, last, first, key);
}

function insertionSort(a: Int32Array, first: number, last: number, key: Key): void {
  if (first === last) return;
  for (let i = first + 1; i !== last; i++) {
    const val = a[i];
    const kv = key(val);
    if (kv < key(a[first])) {
      a.copyWithin(first + 1, first, i);
      a[first] = val;
    } else {
      let l = i;
      let next = l - 1;
      while (kv < key(a[next])) {
        a[l] = a[next];
        l = next;
        next--;
      }
      a[l] = val;
    }
  }
}

function pushHeap(a: Int32Array, first: number, hole: number, top: number, value: number, key: Key): void {
  let parent = Math.trunc((hole - 1) / 2);
  const kv = key(value);
  while (hole > top && key(a[first + parent]) < kv) {
    a[first + hole] = a[first + parent];
    hole = parent;
    parent = Math.trunc((hole - 1) / 2);
  }
  a[first + hole] = value;
}

function adjustHeap(a: Int32Array, first: number, hole: number, len: number, value: number, key: Key): void {
  const top = hole;
  let second = hole;
  while (second < Math.floor((len - 1) / 2)) {
    second = 2 * (second + 1);
    if (key(a[first + second]) < key(a[first + second - 1])) second--;
    a[first + hole] = a[first + second];
    hole = second;
  }
  if ((len & 1) === 0 && second === Math.floor((len - 2) / 2)) {
    second = 2 * (second + 1);
    a[first + hole] = a[first + second - 1];
    hole = second - 1;
  }
  pushHeap(a, first, hole, top, value, key);
}

function makeHeap(a: Int32Array, first: number, last: number, key: Key): void {
  const len = last - first;
  if (len < 2) return;
  let parent = Math.floor((len - 2) / 2);
  while (true) {
    adjustHeap(a, first, parent, len, a[first + parent], key);
    if (parent === 0) return;
    parent--;
  }
}

function heapSelect(a: Int32Array, first: number, middle: number, last: number, key: Key): void {
  makeHeap(a, first, middle, key);
  for (let i = middle; i < last; i++) {
    if (key(a[i]) < key(a[first])) {
      // __pop_heap(first, middle, i)
      const value = a[i];
      a[i] = a[first];
      adjustHeap(a, first, 0, middle - first, value, key);
    }
  }
}

/** std::nth_element(first, nth, last, comp) (introselect). */
export function nthElement(a: Int32Array, first: number, nth: number, last: number, key: Key): void {
  if (first === last || nth === last) return;
  let depth = 2 * Math.floor(Math.log2(last - first));
  while (last - first > 3) {
    if (depth === 0) {
      heapSelect(a, first, nth + 1, last, key);
      iterSwap(a, first, nth);
      return;
    }
    depth--;
    const cut = unguardedPartitionPivot(a, first, last, key);
    if (cut <= nth) first = cut;
    else last = cut;
  }
  insertionSort(a, first, last, key);
}

/** std::partition(first, last, pred) for bidirectional iterators; returns the partition point. */
export function partition(a: Int32Array, first: number, last: number, pred: (i: number) => boolean): number {
  while (true) {
    while (true) {
      if (first === last) return first;
      if (pred(a[first])) first++;
      else break;
    }
    last--;
    while (true) {
      if (first === last) return first;
      if (!pred(a[last])) last--;
      else break;
    }
    iterSwap(a, first, last);
    first++;
  }
}

function nextUp(x: number): number {
  if (Number.isNaN(x) || x === Infinity) return x;
  if (x === 0) return Number.MIN_VALUE;
  const b = new Float64Array([x]);
  const u = new BigInt64Array(b.buffer);
  u[0] += x > 0 ? 1n : -1n;
  return b[0];
}

// ---------------------------------------------------------------------------------------------------------------
// scipy's binary heap (query.cxx: struct heap), min-heap on priority

class Heap {
  pr: Float64Array;
  data: Int32Array;
  n = 0;

  constructor(size: number) {
    this.pr = new Float64Array(Math.max(size, 1));
    this.data = new Int32Array(Math.max(size, 1));
  }

  push(priority: number, item: number): void {
    this.n++;
    if (this.n > this.pr.length) {
      const pr = new Float64Array(2 * this.pr.length + 1);
      const data = new Int32Array(2 * this.pr.length + 1);
      pr.set(this.pr);
      data.set(this.data);
      this.pr = pr;
      this.data = data;
    }
    let i = this.n - 1;
    this.pr[i] = priority;
    this.data[i] = item;
    while (i > 0 && this.pr[i] < this.pr[(i - 1) >> 1]) {
      this.swap(i, (i - 1) >> 1);
      i = (i - 1) >> 1;
    }
  }

  private swap(i: number, j: number): void {
    const p = this.pr[i];
    this.pr[i] = this.pr[j];
    this.pr[j] = p;
    const d = this.data[i];
    this.data[i] = this.data[j];
    this.data[j] = d;
  }

  remove(): void {
    this.pr[0] = this.pr[this.n - 1];
    this.data[0] = this.data[this.n - 1];
    this.n--;
    const nn = this.n;
    let i = 0;
    let j = 1;
    let k = 2;
    const pr = this.pr;
    while ((j < nn && pr[i] > pr[j]) || (k < nn && pr[i] > pr[k])) {
      const l = k < nn && pr[j] > pr[k] ? k : j;
      this.swap(l, i);
      i = l;
      j = 2 * i + 1;
      k = 2 * i + 2;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------

export class KDTree {
  readonly n: number;
  readonly m: number;
  readonly data: Float64Array;
  readonly indices: Int32Array;
  readonly leafsize: number;
  private readonly rawMaxes: Float64Array;
  private readonly rawMins: Float64Array;
  // nodes
  private start: number[] = [];
  private end: number[] = [];
  private splitDim: number[] = [];
  private split: number[] = [];
  private less: number[] = [];
  private greater: number[] = [];

  /** `data` is row-major n x m (cKDTree converts its input to float64). */
  constructor(data: ArrayLike<number>, m: number, leafsize = 16) {
    this.m = m;
    this.n = data.length / m;
    this.data = Float64Array.from(data);
    this.leafsize = leafsize;
    this.indices = Int32Array.from({ length: this.n }, (_, i) => i);
    this.rawMaxes = new Float64Array(m);
    this.rawMins = new Float64Array(m);
    for (let d = 0; d < m; d++) {
      let mx = -Infinity;
      let mn = Infinity;
      for (let i = 0; i < this.n; i++) {
        const v = this.data[i * m + d];
        // np.amax / np.amin propagate NaN
        if (v > mx || Number.isNaN(v)) mx = Number.isNaN(mx) ? mx : v;
        if (v < mn || Number.isNaN(v)) mn = Number.isNaN(mn) ? mn : v;
      }
      this.rawMaxes[d] = this.n > 0 ? mx : 0;
      this.rawMins[d] = this.n > 0 ? mn : 0;
    }
    this.build(0, this.n, Float64Array.from(this.rawMaxes), Float64Array.from(this.rawMins));
  }

  /** Two-dimensional convenience constructor from separate coordinate arrays. */
  static fromXY(x: ArrayLike<number>, y: ArrayLike<number>, leafsize = 16): KDTree {
    const d = new Float64Array(2 * x.length);
    for (let i = 0; i < x.length; i++) {
      d[2 * i] = x[i];
      d[2 * i + 1] = y[i];
    }
    return new KDTree(d, 2, leafsize);
  }

  private build(startIdx: number, endIdx: number, maxes: Float64Array, mins: Float64Array): number {
    const m = this.m;
    const data = this.data;
    const indices = this.indices;
    const node = this.start.length;
    this.start.push(startIdx);
    this.end.push(endIdx);
    this.splitDim.push(-1);
    this.split.push(0);
    this.less.push(-1);
    this.greater.push(-1);
    if (endIdx - startIdx <= this.leafsize) return node;
    // compact: recompute the hyperrectangle
    let o = indices[startIdx] * m;
    for (let i = 0; i < m; i++) {
      maxes[i] = data[o + i];
      mins[i] = data[o + i];
    }
    for (let j = startIdx + 1; j < endIdx; j++) {
      o = indices[j] * m;
      for (let i = 0; i < m; i++) {
        const t = data[o + i];
        maxes[i] = maxes[i] > t ? maxes[i] : t;
        mins[i] = mins[i] < t ? mins[i] : t;
      }
    }
    let d = 0;
    let size = 0;
    for (let i = 0; i < m; i++) {
      if (maxes[i] - mins[i] > size) {
        d = i;
        size = maxes[i] - mins[i];
      }
    }
    const maxval = maxes[d];
    const minval = mins[d];
    if (maxval === minval) return node;
    const key: Key = (a) => data[a * m + d];
    const partitionPivot = (first: number, last: number, pivot: number) =>
      partition(indices, first, last, (a) => !(data[a * m + d] >= pivot));
    // balanced tree: split on the median
    const nPoints = endIdx - startIdx;
    const mid = startIdx + Math.floor(nPoints / 2);
    nthElement(indices, startIdx, mid, endIdx, key);
    let split = data[indices[mid] * m + d];
    let p = partitionPivot(startIdx, mid, split);
    if (p === startIdx) {
      let minIdx = indices[startIdx];
      for (let j = startIdx + 1; j < endIdx; j++) if (key(indices[j]) < key(minIdx)) minIdx = indices[j];
      split = nextUp(data[minIdx * m + d]);
      p = partitionPivot(startIdx, endIdx, split);
    } else if (p === endIdx) {
      let maxIdx = indices[startIdx];
      for (let j = startIdx + 1; j < endIdx; j++) if (key(maxIdx) < key(indices[j])) maxIdx = indices[j];
      split = data[maxIdx * m + d];
      p = partitionPivot(startIdx, endIdx, split);
    }
    if (p === startIdx || p === endIdx) throw new Error("KDTree: degenerate split");
    const l = this.build(startIdx, p, maxes, mins);
    const g = this.build(p, endIdx, maxes, mins);
    this.less[node] = l;
    this.greater[node] = g;
    this.splitDim[node] = d;
    this.split[node] = split;
    return node;
  }

  /**
   * k nearest neighbours of each query point (row-major nq x m). Returns distances and indices, row-major
   * (nq x k), sorted by distance; missing neighbours get Infinity and index n (as scipy).
   */
  query(x: ArrayLike<number>, k: number): { d: Float64Array; i: Int32Array } {
    const m = this.m;
    const nq = x.length / m;
    const dOut = new Float64Array(nq * k);
    const iOut = new Int32Array(nq * k);
    const q = new Float64Array(m);
    for (let t = 0; t < nq; t++) {
      for (let j = 0; j < m; j++) q[j] = x[t * m + j];
      this.querySingle(q, k, dOut, iOut, t * k);
    }
    return { d: dOut, i: iOut };
  }

  /** Two-dimensional convenience query. */
  queryXY(x: ArrayLike<number>, y: ArrayLike<number>, k: number): { d: Float64Array; i: Int32Array } {
    const p = new Float64Array(2 * x.length);
    for (let i = 0; i < x.length; i++) {
      p[2 * i] = x[i];
      p[2 * i + 1] = y[i];
    }
    return this.query(p, k);
  }

  private querySingle(x: Float64Array, kmax: number, dOut: Float64Array, iOut: Int32Array, off: number): void {
    const m = this.m;
    const data = this.data;
    const indices = this.indices;
    // nodeinfo: node, min_distance, side distances (m)
    const niNode: number[] = [];
    const niMin: number[] = [];
    const niSide: Float64Array[] = [];
    const alloc = (node: number, minDistance: number, side: Float64Array) => {
      niNode.push(node);
      niMin.push(minDistance);
      niSide.push(side);
      return niNode.length - 1;
    };
    const qh = new Heap(12);
    const neighbors = new Heap(kmax);
    let distanceUpperBound = Infinity;
    // first nodeinfo
    let ni1 = alloc(0, 0, new Float64Array(m));
    for (let i = 0; i < m; i++) {
      let s = 0;
      let t = x[i] - this.rawMaxes[i];
      if (t > s) s = t;
      else {
        t = this.rawMins[i] - x[i];
        if (t > s) s = t;
      }
      s = s * s;
      niMin[ni1] += s - niSide[ni1][i];
      niSide[ni1][i] = s;
    }
    const epsfac = 1.0; // eps = 0: 1 / (1 + 0)^2
    distanceUpperBound = distanceUpperBound * distanceUpperBound;
    for (;;) {
      const node = niNode[ni1];
      if (this.splitDim[node] === -1) {
        for (let i = this.start[node]; i < this.end[node]; i++) {
          const o = indices[i] * m;
          // sqeuclidean_distance_double: 4-way unrolled accumulators, then the tail
          const acc = [0, 0, 0, 0];
          let j = 0;
          for (; j + 4 <= m; j += 4) {
            for (let u = 0; u < 4; u++) {
              const df = data[o + j + u] - x[j + u];
              acc[u] += df * df;
            }
          }
          let d = acc[0] + acc[1] + acc[2] + acc[3];
          for (; j < m; j++) {
            const df = data[o + j] - x[j];
            d += df * df;
          }
          if (d < distanceUpperBound) {
            if (neighbors.n === kmax) neighbors.remove();
            neighbors.push(-d, indices[i]);
            if (neighbors.n === kmax) distanceUpperBound = -neighbors.pr[0];
          }
        }
        if (qh.n === 0) break;
        ni1 = qh.data[0];
        qh.remove();
      } else {
        const sd = this.splitDim[node];
        const split = this.split[node];
        if (niMin[ni1] > distanceUpperBound * epsfac) break;
        const ni2 = alloc(-1, niMin[ni1], Float64Array.from(niSide[ni1]));
        let side: number;
        if (x[sd] < split) {
          niNode[ni1] = this.less[node];
          niNode[ni2] = this.greater[node];
          side = split - x[sd];
        } else {
          niNode[ni1] = this.greater[node];
          niNode[ni2] = this.less[node];
          side = x[sd] - split;
        }
        side = side * side;
        niMin[ni2] += side - niSide[ni2][sd];
        niSide[ni2][sd] = side;
        let near = ni1;
        let far = ni2;
        if (niMin[near] > niMin[far]) {
          near = ni2;
          far = ni1;
        }
        ni1 = near;
        if (niMin[far] <= distanceUpperBound * epsfac) qh.push(niMin[far], far);
      }
    }
    // heapsort
    const nnb = neighbors.n;
    const sortedPr = new Float64Array(nnb);
    const sortedIdx = new Int32Array(nnb);
    for (let i = nnb - 1; i >= 0; i--) {
      sortedPr[i] = neighbors.pr[0];
      sortedIdx[i] = neighbors.data[0];
      neighbors.remove();
    }
    for (let i = 0; i < kmax; i++) {
      if (i >= nnb) {
        iOut[off + i] = this.n;
        dOut[off + i] = Infinity;
      } else {
        iOut[off + i] = sortedIdx[i];
        dOut[off + i] = Math.sqrt(-sortedPr[i]);
      }
    }
  }
}
