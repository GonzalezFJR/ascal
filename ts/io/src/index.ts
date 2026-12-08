/**
 * @ascal/io: file bytes -> float32 luminance plane (ascal.detect.read_image) and frame time (frame_time).
 */

import { readFits } from "./fits.ts";
import { type Pixels, toGray } from "./gray.ts";
import { decodeJpeg, isJpeg } from "./jpeg.ts";
import { decodePng, isPng } from "./png.ts";
import { decodeRaw } from "./raw.ts";
import { decodeTiff, isTiff } from "./tiff.ts";
import type { FitsTime } from "./time.ts";
import { kindOf } from "./time.ts";

export { readExif } from "./exif.ts";
export { readFits } from "./fits.ts";
export type { Pixels } from "./gray.ts";
export { encodeJpeg } from "./jpeg.ts";
export { type FrameMeta, readMeta } from "./meta.ts";
export { encodePng } from "./pngenc.ts";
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
  const px = await decodePixels(bytes);
  if (!px) throw new Error(`unsupported image format: ${name}`);
  return { gray: toGray(px), width: px.width, height: px.height };
}

/**
 * The samples of a JPEG, PNG or TIFF file as cv2.imread(path, IMREAD_UNCHANGED) returns them (RGB order here), or
 * null for other formats. OpenCV picks the decoder from the signature, not the extension. Used by read_image and
 * for the colour display image of the web app.
 */
export async function decodePixels(bytes: Uint8Array): Promise<Pixels | null> {
  if (isJpeg(bytes)) return decodeJpeg(bytes);
  if (isPng(bytes)) return decodePng(bytes);
  if (isTiff(bytes)) return decodeTiff(bytes);
  return null;
}
