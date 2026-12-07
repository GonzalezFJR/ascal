import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { contourArea, findExternalContours, minEnclosingCircle } from "../src/cv/contours.ts";
import { gaussianBlurF32, gaussianKernel, gaussianKsize } from "../src/cv/gauss.ts";
import { resizeAreaF32 } from "../src/cv/resize.ts";
import { background2D, backgroundImage } from "../src/detect/background.ts";
import { discMask, skyDisc } from "../src/detect/disc.ts";
import { arr, expected } from "./expected.ts";

const cases = expected<any>("detect");
const sha = (a: ArrayBufferView) =>
  createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");

/** First differing element, for a readable failure. */
function firstDiff(a: Float32Array, values: unknown[]): string {
  const e = Float32Array.from(arr(values));
  const i = a.findIndex((v, k) => !Object.is(v, e[k]));
  return i < 0 ? "same" : `#${i}: ${a[i]} vs ${e[i]}`;
}

/** The integer recipe of make_detect.py's synth(). */
function synth(w: number, h: number, cx: number, cy: number, r: number, bright = 180): Float32Array {
  const g = new Float32Array(w * h);
  const pymod = (a: number, b: number) => ((a % b) + b) % b;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d2 = (x - cx) ** 2 + (y - cy) ** 2;
      g[y * w + x] =
        d2 <= r * r
          ? bright + pymod(x * 31 + y * 17, 13) - pymod(Math.floor(d2 / (4 * r + 1)), 7)
          : 20 + pymod(x * 13 + y * 7, 11);
    }
  return g;
}

describe("cv2.resize INTER_AREA (float32)", () => {
  for (const c of cases.resize)
    it(`${c.w}x${c.h} -> ${c.dw}x${c.dh}`, () => {
      const out = resizeAreaF32(Float32Array.from(arr(c.src)), c.w, c.h, c.dw, c.dh);
      if (sha(out) !== c.sha256) expect(firstDiff(out, c.values)).toBe("same");
      expect(sha(out)).toBe(c.sha256);
    });
});

describe("cv2.getGaussianKernel", () => {
  for (const c of cases.kernel)
    it(`n=${c.n} sigma=${c.sigma}`, () => {
      expect(gaussianKsize(c.sigma, false)).toBe(c.n);
      const k = gaussianKernel(c.n, c.sigma);
      expect(Array.from(k)).toEqual(Array.from(arr(c.k64)));
      expect(Array.from(Float32Array.from(k))).toEqual(Array.from(arr(c.k32)));
    });
});

describe("cv2.GaussianBlur (float32, AVX2)", () => {
  for (const c of cases.blur)
    for (const r of c.runs)
      it(`${c.w}x${c.h} sigma=${r.sigma}`, () => {
        const out = gaussianBlurF32(Float32Array.from(arr(c.src)), c.w, c.h, r.sigma);
        if (sha(out) !== r.sha256 && r.values) expect(firstDiff(out, r.values)).toBe("same");
        expect(sha(out)).toBe(r.sha256);
      });
});

describe("cv2.findContours (RETR_EXTERNAL, CHAIN_APPROX_SIMPLE), contourArea, minEnclosingCircle", () => {
  for (const [i, c] of cases.contours.entries())
    it(`mask ${i} (${c.w}x${c.h})`, () => {
      const cs = findExternalContours(c.img, c.w, c.h);
      expect(cs.map((p) => Array.from(p))).toEqual(c.contours);
      expect(cs.map(contourArea)).toEqual(c.area);
      expect(cs.map((p) => minEnclosingCircle(p))).toEqual(c.circle);
    });
  for (const c of cases.circle)
    it(`minEnclosingCircle of ${c.pts.length / 2} points`, () => {
      expect(minEnclosingCircle(Int32Array.from(c.pts))).toEqual(c.circle);
    });
});

describe("sky_disc and disc_mask", () => {
  for (const c of cases.disc)
    it(`${c.w}x${c.h}${c.flat !== undefined ? " flat" : ` disc (${c.cx}, ${c.cy}, ${c.r})`}`, () => {
      const g = c.flat !== undefined ? new Float32Array(c.w * c.h).fill(c.flat) : synth(c.w, c.h, c.cx, c.cy, c.r);
      if (c.gray_sha256) expect(sha(g)).toBe(c.gray_sha256);
      const d = skyDisc(g, c.w, c.h);
      expect(d).toEqual(c.disc);
      if (c.mask_sha256) {
        const m = discMask(c.w, c.h, d[0], d[1], d[2], 0.02 * d[2]);
        expect(m.reduce((s, v) => s + v, 0)).toBe(c.mask_count);
        expect(sha(m)).toBe(c.mask_sha256);
      }
    });
});

/** The integer recipe of make_detect.py's synth_bkg(). */
function synthBkg(w: number, h: number, kind: string): { v: Float32Array; mask: Uint8Array | null } {
  const v = new Float32Array(w * h);
  const mask = kind === "mask" || kind === "mask_nan" ? new Uint8Array(w * h) : null;
  const pyDiv = (a: number, b: number) => Math.floor(a / b);
  const r = Math.floor(Math.min(w, h) / 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let val = 100 + ((x * 7919 + y * 104729 + ((x * y) % 97)) % 41) - 20 + pyDiv(x, 9) - pyDiv(y, 13);
      if ((x * 31 + y * 17) % 211 === 0) val += 500;
      if ((kind === "nan" || kind === "mask_nan") && (x * 13 + y * 7) % 29 === 0) val = Number.NaN;
      v[y * w + x] = val;
      if (mask) mask[y * w + x] = (x - Math.floor(w / 3)) ** 2 + (y - Math.floor(h / 2)) ** 2 < r * r ? 1 : 0;
    }
  return { v, mask };
}

describe("photutils Background2D", () => {
  const same = (a: Float32Array, e: unknown[]) => {
    const ee = Float32Array.from(arr(e));
    return a.length === ee.length && a.every((v, i) => Object.is(v, ee[i]));
  };
  for (const c of cases.background)
    it(`${c.w}x${c.h} box ${c.box} ${c.kind}`, () => {
      const { v, mask } = synthBkg(c.w, c.h, c.kind);
      expect(sha(v)).toBe(c.gray_sha256);
      if (mask) expect(sha(mask)).toBe(c.mask_sha256);
      const b = background2D(v, c.w, c.h, c.box, mask);
      expect(Array.from(b.nGood)).toEqual(c.n_good);
      expect(same(b.boxStats, c.box_stats)).toBe(true);
      expect(same(b.boxRms, c.box_rms)).toBe(true);
      expect(same(b.mesh, c.mesh)).toBe(true);
      expect(same(b.rmsMesh, c.rms_mesh)).toBe(true);
      expect([b.backgroundMedian, b.backgroundRmsMedian]).toEqual([c.median, c.rms_median]);
      expect(sha(backgroundImage(b))).toBe(c.background_sha256);
    });
});
