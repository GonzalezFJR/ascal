/** Synthetic frames shared with ts/parity/unit/make_detect.py. */

/** The integer recipe of make_detect.py's synth(). */
export function synth(w: number, h: number, cx: number, cy: number, r: number, bright = 180): Float32Array {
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
