/**
 * JPEG decoding with libjpeg-turbo compiled to wasm (vendor/libjpeg-turbo/build.sh), bit-identical to
 * cv2.imread(path, IMREAD_UNCHANGED): ISLOW IDCT, fancy upsampling, no EXIF rotation.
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
