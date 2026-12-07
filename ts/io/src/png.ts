/**
 * PNG decoding as cv2.imread(path, IMREAD_UNCHANGED) does with libpng (OpenCV 5.0 grfmt_png.cpp):
 * - grey (1, 2, 4, 8 bits) -> 1 channel, 8 bits (low depths scaled to 0..255); 16-bit grey -> 1 channel, 16 bits;
 * - RGB and palette -> 3 channels (4 with a tRNS chunk, the alpha is then ignored by to_gray);
 * - grey + alpha -> 4 channels (grey replicated); RGBA -> 4 channels;
 * - 16-bit samples stay 16-bit; no gamma, no sBIT; Adam7 interlacing supported.
 * The first image (IDAT) only; APNG frames are not read.
 */
import type { Pixels } from "./gray.ts";

export function isPng(b: Uint8Array): boolean {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}

export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate");
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Undo the scanline filters of one (sub)image in place; returns the raw rows (without filter bytes). */
function unfilter(src: Uint8Array, off: number, w: number, h: number, bitsPerPixel: number): Uint8Array {
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const stride = Math.ceil((w * bitsPerPixel) / 8);
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const ft = src[off + y * (stride + 1)];
    const s = off + y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    for (let x = 0; x < stride; x++) {
      const raw = src[s + x];
      const a = x >= bpp ? out[o + x - bpp] : 0;
      const b = y > 0 ? out[p + x] : 0;
      const c = x >= bpp && y > 0 ? out[p + x - bpp] : 0;
      let v: number;
      switch (ft) {
        case 0:
          v = raw;
          break;
        case 1:
          v = raw + a;
          break;
        case 2:
          v = raw + b;
          break;
        case 3:
          v = raw + ((a + b) >> 1);
          break;
        case 4:
          v = raw + paeth(a, b, c);
          break;
        default:
          throw new Error(`PNG: bad filter type ${ft}`);
      }
      out[o + x] = v & 0xff;
    }
  }
  return out;
}

const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

export async function decodePng(bytes: Uint8Array): Promise<Pixels> {
  if (!isPng(bytes)) throw new Error("not a PNG file");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let ctype = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (p + 8 <= bytes.length) {
    const len = v.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const d = bytes.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      w = v.getUint32(p + 8);
      h = v.getUint32(p + 12);
      depth = d[8];
      ctype = d[9];
      interlace = d[12];
    } else if (type === "PLTE") palette = d;
    else if (type === "tRNS") trns = d;
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  if (!w || !h) throw new Error("PNG: no IHDR");
  const total = idat.reduce((s, d) => s + d.length, 0);
  const z = new Uint8Array(total);
  let q = 0;
  for (const d of idat) {
    z.set(d, q);
    q += d.length;
  }
  const raw = await inflateZlib(z);
  const samples = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype as 0 | 2 | 3 | 4 | 6];
  if (!samples) throw new Error(`PNG: colour type ${ctype}`);
  const bitsPerPixel = samples * depth;
  // output layout (OpenCV)
  const hasTrns = trns !== null && trns.length > 0 && (ctype === 2 || ctype === 3);
  const channels = ctype === 0 ? 1 : ctype === 4 || ctype === 6 || hasTrns ? 4 : 3;
  const out16 = depth === 16;
  const data = out16 ? new Uint16Array(w * h * channels) : new Uint8Array(w * h * channels);
  const scale = ctype === 0 && depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  const sample = (row: Uint8Array, rs: number, x: number, k: number): number => {
    if (depth === 16) {
      const o = rs + (x * samples + k) * 2;
      return (row[o] << 8) | row[o + 1];
    }
    if (depth === 8) return row[rs + x * samples + k];
    const bit = (x * samples + k) * depth;
    return (row[rs + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
  };
  const put = (row: Uint8Array, rs: number, x: number, X: number, Y: number) => {
    const o = (Y * w + X) * channels;
    if (ctype === 0) data[o] = sample(row, rs, x, 0) * scale;
    else if (ctype === 3) {
      const i = sample(row, rs, x, 0);
      if (!palette) throw new Error("PNG: palette image without PLTE");
      data[o] = palette[3 * i];
      data[o + 1] = palette[3 * i + 1];
      data[o + 2] = palette[3 * i + 2];
      if (channels === 4) data[o + 3] = trns && i < trns.length ? trns[i] : 255;
    } else if (ctype === 4) {
      const g = sample(row, rs, x, 0);
      data[o] = g;
      data[o + 1] = g;
      data[o + 2] = g;
      data[o + 3] = sample(row, rs, x, 1);
    } else {
      for (let k = 0; k < samples; k++) data[o + k] = sample(row, rs, x, k);
      if (ctype === 2 && channels === 4) data[o + 3] = out16 ? 65535 : 255; // alpha from tRNS: ignored downstream
    }
  };
  if (interlace === 0) {
    const rows = unfilter(raw, 0, w, h, bitsPerPixel);
    const stride = Math.ceil((w * bitsPerPixel) / 8);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(rows, y * stride, x, x, y);
  } else {
    let off = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = Math.ceil((w - x0) / dx);
      const ph = Math.ceil((h - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const stride = Math.ceil((pw * bitsPerPixel) / 8);
      const rows = unfilter(raw, off, pw, ph, bitsPerPixel);
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) put(rows, y * stride, x, x0 + x * dx, y0 + y * dy);
      off += (stride + 1) * ph;
    }
  }
  return { data, width: w, height: h, channels, order: "rgb" };
}
