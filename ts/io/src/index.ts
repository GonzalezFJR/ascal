/**
 * @ascal/io: file bytes -> float32 luminance plane (ascal.detect.read_image) and frame time (frame_time).
 */

import { readFits } from "./fits.ts";
import { toGray } from "./gray.ts";
import { decodeJpeg, isJpeg } from "./jpeg.ts";
import { decodePng, isPng } from "./png.ts";
import { decodeRaw } from "./raw.ts";
import { decodeTiff, isTiff } from "./tiff.ts";
import type { FitsTime } from "./time.ts";
import { kindOf } from "./time.ts";

export { readExif } from "./exif.ts";
export { decodeRaw, librawVersion } from "./raw.ts";
export { frameTime, kindOf, localToUtc } from "./time.ts";
export { toGray };

export interface DecodedImage {
  gray: Float32Array;
  width: number;
  height: number;
  /** FITS header time and exposure, for frameTime */
  fits?: FitsTime;
}

/** read_image(path) from the file name (for the kind) and its bytes. */
export async function decodeImage(name: string, bytes: Uint8Array): Promise<DecodedImage> {
  const kind = kindOf(name);
  if (kind === "fits") {
    const f = await readFits(bytes);
    return { gray: f.gray, width: f.width, height: f.height, fits: f.time };
  }
  if (kind === "raw") {
    // rgb[..., 1].astype(np.float32)
    const r = await decodeRaw(bytes);
    return { gray: Float32Array.from(r.data), width: r.width, height: r.height };
  }
  // OpenCV picks the decoder from the signature, not the extension
  const px = isJpeg(bytes)
    ? await decodeJpeg(bytes)
    : isPng(bytes)
      ? await decodePng(bytes)
      : isTiff(bytes)
        ? await decodeTiff(bytes)
        : null;
  if (!px) throw new Error(`unsupported image format: ${name}`);
  return { gray: toGray(px), width: px.width, height: px.height };
}
