import { describe, expect, it } from "vitest";
import { arange, linspace, median, percentile, pymod, pyRepr, pyRound, rint } from "../src/numeric/pymath.ts";
import { arr, expected, num } from "./expected.ts";

const E = expected("pymath");

describe("numpy/Python numerics", () => {
  it("arange: same length and bit-identical elements", () => {
    for (const c of E.arange)
      expect(Array.from(arange(c.args[0], c.args[1], c.args[2]))).toEqual(Array.from(arr(c.out)));
  });
  it("linspace: bit-identical", () => {
    for (const c of E.linspace)
      expect(Array.from(linspace(c.args[0], c.args[1], c.args[2]))).toEqual(Array.from(arr(c.out)));
  });
  it("median and percentile (linear): bit-identical", () => {
    for (const c of E.median) {
      const x = arr(c.x);
      expect(median(x)).toBe(num(c.median));
      E.qs.forEach((q: number, i: number) => {
        expect(percentile(x, q)).toBe(num(c.pct[i]));
      });
    }
  });
  it("round(x, nd) and rint: Python semantics", () => {
    for (const c of E.round) {
      const x = num(c.x);
      expect(rint(x) + 0).toBe(num(c.r0)); // Python round(x) is an int: no negative zero
      expect(pyRound(x, 1)).toBe(num(c.r1));
      expect(pyRound(x, 2)).toBe(num(c.r2));
      expect(pyRound(x, 3)).toBe(num(c.r3));
    }
    for (const c of E.rint) expect(rint(num(c.x))).toBe(num(c.r));
  });
  it("float modulo with the sign of the divisor", () => {
    for (const c of E.mod) expect(pymod(num(c.a), num(c.b))).toBe(num(c.r));
  });
  it("repr(float)", () => {
    for (const c of E.repr) expect(pyRepr(num(c.x))).toBe(c.s);
  });
});
