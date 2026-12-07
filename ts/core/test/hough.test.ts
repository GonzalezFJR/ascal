import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { gaussianBlurU8 } from "../src/cv/gauss.ts";
import { houghCircles } from "../src/cv/hough.ts";
import { robustDiscCandidates } from "../src/detect/hough.ts";
import { hypot, log1p } from "../src/numeric/libm.ts";
import { percentileF32 } from "../src/numeric/stats.ts";
import { arr, expected } from "./expected.ts";
import { synth } from "./synth.ts";

const cases = expected<any>("detect");
const sha = (a: ArrayBufferView) =>
  createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");

function same(a: ArrayLike<number>, values: ArrayLike<number>): string {
  if (a.length !== values.length) return `${a.length} values vs ${values.length}`;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], values[i])) return `#${i}: ${a[i]} vs ${values[i]}`;
  return "same";
}

describe("glibc log1p, correctly rounded hypot", () => {
  it("log1p matches np.log1p", () => {
    const c = cases.libm;
    expect(same(arr(c.log1p_x).map(log1p), arr(c.log1p))).toBe("same");
  });
  it("hypot matches Python's math.hypot", () => {
    const c = cases.libm;
    const a = arr(c.hypot_a);
    const b = arr(c.hypot_b);
    expect(
      same(
        a.map((v, i) => hypot(v, b[i])),
        arr(c.hypot),
      ),
    ).toBe("same");
  });
});

describe("np.percentile on float32", () => {
  for (const c of cases.percentile)
    it(`n = ${c.v.length}`, () => expect(same(percentileF32(arr(c.v), c.q), arr(c.p))).toBe("same"));
});

describe("cv2.GaussianBlur uint8 (fixed point)", () => {
  for (const c of cases.blur_u8)
    it(`${c.w}x${c.h} sigma ${c.sigma}`, () =>
      expect(same(gaussianBlurU8(Uint8Array.from(c.src), c.w, c.h, c.sigma), c.dst)).toBe("same"));
});

/** The integer recipe of make_detect.py's hough_circle_image(). */
function circleImage(cx: number, cy: number, r: number): Uint8Array {
  const w = 400;
  const h = 300;
  const img = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      img[y * w + x] = ((x - cx) ** 2 + (y - cy) ** 2 <= r * r ? 200 : 30) + ((x * 7919 + y * 104729) % 41) - 20;
  return gaussianBlurU8(img, w, h, 2);
}

describe("cv2.HoughCircles (HOUGH_GRADIENT)", () => {
  for (const c of cases.hough_circles)
    it(`circle (${c.cx}, ${c.cy}, ${c.r}) param2 ${c.kw.param2}`, () => {
      const img = circleImage(c.cx, c.cy, c.r);
      expect(sha(img)).toBe(c.img_sha256);
      expect(houghCircles(img, 400, 300, c.kw)).toEqual(c.circles);
    });
});

describe("robust_disc_candidates", () => {
  for (const c of cases.hough)
    it(`${c.w}x${c.h} disc (${c.cx}, ${c.cy}, ${c.r})`, () => {
      const g = synth(c.w, c.h, c.cx, c.cy, c.r);
      expect(sha(g)).toBe(c.gray_sha256);
      expect(robustDiscCandidates(g, c.w, c.h, 4)).toEqual(c.candidates);
    });
});
