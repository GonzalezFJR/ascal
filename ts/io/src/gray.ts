/**
 * ascal.detect.to_gray: a 2-D plane is cast to float32; a colour image uses 0.114 B + 0.587 G + 0.299 R (numpy
 * evaluates it in float64, left to right, then casts to float32). Channels beyond the third (alpha) are ignored.
 */

export interface Pixels {
  /** interleaved samples, row-major */
  data: Uint8Array | Uint16Array | Float32Array | Float64Array | Int16Array | Int32Array;
  width: number;
  height: number;
  channels: number;
  /** channel order of `data` for colour images */
  order: "rgb" | "bgr";
}

export function toGray(px: Pixels): Float32Array {
  const { data, width, height, channels } = px;
  const n = width * height;
  const out = new Float32Array(n);
  if (channels === 1) {
    for (let i = 0; i < n; i++) out[i] = data[i];
    return out;
  }
  if (channels < 3) throw new Error(`to_gray: ${channels} channels`);
  const [ri, bi] = px.order === "rgb" ? [0, 2] : [2, 0];
  for (let i = 0, o = 0; i < n; i++, o += channels) {
    out[i] = 0.114 * data[o + bi] + 0.587 * data[o + 1] + 0.299 * data[o + ri];
  }
  return out;
}
