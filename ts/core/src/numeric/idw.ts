/**
 * photutils 3.0 ShepardIDWInterpolator(coordinates, values, leafsize=10) called with n_neighbors, power=1, eps=0,
 * regularization=0, conf_dist=1e-12, dtype=float, and Background2D._interpolate_grid, which uses it to fill the
 * excluded (NaN) boxes of the background mesh.
 */
import { KDTree } from "./kdtree.ts";
import { sumF64 } from "./stats.ts";

/**
 * Inverse-distance-weighted values at `positions` (row-major, m columns) from `coords` (row-major, m columns) and
 * `values` (as stored by photutils: the dtype of the input, e.g. float32 values). Result float64.
 */
export function shepardIDW(
  coords: ArrayLike<number>,
  values: ArrayLike<number>,
  positions: ArrayLike<number>,
  m: number,
  nNeighbors = 8,
  power = 1.0,
  confDist = 1e-12,
): Float64Array {
  const tree = new KDTree(coords, m, 10);
  const np = positions.length / m;
  const { d, i } = tree.query(positions, nNeighbors);
  const out = new Float64Array(np);
  if (nNeighbors === 1) {
    for (let p = 0; p < np; p++) out[p] = values[i[p]];
    return out;
  }
  const w = new Float64Array(nNeighbors);
  const wv = new Float64Array(nNeighbors);
  for (let p = 0; p < np; p++) {
    for (let k = 0; k < nNeighbors; k++) {
      const dist = d[p * nNeighbors + k];
      if (Number.isFinite(dist)) {
        // safe_distances ** power + regularization; numpy's power(x, 1.0) returns x
        const dp = power === 1.0 ? dist : dist ** power;
        w[k] = 1.0 / (dp + 0.0);
        wv[k] = w[k] * values[i[p * nNeighbors + k]];
      } else {
        w[k] = 0.0;
        wv[k] = 0.0 * values[0];
      }
    }
    const tot = sumF64(w);
    const ws = sumF64(wv);
    out[p] = tot > 0.0 ? ws / tot : Number.NaN;
    const d0 = d[p * nNeighbors];
    if (Number.isFinite(d0) && d0 <= confDist) out[p] = values[i[p * nNeighbors]];
  }
  return out;
}

/**
 * Background2D._interpolate_grid: NaN cells of a float32 mesh (ny x nx) replaced by IDW of the valid cells
 * (10 neighbours, power 1), cast back to float32. Returns the input itself when it has no NaN.
 */
export function fillMeshIDW(mesh: Float32Array, ny: number, nx: number, nNeighbors = 10): Float32Array {
  const good: number[] = [];
  const vals: number[] = [];
  const bad: number[] = [];
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const v = mesh[y * nx + x];
      if (Number.isNaN(v)) bad.push(y, x);
      else {
        good.push(y, x);
        vals.push(v);
      }
    }
  }
  if (bad.length === 0) return mesh;
  const filled = shepardIDW(good, vals, bad, 2, nNeighbors);
  const out = Float32Array.from(mesh);
  for (let k = 0; k < filled.length; k++) out[bad[2 * k] * nx + bad[2 * k + 1]] = filled[k];
  return out;
}
