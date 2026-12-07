import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { daoKernel, daoStarFinder } from "../src/detect/daofind.ts";
import { discMask } from "../src/detect/disc.ts";
import { detectStars, estimateFwhm } from "../src/detect/stars.ts";
import { exp, fma, fmaExact } from "../src/numeric/libm.ts";
import { arr, expected } from "./expected.ts";

const cases = expected<any>("detect");
const sha = (a: ArrayBufferView) =>
  createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");

/** Values equal one by one (NaN equal to NaN); the first difference otherwise. */
function same(a: ArrayLike<number>, values: unknown[]): string {
  const e = arr(values);
  if (a.length !== e.length) return `${a.length} values vs ${e.length}`;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], e[i])) return `#${i}: ${a[i]} vs ${e[i]}`;
  return "same";
}

/** The integer recipe of make_detect.py's synth_stars(). */
function synthStars(w: number, h: number, n: number, bg = 100, wide = 1): Float32Array {
  const v = new Float64Array(w * h);
  const fd = (a: number, b: number) => Math.floor(a / b);
  const pm = (a: number, b: number) => ((a % b) + b) % b;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) v[y * w + x] = bg + ((x * 31 + y * 17) % 13) + fd(x, 50) - fd(y, 70);
  for (let k = 0; k < n; k++) {
    const sx2 = pm(k * 7919 * 13 + 5, 2 * w + 6) - 3;
    const sy2 = pm(k * 104729 * 7 + 11, 2 * h + 6) - 3;
    const b = 40 + ((k * 37) % 200);
    const s = (2 + (k % 3)) * wide;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const d2 = (2 * x - sx2) ** 2 + (2 * y - sy2) ** 2;
        v[y * w + x] += fd(b * 256, 256 + fd(fd(64, s) * d2, s));
      }
  }
  return Float32Array.from(v);
}

describe("glibc exp and fma", () => {
  it("exp matches np.exp bit for bit", () => {
    const x = arr(cases.exp.x);
    expect(same(x.map(exp), cases.exp.exp)).toBe("same");
  });
  it("fma: exact ties broken by the low part", () => {
    // 1 + 2^-52 + 2^-53 is a tie; the extra 2^-80 breaks it upwards, its absence keeps it even
    const a = 1 + 2 ** -26;
    const b = 1 + 2 ** -27;
    const c = 2 ** -53 - 2 ** -26 - 2 ** -27 + 2 ** -80;
    expect(fma(a, b, c)).toBe(fmaExact(a, b, c));
    expect(fma(3, 1 / 3, -1)).toBe(fmaExact(3, 1 / 3, -1));
    // libm: the exact product does not overflow before the infinite addend; underflow keeps the sign
    expect(fma(1e300, 1e10, Number.NEGATIVE_INFINITY)).toBe(Number.NEGATIVE_INFINITY);
    expect(fma(1e300, 1e10, -1e300)).toBe(fmaExact(1e300, 1e10, -1e300));
    expect(Object.is(fma(-1e-200, 1e-200, 0), -0)).toBe(true);
    expect(fma(1e-200, 1e-200, 1e-310)).toBe(fmaExact(1e-200, 1e-200, 1e-310));
  });
});

describe("DAOStarFinder kernel", () => {
  for (const c of cases.dao_kernel)
    it(`fwhm ${c.fwhm}`, () => {
      const k = daoKernel(c.fwhm);
      expect([k.ny, k.nx]).toEqual(c.shape);
      expect(Array.from(k.mask)).toEqual(c.mask);
      expect(k.nPixels).toBe(c.n_pixels);
      expect(k.xSigma).toBe(c.x_sigma);
      expect(same(k.unmasked, c.unmasked)).toBe("same");
      expect(same(k.data, c.data)).toBe("same");
      expect(k.relErr).toBe(c.rel_err);
    });
});

describe("DAOStarFinder", () => {
  for (const c of cases.daofind)
    it(`${c.w}x${c.h} fwhm ${c.fwhm}`, () => {
      const g = synthStars(c.w, c.h, c.n, 100, c.wide);
      expect(sha(g)).toBe(c.gray_sha256);
      const v = g.map((x) => x - 100);
      const t = daoStarFinder(v, c.w, c.h, {
        fwhm: c.fwhm,
        threshold: c.threshold,
        sharpnessRange: c.sharpness_range,
        roundnessRange: c.roundness_range,
      });
      for (const col of ["x_centroid", "y_centroid", "sharpness", "roundness1", "roundness2", "peak", "flux"] as const)
        expect(`${col}: ${same(t ? t[col] : [], c[col])}`).toBe(`${col}: same`);
    });
});

describe("detect_stars", () => {
  for (const c of cases.stars)
    it(`${c.w}x${c.h} ${JSON.stringify(c.kw)}`, () => {
      const g = synthStars(c.w, c.h, c.n, 100, c.wide);
      const mask = c.disc ? discMask(c.w, c.h, c.disc[0], c.disc[1], c.disc[2], 0.02 * c.disc[2]) : null;
      const kw = c.kw;
      const d = detectStars(g, c.w, c.h, {
        mask,
        fwhm: kw.fwhm,
        thresholdSigma: kw.threshold_sigma,
        boxSize: kw.box_size,
        sharpness: kw.sharpness,
        roundness: kw.roundness,
        tiles: kw.tiles,
        overlap: kw.overlap,
      });
      for (const col of ["x", "y", "flux", "peak"] as const)
        expect(`${col}: ${same(d[col], c[col])}`).toBe(`${col}: same`);
      expect([d.background, d.noise]).toEqual([c.background, c.noise]);
    });
});

describe("estimate_fwhm", () => {
  for (const c of cases.fwhm)
    it(`${c.w}x${c.h} disc ${c.disc}`, () => {
      const g = synthStars(c.w, c.h, c.n, 100, c.wide);
      expect(estimateFwhm(g, c.w, c.h, c.disc, 40)).toEqual([c.fwhm, c.n_fit]);
    });
});
