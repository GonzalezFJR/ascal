/**
 * photutils 3.0 Background2D(data, box_size, bkg_estimator=MedianBackground(), mask=mask) with its defaults
 * (SigmaClip(sigma=3, maxiters=10), exclude_percentile=10, filter_size=(3, 3), StdBackgroundRMS, IDW fill of the
 * excluded boxes, cubic-spline zoom), on float32 data.
 *
 * Box pixel order matters (Wirth's selection and the pairwise sums depend on it), so the boxes are assembled as
 * photutils does: core boxes row-major; partial boxes of the last row column by column; partial boxes of the last
 * column column by column; the corner box row-major, clipped by astropy's axis=None path.
 */
import { fillMeshIDW } from "../numeric/idw.ts";
import { nanmedianFilter3x3, zoomMesh } from "../numeric/ndimage.ts";
import { medianOfF32, nanstdF32, sigmaClipRow } from "../numeric/stats.ts";

const f32 = Math.fround;

export interface Background2D {
  /** mesh shape */
  ny: number;
  nx: number;
  box: [by: number, bx: number];
  /** per-box statistics before filling (NaN for excluded boxes), float32 */
  boxStats: Float32Array;
  boxRms: Float32Array;
  nGood: Int32Array;
  /** background_mesh and background_rms_mesh (filled and 3x3 median filtered) */
  mesh: Float32Array;
  rmsMesh: Float32Array;
  backgroundMedian: number;
  backgroundRmsMedian: number;
  width: number;
  height: number;
}

/** Statistics of one box (values in photutils' order; masked pixels already NaN). */
function boxStatsFast(row: Float32Array, threshold: number, scratch: Float64Array): [number, number, number] {
  sigmaClipRow(row, 3.0, 10, scratch);
  let ngood = 0;
  for (let i = 0; i < row.length; i++) if (!Number.isNaN(row[i])) ngood++;
  if (ngood <= threshold) return [Number.NaN, Number.NaN, ngood];
  return [medianOfF32(row, { nan: true }), nanstdF32(row), ngood];
}

/** astropy SigmaClip(sigma=3, maxiters=10)(data, axis=None, masked=False): the finite values that survive. */
function sigmaClipNoAxis(values: Float32Array): Float32Array {
  let filtered = values.filter((v) => Number.isFinite(v));
  let nchanged = 1;
  let iteration = 0;
  while (nchanged !== 0 && iteration < 10) {
    iteration++;
    const size = filtered.length;
    // float32 scalars: cen - std * 3.0 in float32 (NEP 50)
    const cen = medianOfF32(filtered, { nan: true });
    const std = nanstdF32(filtered);
    const lo = f32(cen - f32(std * 3.0));
    const hi = f32(cen + f32(std * 3.0));
    filtered = filtered.filter((v) => v >= lo && v <= hi);
    nchanged = size - filtered.length;
  }
  return filtered;
}

function boxStatsNoAxis(values: Float32Array, threshold: number): [number, number, number] {
  const kept = sigmaClipNoAxis(values);
  const ngood = kept.length;
  if (ngood <= threshold) return [Number.NaN, Number.NaN, ngood];
  return [medianOfF32(kept, { nan: true }), nanstdF32(kept), ngood];
}

/**
 * Background2D on `data` (height x width, float32). `mask`: 1 where a pixel is excluded (photutils' mask); non-finite
 * pixels are excluded too.
 */
export function background2D(
  data: Float32Array,
  width: number,
  height: number,
  boxSize: number | [number, number],
  mask?: Uint8Array | null,
): Background2D {
  const [by, bx] = typeof boxSize === "number" ? [boxSize, boxSize] : boxSize;
  if (!(by > 0 && bx > 0 && by <= height && bx <= width)) throw new Error(`box_size ${by}x${bx} out of range`);
  let anyFinite = false;
  for (let i = 0; i < data.length && !anyFinite; i++) if (Number.isFinite(data[i])) anyFinite = true;
  if (!anyFinite) throw new Error("Input data contains all non-finite (NaN or infinity) values.");
  const masked = (i: number) => (mask ? mask[i] !== 0 : false) || !Number.isFinite(data[i]);
  const value = (y: number, x: number) => {
    const i = y * width + x;
    return masked(i) ? Number.NaN : data[i];
  };
  const threshold = (1 - 10.0 / 100.0) * (by * bx);
  const nby = Math.floor(height / by);
  const nbx = Math.floor(width / bx);
  const y1 = nby * by;
  const x1 = nbx * bx;
  const extraRow = y1 < height;
  const extraCol = x1 < width;
  const ny = nby + (extraRow ? 1 : 0);
  const nx = nbx + (extraCol ? 1 : 0);
  const boxStats = new Float32Array(ny * nx);
  const boxRms = new Float32Array(ny * nx);
  const nGood = new Int32Array(ny * nx);
  const put = (iy: number, ix: number, s: [number, number, number]) => {
    boxStats[iy * nx + ix] = s[0];
    boxRms[iy * nx + ix] = s[1];
    nGood[iy * nx + ix] = s[2];
  };
  const scratch = new Float64Array(by * bx);
  // core boxes, row-major inside each box
  const row = new Float32Array(by * bx);
  for (let iy = 0; iy < nby; iy++)
    for (let ix = 0; ix < nbx; ix++) {
      let k = 0;
      for (let r = 0; r < by; r++) for (let c = 0; c < bx; c++) row[k++] = value(iy * by + r, ix * bx + c);
      put(iy, ix, boxStatsFast(row, threshold, scratch));
    }
  const ry = height - y1;
  const cx = width - x1;
  if (extraRow) {
    const part = new Float32Array(bx * ry);
    for (let ix = 0; ix < nbx; ix++) {
      let k = 0;
      for (let c = 0; c < bx; c++) for (let r = 0; r < ry; r++) part[k++] = value(y1 + r, ix * bx + c);
      put(nby, ix, boxStatsFast(part, threshold, scratch));
    }
  }
  if (extraCol) {
    const part = new Float32Array(cx * by);
    for (let iy = 0; iy < nby; iy++) {
      let k = 0;
      for (let c = 0; c < cx; c++) for (let r = 0; r < by; r++) part[k++] = value(iy * by + r, x1 + c);
      put(iy, nbx, boxStatsFast(part, threshold, scratch));
    }
  }
  if (extraRow && extraCol) {
    const corner = new Float32Array(ry * cx);
    let k = 0;
    for (let r = 0; r < ry; r++) for (let c = 0; c < cx; c++) corner[k++] = value(y1 + r, x1 + c);
    put(nby, nbx, boxStatsNoAxis(corner, threshold));
  }
  if (boxStats.every((v) => Number.isNaN(v)))
    throw new Error(`All boxes contain <= ${threshold} unmasked or finite pixels.`);
  const mesh = nanmedianFilter3x3(fillMeshIDW(boxStats, ny, nx), ny, nx);
  const rmsMesh = nanmedianFilter3x3(fillMeshIDW(boxRms, ny, nx), ny, nx);
  return {
    ny,
    nx,
    box: [by, bx],
    boxStats,
    boxRms,
    nGood,
    mesh,
    rmsMesh,
    backgroundMedian: medianOfF32(mesh),
    backgroundRmsMedian: medianOfF32(rmsMesh),
    width,
    height,
  };
}

/** Background2D.background (rows [r0, r1) if given): the zoomed mesh, float32. */
export function backgroundImage(b: Background2D, rows?: [number, number]): Float32Array {
  return zoomMesh(b.mesh, b.ny, b.nx, b.box[0], b.box[1], b.height, b.width, rows);
}
