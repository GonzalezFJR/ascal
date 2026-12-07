import { describe, expect, it } from "vitest";
import { fillMeshIDW } from "../src/numeric/idw.ts";
import { KDTree } from "../src/numeric/kdtree.ts";
import { curveFit } from "../src/numeric/lm.ts";
import { convolve, maximumFilter, nanmedianFilter3x3, splineFilterReflect, zoomMesh } from "../src/numeric/ndimage.ts";
import { medianOfF32, nanmedianF64, nanstdF32, sigmaClipRow, sumF32, sumF64 } from "../src/numeric/stats.ts";
import { arr, expected, maxAbsDiff, num } from "./expected.ts";

const f32 = (v: unknown[]) => Float32Array.from(v, num);

/** bit-identical, NaN matching NaN */
function same(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i]) && !(a[i] === b[i])) return false;
  return true;
}

function firstDiff(a: ArrayLike<number>, b: ArrayLike<number>): string {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (!Object.is(a[i], b[i]) && !(a[i] === b[i])) return `#${i}: ${a[i]} vs ${b[i]}`;
  return `length ${a.length} vs ${b.length}`;
}

describe("cKDTree", () => {
  for (const c of expected<any[]>("kdtree")) {
    it(`${c.name}: build permutation, distances and indices identical`, () => {
      const t = new KDTree(arr(c.data), c.m, c.leafsize);
      expect(Array.from(t.indices)).toEqual(c.indices);
      const r = t.query(arr(c.query), c.k);
      expect(Array.from(r.i)).toEqual(c.i);
      expect(same(r.d, arr(c.d)), firstDiff(r.d, arr(c.d))).toBe(true);
    });
  }
});

describe("curve_fit (MINPACK lmdif)", () => {
  const cases = expected<any[]>("lm");
  const half = 8;
  const xx: number[] = [];
  const yy: number[] = [];
  for (let y = -half; y <= half; y++)
    for (let x = -half; x <= half; x++) {
      xx.push(x);
      yy.push(y);
    }
  const gauss = (p: Float64Array) =>
    xx.map((x, i) => {
      const dx = x - p[1];
      const dy = yy[i] - p[2];
      return p[0] * Math.exp(-(dx * dx + dy * dy) / (2 * p[3] * p[3])) + p[4];
    });

  // estimate_fwhm keeps a fit when p[0] > 0, 0.4 < |sigma| < half / 2 and the centre is within 2 px
  const accepted = (p: ArrayLike<number>) =>
    p[0] > 0 && Math.abs(p[3]) > 0.4 && Math.abs(p[3]) < half / 2 && Math.hypot(p[1], p[2]) < 2;

  it("same outcome and acceptance; accepted fits agree to 1e-6, nfev ±1", () => {
    let worst = 0;
    let nAccepted = 0;
    for (const c of cases) {
      const r = curveFit(gauss, arr(c.c), arr(c.p0), c.maxfev);
      expect(r === null).toBe(c.p === null);
      if (r === null) continue;
      const p = arr(c.p);
      expect(accepted(r.popt)).toBe(accepted(p));
      if (!accepted(p)) continue; // pure-noise fits are ill-conditioned: 1-ulp differences in exp grow
      nAccepted++;
      for (let i = 0; i < 5; i++) worst = Math.max(worst, Math.abs(r.popt[i] - p[i]) / Math.max(1, Math.abs(p[i])));
      // ier may switch between 2 (xtol) and 3 (ftol and xtol): both are success
      expect(Math.abs(r.nfev - c.nfev)).toBeLessThanOrEqual(1);
    }
    expect(nAccepted).toBeGreaterThan(30);
    // V8's exp differs from glibc's in the last bit; the measured FWHM tolerance is 0.1 %
    expect(worst).toBeLessThan(1e-6);
  });
});

describe("stats", () => {
  const s = expected<any>("stats");

  it("astropy SigmaClip fast path: bounds and clipped pixels identical; nanmedian/nanstd float32", () => {
    for (const c of s.clip) {
      const [rows, n] = c.shape;
      const data = f32(c.data);
      const nan: number[] = [];
      for (let r = 0; r < rows; r++) {
        const row = data.subarray(r * n, (r + 1) * n);
        const [lo, hi] = sigmaClipRow(row);
        expect(Object.is(lo, num(c.lo[r])) || lo === num(c.lo[r]), `lo row ${r}`).toBe(true);
        expect(Object.is(hi, num(c.hi[r])) || hi === num(c.hi[r]), `hi row ${r}`).toBe(true);
        for (let i = 0; i < n; i++) if (Number.isNaN(row[i])) nan.push(r * n + i);
        expect(medianOfF32(row, { nan: true })).toEqual(num(c.median[r]));
        expect(nanstdF32(row)).toEqual(num(c.std[r]));
      }
      expect(nan).toEqual(c.nan);
    }
  });

  it("numpy pairwise sums (float32 and float64) identical", () => {
    for (const c of s.sum) {
      const x = f32(c.x);
      expect(sumF32(x)).toBe(num(c.s32));
      expect(sumF64(Float64Array.from(x))).toBe(num(c.s64));
    }
  });

  it("median / nanmedian identical", () => {
    for (const c of s.median) {
      const x = f32(c.x);
      expect(medianOfF32(x, { nan: true })).toEqual(num(c.nanmedian));
      expect(medianOfF32(x)).toEqual(num(c.median));
      expect(nanmedianF64(Float64Array.from(x))).toEqual(num(c.nanmedian64));
    }
  });
});

describe("ndimage", () => {
  const nd = expected<any>("ndimage");
  const [h, w] = nd.convolve.shape;
  const img = { data: f32(nd.convolve.img), width: w, height: h };

  it("convolve (mode constant) identical", () => {
    const out = convolve(img, arr(nd.convolve.k), 7, 7, 0.0);
    const exp = f32(nd.convolve.out);
    expect(same(out, exp), firstDiff(out, exp)).toBe(true);
  });

  it("maximum_filter (box, mode constant) identical", () => {
    for (const c of nd.maximum) {
      const out = maximumFilter(img, c.size[0], c.size[1], 0.0);
      expect(same(out, f32(c.out))).toBe(true);
    }
  });

  it("generic_filter(nanmedian, 3x3, constant NaN) identical", () => {
    const [ny, nx] = nd.nanmedian3.shape;
    const out = nanmedianFilter3x3(f32(nd.nanmedian3.mesh), ny, nx);
    expect(same(out, f32(nd.nanmedian3.out)), firstDiff(out, f32(nd.nanmedian3.out))).toBe(true);
  });

  it("spline prefilter and photutils zoom interpolator", () => {
    for (const c of nd.zoom) {
      const [ny, nx] = c.shape;
      const mesh = f32(c.mesh);
      const coef = splineFilterReflect(mesh, ny, nx);
      expect(maxAbsDiff(coef, arr(c.coef))).toBeLessThan(1e-12);
      const out = zoomMesh(mesh, ny, nx, c.box[0], c.box[1], c.out_shape[0], c.out_shape[1]);
      const exp = f32(c.out);
      expect(same(out, exp), firstDiff(out, exp)).toBe(true);
    }
  });

  it("Background2D mesh IDW fill (10 neighbours, power 1) identical", () => {
    for (const c of nd.idw) {
      const [ny, nx] = c.shape;
      const out = fillMeshIDW(f32(c.mesh), ny, nx);
      const exp = f32(c.out);
      expect(same(out, exp), firstDiff(out, exp)).toBe(true);
    }
  });
});
