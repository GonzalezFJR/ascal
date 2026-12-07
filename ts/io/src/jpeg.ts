/**
 * JPEG decoding with libjpeg-turbo compiled to wasm (vendor/libjpeg-turbo/build.sh), bit-identical to
 * cv2.imread(path, IMREAD_UNCHANGED): ISLOW IDCT, fancy upsampling, no EXIF rotation. Also an encoder for the
 * display image of the web app.
 */

import type { Pixels } from "./gray.ts";
import type { JpegModule } from "./wasm/jpeg.mjs";
import createModule from "./wasm/jpeg.mjs";

let modulePromise: Promise<JpegModule> | null = null;

function jpegModule(): Promise<JpegModule> {
  modulePromise ??= createModule();
  return modulePromise;
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Decoded 8-bit samples: 1 channel (greyscale) or 3 (RGB). */
export async function decodeJpeg(bytes: Uint8Array): Promise<Pixels> {
  const m = await jpegModule();
  const ptr = m._malloc(bytes.length);
  try {
    m.HEAPU8.set(bytes, ptr);
    if (m._aj_decode(ptr, bytes.length) !== 0) throw new Error(`JPEG: ${m.UTF8ToString(m._aj_error())}`);
    const width = m._aj_width();
    const height = m._aj_height();
    const channels = m._aj_channels();
    const p = m._aj_pixels();
    const data = m.HEAPU8.slice(p, p + width * height * channels);
    m._aj_free();
    return { data, width, height, channels, order: "rgb" };
  } finally {
    m._free(ptr);
  }
}

/** JPEG bytes of 8-bit pixels (1 channel grey or 3 RGB), libjpeg defaults at the given quality (display images). */
export async function encodeJpeg(
  pixels: Uint8Array,
  width: number,
  height: number,
  channels: 1 | 3,
  quality = 90,
): Promise<Uint8Array> {
  const m = await jpegModule();
  const ptr = m._malloc(pixels.length);
  try {
    m.HEAPU8.set(pixels, ptr);
    if (m._aj_encode(ptr, width, height, channels, quality) !== 0)
      throw new Error(`JPEG: ${m.UTF8ToString(m._aj_error())}`);
    const o = m._aj_enc_out();
    const out = m.HEAPU8.slice(o, o + m._aj_enc_size());
    m._aj_enc_free();
    return out;
  } finally {
    m._free(ptr);
  }
}
