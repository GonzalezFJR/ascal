import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { distanceChamferF32, distanceTransformL2x3 } from "../src/cv/distance.ts";
import { uniqueMutual } from "../src/match.ts";
import { lstsq } from "../src/numeric/linalg.ts";
import { argsortNumpyQuick } from "../src/numeric/npsort.ts";
import { pyFixed } from "../src/numeric/pymath.ts";
import { arr, expected } from "./expected.ts";

const cases = expected<any>("match");
const sha = (a: ArrayBufferView) =>
  createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");

describe("np.argsort (int16, default kind): numpy's order of ties", () => {
  for (const c of cases.argsort)
    it(`n = ${c.a.length}`, () => expect(Array.from(argsortNumpyQuick(Int16Array.from(c.a)))).toEqual(c.argsort));
});

describe("cv2.distanceTransform(DIST_L2, 3)", () => {
  for (const c of cases.distance) {
    const img = new Uint8Array(c.w * c.h).fill(255);
    for (const z of c.zeros) img[z] = 0;
    it(`${c.w}x${c.h}: OpenCV's fixed-point path identical`, () =>
      expect(sha(distanceTransformL2x3(img, c.w, c.h))).toBe(c.opencv_sha256));
    if (c.ipp)
      it(`${c.w}x${c.h}: float32 model of IPP within 4 ulp`, () => {
        const d = distanceChamferF32(img, c.w, c.h);
        const e = Float32Array.from(arr(c.ipp));
        for (let i = 0; i < d.length; i++)
          expect(Math.abs(d[i] - e[i])).toBeLessThanOrEqual(4 * 2 ** (Math.floor(Math.log2(Math.max(e[i], 1))) - 23));
      });
  }
});

describe("unique_mutual", () => {
  for (const c of cases.unique_mutual)
    it(`${c.pred.length} predictions, ${c.det.length} detections, radius ${c.radius}`, () => {
      const p = arr(c.pred.flat());
      const d = arr(c.det.flat());
      const [i, j] = uniqueMutual(
        p.filter((_, k) => k % 2 === 0),
        p.filter((_, k) => k % 2 === 1),
        d.filter((_, k) => k % 2 === 0),
        d.filter((_, k) => k % 2 === 1),
        c.radius,
      );
      expect([Array.from(i), Array.from(j)]).toEqual([c.i, c.j]);
    });
});

describe("np.linalg.lstsq", () => {
  for (const c of cases.lstsq)
    it(`${c.m} x ${c.n}`, () => {
      const x = lstsq(arr(c.A.flat()), c.m, c.n, arr(c.b));
      const e = arr(c.x);
      for (let k = 0; k < c.n; k++) expect(Math.abs(x[k] - e[k])).toBeLessThan(1e-12 * Math.max(1, Math.abs(e[k])));
    });
});

describe("format(x, '.Nf')", () => {
  it("Python's rounding of exact ties", () => {
    for (const c of cases.fixed) expect(`${c.x} ${c.d}: ${pyFixed(c.x, c.d)}`).toBe(`${c.x} ${c.d}: ${c.s}`);
  });
});
