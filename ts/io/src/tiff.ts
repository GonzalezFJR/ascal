/**
 * TIFF decoding for the variants a sky camera writes, with the samples cv2.imread(path, IMREAD_UNCHANGED) returns:
 * 8 or 16-bit unsigned integers, 1 sample (MinIsBlack), 3 (RGB) or 4 (RGB + alpha) samples, and 32-bit float grey;
 * chunky planar configuration; strips or tiles; no compression, LZW, Deflate or PackBits; horizontal predictor.
 * 8-bit RGBA with unassociated alpha is premultiplied, as libtiff's RGBA interface (which OpenCV uses) does.
 * Other variants (palette, MinIsWhite, bi-level, separate planes, JPEG compression, orientations other than
 * top-left) go through different OpenCV/libtiff paths and are rejected with an explicit error.
 */
import type { Pixels } from "./gray.ts";
import { inflateZlib } from "./png.ts";

export function isTiff(b: Uint8Array): boolean {
  return (
    b.length > 8 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42))
  );
}

type Tags = Map<number, number[]>;

function readTags(v: DataView, le: boolean, off: number): Tags {
  const tags: Tags = new Map();
  const n = v.getUint16(off, le);
  const size: Record<number, number> = {
    1: 1,
    2: 1,
    3: 2,
    4: 4,
    5: 8,
    6: 1,
    7: 1,
    8: 2,
    9: 4,
    10: 8,
    11: 4,
    12: 8,
    16: 8,
  };
  for (let k = 0; k < n; k++) {
    const e = off + 2 + 12 * k;
    const tag = v.getUint16(e, le);
    const type = v.getUint16(e + 2, le);
    const count = v.getUint32(e + 4, le);
    const sz = size[type];
    if (!sz) continue;
    const at = sz * count <= 4 ? e + 8 : v.getUint32(e + 8, le);
    const vals: number[] = [];
    for (let i = 0; i < count; i++) {
      const o = at + i * sz;
      if (type === 3) vals.push(v.getUint16(o, le));
      else if (type === 4) vals.push(v.getUint32(o, le));
      else if (type === 1 || type === 7 || type === 2) vals.push(v.getUint8(o));
      else if (type === 16) vals.push(Number(v.getBigUint64(o, le)));
      else if (type === 8) vals.push(v.getInt16(o, le));
      else if (type === 9) vals.push(v.getInt32(o, le));
      else if (type === 5) vals.push(v.getUint32(o, le) / v.getUint32(o + 4, le));
      else vals.push(0);
    }
    tags.set(tag, vals);
  }
  return tags;
}

function lzwDecode(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let op = 0;
  const dict: Uint8Array[] = [];
  const reset = () => {
    dict.length = 0;
    for (let i = 0; i < 256; i++) dict.push(Uint8Array.of(i));
    dict.push(new Uint8Array(0), new Uint8Array(0)); // 256 clear, 257 EOI
  };
  reset();
  let bitPos = 0;
  let width = 9;
  let prev: Uint8Array | null = null;
  const readCode = () => {
    let c = 0;
    for (let i = 0; i < width; i++) {
      const byte = src[(bitPos + i) >> 3] ?? 0;
      c = (c << 1) | ((byte >> (7 - ((bitPos + i) & 7))) & 1);
    }
    bitPos += width;
    return c;
  };
  while (bitPos + width <= src.length * 8 && op < expected) {
    const code = readCode();
    if (code === 257) break;
    if (code === 256) {
      reset();
      width = 9;
      prev = null;
      continue;
    }
    let entry: Uint8Array;
    if (code < dict.length) {
      entry = dict[code];
      if (prev) {
        const ne = new Uint8Array(prev.length + 1);
        ne.set(prev);
        ne[prev.length] = entry[0];
        dict.push(ne);
      }
    } else {
      if (!prev) throw new Error("TIFF LZW: bad code");
      entry = new Uint8Array(prev.length + 1);
      entry.set(prev);
      entry[prev.length] = prev[0];
      dict.push(entry);
    }
    out.set(entry.subarray(0, Math.min(entry.length, expected - op)), op);
    op += entry.length;
    prev = entry;
    // libtiff's "early change": the width grows one code early
    if (dict.length + 1 >= 1 << width && width < 12) width++;
  }
  return out;
}

function packbitsDecode(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let i = 0;
  let o = 0;
  while (i < src.length && o < expected) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) {
      out.set(src.subarray(i, i + n + 1), o);
      i += n + 1;
      o += n + 1;
    } else if (n !== -128) {
      out.fill(src[i++], o, o + 1 - n);
      o += 1 - n;
    }
  }
  return out;
}

export async function decodeTiff(bytes: Uint8Array): Promise<Pixels> {
  if (!isTiff(bytes)) throw new Error("not a TIFF file");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = bytes[0] === 0x49;
  const t = readTags(v, le, v.getUint32(4, le));
  const one = (tag: number, d: number) => (t.get(tag) ?? [d])[0];
  const width = one(256, 0);
  const height = one(257, 0);
  const bps = one(258, 1);
  const compression = one(259, 1);
  const photometric = one(262, 1);
  const spp = one(277, 1);
  const planar = one(284, 1);
  const predictor = one(317, 1);
  const sampleFormat = one(339, 1);
  const orientation = one(274, 1);
  const unsupported = (what: string) => new Error(`TIFF: ${what} is not supported`);
  if (orientation !== 1) throw unsupported(`orientation ${orientation}`);
  if (planar !== 1) throw unsupported("separate planes");
  if (!(photometric === 1 || photometric === 2)) throw unsupported(`photometric ${photometric}`);
  if (!(spp === 1 || spp === 3 || spp === 4) || (photometric === 2 && spp === 1)) throw unsupported(`${spp} samples`);
  const isFloat = sampleFormat === 3;
  if (isFloat ? bps !== 32 || spp !== 1 : !(bps === 8 || bps === 16) || sampleFormat !== 1)
    throw unsupported(`${bps}-bit samples (format ${sampleFormat})`);
  if (![1, 5, 8, 32946, 32773].includes(compression)) throw unsupported(`compression ${compression}`);
  const bytesPerSample = bps / 8;
  const tiled = t.has(322);
  const tw = tiled ? one(322, 0) : width;
  const th = tiled ? one(323, 0) : one(278, height);
  const offsets = t.get(tiled ? 324 : 273) ?? [];
  const counts = t.get(tiled ? 325 : 279) ?? [];
  const across = tiled ? Math.ceil(width / tw) : 1;
  const rowBytes = tw * spp * bytesPerSample;
  const n = width * height * spp;
  const data = isFloat ? new Float32Array(n) : bps === 16 ? new Uint16Array(n) : new Uint8Array(n);
  for (let s = 0; s < offsets.length; s++) {
    const comp = bytes.subarray(offsets[s], offsets[s] + counts[s]);
    const rows = tiled ? th : Math.min(th, height - s * th);
    const expected = rowBytes * rows;
    let raw: Uint8Array;
    if (compression === 1) raw = comp;
    else if (compression === 5) raw = lzwDecode(comp, expected);
    else if (compression === 32773) raw = packbitsDecode(comp, expected);
    else raw = await inflateZlib(comp);
    const rv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const x0 = tiled ? (s % across) * tw : 0;
    const y0 = tiled ? Math.floor(s / across) * th : s * th;
    for (let r = 0; r < rows; r++) {
      const Y = y0 + r;
      if (Y >= height) break;
      const line = new Float64Array(tw * spp);
      for (let i = 0; i < tw * spp; i++) {
        const o = r * rowBytes + i * bytesPerSample;
        if (o + bytesPerSample > raw.length) break;
        line[i] = isFloat ? rv.getFloat32(o, le) : bps === 16 ? rv.getUint16(o, le) : raw[o];
      }
      if (predictor === 2) {
        const mod = bps === 16 ? 65536 : 256;
        for (let i = spp; i < tw * spp; i++) line[i] = (line[i] + line[i - spp]) % mod;
      } else if (predictor !== 1) throw unsupported(`predictor ${predictor}`);
      for (let x = 0; x < tw && x0 + x < width; x++)
        for (let k = 0; k < spp; k++) data[(Y * width + x0 + x) * spp + k] = line[x * spp + k];
    }
  }
  // 8-bit images go through libtiff's TIFFReadRGBA* interface in OpenCV, which premultiplies unassociated alpha
  // (ExtraSamples = 2) with its UaToAa table: (v * a + 127) / 255
  if (bps === 8 && spp === 4 && (t.get(338) ?? [0])[0] === 2) {
    for (let i = 0; i < width * height; i++) {
      const a = data[4 * i + 3];
      for (let k = 0; k < 3; k++) data[4 * i + k] = Math.floor((data[4 * i + k] * a + 127) / 255);
    }
  }
  return { data, width, height, channels: spp, order: "rgb" };
}
