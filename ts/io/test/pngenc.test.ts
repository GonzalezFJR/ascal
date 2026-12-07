import { describe, expect, it } from "vitest";
import { decodePng } from "../src/png.ts";
import { encodePng } from "../src/pngenc.ts";

describe("encodePng", () => {
  for (const [w, h, ch] of [
    [1, 1, 1],
    [37, 23, 1],
    [64, 5, 3],
  ] as const)
    it(`${w}x${h}, ${ch} channel(s): decodes back to the same pixels`, async () => {
      const px = Uint8Array.from({ length: w * h * ch }, (_, i) => (i * 7919 + 13) % 256);
      const back = await decodePng(await encodePng(px, w, h, ch));
      expect([back.width, back.height, back.channels]).toEqual([w, h, ch]);
      expect(Array.from(back.data)).toEqual(Array.from(px));
    });
});
