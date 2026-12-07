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

describe("encodeJpeg", () => {
  it("RGB at quality 95 decodes back close to the input", async () => {
    const { decodeJpeg, encodeJpeg } = await import("../src/jpeg.ts");
    const w = 64;
    const h = 48;
    const px = Uint8Array.from({ length: w * h * 3 }, (_, i) => 128 + Math.round(60 * Math.sin(i / 37)));
    const back = await decodeJpeg(await encodeJpeg(px, w, h, 3, 95));
    expect([back.width, back.height, back.channels]).toEqual([w, h, 3]);
    let worst = 0;
    for (let i = 0; i < px.length; i++) worst = Math.max(worst, Math.abs(back.data[i] - px[i]));
    expect(worst).toBeLessThan(25);
  });
});
