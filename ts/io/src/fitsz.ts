/**
 * Tile-compressed FITS images (the FITS tiled image convention, `.fz` files written by fpack or astropy), decoded as
 * astropy 8.0's CompImageHDU does (`astropy/io/fits/hdu/compressed/_tiled_compression.py`): RICE_1, GZIP_1, GZIP_2
 * and NOCOMPRESS tiles, the lossless GZIP_COMPRESSED_DATA / UNCOMPRESSED_DATA fallbacks, ZBLANK, and the
 * dequantization of floating-point tiles (NO_DITHER, SUBTRACTIVE_DITHER_1 and _2, with CFITSIO's random sequence).
 * HCOMPRESS_1 and PLIO_1 are not supported.
 *
 * The result is the image in its ZBITPIX type, before BZERO / BSCALE / BLANK scaling (done by fits.ts as for an
 * uncompressed image).
 */

type CardValue = string | number | boolean | null;

export interface CompressedHdu {
  header: Map<string, CardValue>;
  dataOffset: number;
}

export interface TileImage {
  /** values in the ZBITPIX type (float images: float32 or float64; integers as numbers) */
  data: Float64Array | Float32Array | Int32Array | Int16Array | Uint8Array;
  /** numpy order (ZNAXISn ... ZNAXIS1) */
  shape: number[];
  bitpix: number;
}

export const isTileCompressed = (header: Map<string, CardValue>): boolean =>
  String(header.get("XTENSION") ?? "").trim() === "BINTABLE" && header.get("ZIMAGE") === true;

const f32 = Math.fround;

// ---------------------------------------------------------------------------------------------------------------
// CFITSIO's random sequence for the subtractive dither (fits_init_randoms: Park-Miller, stored as float)
const N_RANDOM = 10000;
let randoms: Float32Array | null = null;
function randomValues(): Float32Array {
  if (randoms) return randoms;
  const r = new Float32Array(N_RANDOM);
  const a = 16807.0;
  const m = 2147483647.0;
  let seed = 1.0;
  for (let i = 0; i < N_RANDOM; i++) {
    const temp = a * seed;
    seed = temp - m * Math.trunc(temp / m);
    r[i] = seed / m;
  }
  if (seed !== 1043618065) throw new Error("FITS: wrong random sequence for the dither");
  randoms = r;
  return r;
}

const ZERO_VALUE = -2147483646; // SUBTRACTIVE_DITHER_2: an exact zero

/** unquantize_i4r4 / i4r8 of CFITSIO (no null check), into out[at[k]] for the k-th tile value. */
function unquantize(
  q: ArrayLike<number>,
  row: number,
  scale: number,
  zero: number,
  dither: number,
  single: boolean,
  put: (k: number, v: number) => void,
): void {
  if (dither === -1) {
    // NO_DITHER: numpy's q * scale + zero in float64
    for (let k = 0; k < q.length; k++) put(k, q[k] * scale + zero);
    return;
  }
  const rv = randomValues();
  let iseed = (row - 1) % N_RANDOM;
  if (iseed < 0) iseed += N_RANDOM;
  let next = Math.trunc(f32(rv[iseed] * 500));
  for (let k = 0; k < q.length; k++) {
    let v: number;
    if (dither === 2 && q[k] === ZERO_VALUE) v = 0.0;
    else {
      v = (q[k] - rv[next] + 0.5) * scale + zero;
      if (single) v = f32(v);
    }
    put(k, v);
    next++;
    if (next === N_RANDOM) {
      iseed++;
      if (iseed === N_RANDOM) iseed = 0;
      next = Math.trunc(f32(rv[iseed] * 500));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// codecs

/** RICE_1 (CFITSIO fits_rdecomp, fits_rdecomp_short, fits_rdecomp_byte): `n` values of `bytepix` bytes. */
export function riceDecode(c: Uint8Array, n: number, blocksize: number, bytepix: number): Int32Array {
  const [fsbits, fsmax, bbits] = bytepix === 1 ? [3, 6, 8] : bytepix === 2 ? [4, 14, 16] : [5, 25, 32];
  if (bytepix !== 1 && bytepix !== 2 && bytepix !== 4) throw new Error(`FITS: RICE_1 with BYTEPIX ${bytepix}`);
  const wrap =
    bytepix === 1 ? (v: number) => v & 0xff : bytepix === 2 ? (v: number) => (v << 16) >> 16 : (v: number) => v | 0;
  const out = new Int32Array(n);
  let p = 0;
  const next = () => {
    if (p >= c.length) throw new Error("FITS: truncated RICE_1 tile");
    return c[p++];
  };
  let lastpix = 0;
  for (let k = 0; k < bytepix; k++) lastpix = (lastpix << 8) | next();
  lastpix = wrap(lastpix);
  let b = next();
  let nbits = 8;
  for (let i = 0; i < n; ) {
    nbits -= fsbits;
    while (nbits < 0) {
      b = ((b << 8) | next()) >>> 0;
      nbits += 8;
    }
    const fs = (b >>> nbits) - 1;
    b &= (1 << nbits) - 1;
    const imax = Math.min(i + blocksize, n);
    if (fs < 0) {
      for (; i < imax; i++) out[i] = lastpix;
    } else if (fs === fsmax) {
      for (; i < imax; i++) {
        let k = bbits - nbits;
        let diff = k >= 32 ? 0 : (b << k) >>> 0;
        for (k -= 8; k >= 0; k -= 8) {
          b = next();
          diff = (diff | (b << k)) >>> 0;
        }
        if (nbits > 0) {
          b = next();
          diff = (diff | (b >>> -k)) >>> 0;
          b &= (1 << nbits) - 1;
        } else b = 0;
        const d = (diff & 1) === 0 ? diff >>> 1 : ~(diff >>> 1);
        lastpix = wrap(d + lastpix);
        out[i] = lastpix;
      }
    } else {
      for (; i < imax; i++) {
        while (b === 0) {
          nbits += 8;
          b = next();
        }
        const nzero = nbits - (32 - Math.clz32(b));
        nbits -= nzero + 1;
        b ^= 1 << nbits;
        nbits -= fs;
        while (nbits < 0) {
          b = ((b << 8) | next()) >>> 0;
          nbits += 8;
        }
        const diff = ((nzero << fs) | (b >>> nbits)) >>> 0;
        b &= (1 << nbits) - 1;
        const d = (diff & 1) === 0 ? diff >>> 1 : ~(diff >>> 1);
        lastpix = wrap(d + lastpix);
        out[i] = lastpix;
      }
    }
  }
  return out;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const fmt = bytes[0] === 0x1f && bytes[1] === 0x8b ? "gzip" : "deflate";
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream(fmt));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Big-endian values of a byte buffer as astropy's _finalize_array reads a GZIP / NOCOMPRESS tile. */
function bigEndianValues(buf: Uint8Array, size: number, bitpix: number, lossless: boolean): ArrayLike<number> {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Float64Array(size);
  const bytes = buf.length;
  if (bytes === size * 2) for (let i = 0; i < size; i++) out[i] = v.getInt16(2 * i);
  else if (bytes === size * 4) {
    if (bitpix < 0 && lossless) for (let i = 0; i < size; i++) out[i] = v.getFloat32(4 * i);
    else for (let i = 0; i < size; i++) out[i] = v.getInt32(4 * i);
  } else if (bytes === size * 8) {
    if (bitpix < 0 && lossless) for (let i = 0; i < size; i++) out[i] = v.getFloat64(8 * i);
    else for (let i = 0; i < size; i++) out[i] = Number(v.getBigInt64(8 * i));
  } else {
    if (bytes < size) throw new Error("FITS: truncated tile");
    for (let i = 0; i < size; i++) out[i] = buf[i];
  }
  return out;
}

/** GZIP_2: undo the byte shuffle (all most significant bytes first). */
function unshuffle(buf: Uint8Array, itemsize: number): Uint8Array {
  const n = Math.floor(buf.length / itemsize);
  const out = new Uint8Array(n * itemsize);
  for (let b = 0; b < itemsize; b++) for (let i = 0; i < n; i++) out[i * itemsize + b] = buf[b * n + i];
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// binary table layout

const TYPE_BYTES: Record<string, number> = { L: 1, B: 1, A: 1, I: 2, J: 4, K: 8, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 };

interface Column {
  name: string;
  offset: number;
  code: string; // B I J K E D, or P / Q descriptors (then `elem` is the heap type)
  elem: string;
}

function columns(h: Map<string, CardValue>): { cols: Map<string, Column>; rowBytes: number } {
  const n = Number(h.get("TFIELDS") ?? 0);
  const cols = new Map<string, Column>();
  let off = 0;
  for (let k = 1; k <= n; k++) {
    const form = String(h.get(`TFORM${k}`) ?? "").trim();
    const m = /^(\d*)([A-Z])([A-Z]?)/.exec(form);
    if (!m) throw new Error(`FITS: TFORM${k} = '${form}'`);
    const rep = m[1] === "" ? 1 : Number(m[1]);
    const code = m[2];
    const bytes = code === "X" ? Math.ceil(rep / 8) : rep * (TYPE_BYTES[code] ?? 0);
    const name = String(h.get(`TTYPE${k}`) ?? "").trim();
    cols.set(name, { name, offset: off, code, elem: m[3] });
    off += bytes;
  }
  return { cols, rowBytes: Number(h.get("NAXIS1") ?? off) };
}

function readScalar(v: DataView, at: number, code: string): number {
  switch (code) {
    case "B":
      return v.getUint8(at);
    case "I":
      return v.getInt16(at);
    case "J":
      return v.getInt32(at);
    case "K":
      return Number(v.getBigInt64(at));
    case "E":
      return v.getFloat32(at);
    case "D":
      return v.getFloat64(at);
    default:
      throw new Error(`FITS: column type ${code}`);
  }
}

/** The heap bytes a descriptor column points to in one row. */
function heapBytes(v: DataView, bytes: Uint8Array, heap: number, rowAt: number, col: Column): Uint8Array {
  const at = rowAt + col.offset;
  const [count, offset] =
    col.code === "Q"
      ? [Number(v.getBigInt64(at)), Number(v.getBigInt64(at + 8))]
      : [v.getInt32(at), v.getInt32(at + 4)];
  const size = count * (TYPE_BYTES[col.elem] ?? 1);
  const start = heap + offset;
  if (start + size > bytes.length) throw new Error("FITS: truncated heap");
  return bytes.subarray(start, start + size);
}

// ---------------------------------------------------------------------------------------------------------------

function setting(h: Map<string, CardValue>, name: string, dflt: number): number {
  for (let i = 1; i < 1000; i++) {
    const z = h.get(`ZNAME${i}`);
    if (z === undefined) break;
    if (String(z).toLowerCase() === name.toLowerCase()) return Number(h.get(`ZVAL${i}`));
  }
  return dflt;
}

const DITHER: Record<string, number> = { NONE: 0, NO_DITHER: -1, SUBTRACTIVE_DITHER_1: 1, SUBTRACTIVE_DITHER_2: 2 };

/** Decompress a tile-compressed image HDU (`bytes` is the whole file, `hdu.dataOffset` the table start). */
export async function decompressImage(bytes: Uint8Array, hdu: CompressedHdu): Promise<TileImage> {
  const h = hdu.header;
  const algo = String(h.get("ZCMPTYPE") ?? "").trim();
  if (!["RICE_1", "RICE_ONE", "GZIP_1", "GZIP_2", "NOCOMPRESS"].includes(algo))
    throw new Error(`FITS: ${algo || "unknown"} tile compression is not supported (RICE_1, GZIP_1, GZIP_2 are)`);
  const bitpix = Number(h.get("ZBITPIX"));
  const ndim = Number(h.get("ZNAXIS"));
  const dims: number[] = []; // FITS order (axis 1 first)
  const tile: number[] = [];
  for (let k = 1; k <= ndim; k++) {
    dims.push(Number(h.get(`ZNAXIS${k}`)));
    tile.push(Number(h.get(`ZTILE${k}`) ?? (k === 1 ? h.get(`ZNAXIS${k}`) : 1)));
  }
  const total = dims.reduce((a, b) => a * b, 1);
  const data =
    bitpix === -32
      ? new Float32Array(total)
      : bitpix === -64 || bitpix === 64
        ? new Float64Array(total)
        : bitpix === 32
          ? new Int32Array(total)
          : bitpix === 16
            ? new Int16Array(total)
            : new Uint8Array(total);
  const { cols, rowBytes } = columns(h);
  const cdata = cols.get("COMPRESSED_DATA");
  if (!cdata) throw new Error("FITS: compressed image without COMPRESSED_DATA");
  const gzdata = cols.get("GZIP_COMPRESSED_DATA");
  const rawdata = cols.get("UNCOMPRESSED_DATA");
  const zscale = cols.get("ZSCALE");
  const zzero = cols.get("ZZERO");
  const zblankCol = cols.get("ZBLANK");
  const quantized = zscale !== undefined;
  const zblankHeader = h.get("ZBLANK") ?? h.get("BLANK") ?? null;
  const dither = DITHER[String(h.get("ZQUANTIZ") ?? "NO_DITHER").trim()] ?? -1;
  const ditherSeed = Number(h.get("ZDITHER0") ?? 0);
  const blocksize = setting(h, "BLOCKSIZE", 32);
  const bytepix = setting(h, "BYTEPIX", 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const table = hdu.dataOffset;
  const heap = table + Number(h.get("THEAP") ?? rowBytes * Number(h.get("NAXIS2") ?? 0));

  const nTiles = dims.map((d, k) => Math.ceil(d / tile[k]));
  const stride = dims.map((_, k) => dims.slice(0, k).reduce((a, b) => a * b, 1));
  const idx = new Array(ndim).fill(0); // tile index, FITS order, axis 1 fastest
  const nRows = nTiles.reduce((a, b) => a * b, 1);
  for (let row = 0; row < nRows; row++) {
    // the tile's extent and the image offsets of its values (axis 1 fastest)
    const lo = idx.map((t, k) => t * tile[k]);
    const ext = lo.map((l, k) => Math.min(tile[k], dims[k] - l));
    const size = ext.reduce((a, b) => a * b, 1);
    const at = new Int32Array(size);
    {
      const c = new Array(ndim).fill(0);
      for (let i = 0; i < size; i++) {
        let o = 0;
        for (let k = 0; k < ndim; k++) o += (lo[k] + c[k]) * stride[k];
        at[i] = o;
        for (let k = 0; k < ndim; k++) {
          if (++c[k] < ext[k]) break;
          c[k] = 0;
        }
      }
    }
    const rowAt = table + row * rowBytes;
    const put = (k: number, v: number) => {
      data[at[k]] = v;
    };
    const comp = heapBytes(view, bytes, heap, rowAt, cdata);
    if (comp.length === 0) {
      // a tile that could not be quantized: lossless copy in another column
      if (gzdata) {
        const vals = bigEndianValues(await inflate(heapBytes(view, bytes, heap, rowAt, gzdata)), size, bitpix, true);
        for (let k = 0; k < size; k++) put(k, vals[k]);
      } else if (rawdata) {
        const raw = heapBytes(view, bytes, heap, rowAt, rawdata);
        const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const w = TYPE_BYTES[rawdata.elem];
        for (let k = 0; k < size; k++) put(k, readScalar(dv, k * w, rawdata.elem));
      } else throw new Error("FITS: empty tile without GZIP_COMPRESSED_DATA or UNCOMPRESSED_DATA");
    } else {
      let vals: ArrayLike<number>;
      if (algo === "RICE_1" || algo === "RICE_ONE") vals = riceDecode(comp, size, blocksize, bytepix);
      else if (algo === "NOCOMPRESS") vals = bigEndianValues(comp, size, bitpix, !quantized);
      else {
        let buf = await inflate(comp);
        if (algo === "GZIP_2") buf = unshuffle(buf, Math.max(1, Math.floor(buf.length / size)));
        vals = bigEndianValues(buf, size, bitpix, !quantized);
      }
      const zblank = zblankCol ? readScalar(view, rowAt + zblankCol.offset, zblankCol.code) : zblankHeader;
      const blank = zblank === null ? null : Number(zblank);
      if (quantized) {
        const scale = readScalar(view, rowAt + zscale.offset, zscale.code);
        const zero = zzero ? readScalar(view, rowAt + zzero.offset, zzero.code) : 0.0;
        unquantize(vals, dither !== -1 ? row + ditherSeed : 0, scale, zero, dither, bitpix === -32, (k, v) =>
          put(k, blank !== null && vals[k] === blank ? Number.NaN : v),
        );
      } else {
        const fill = bitpix > 0 ? Number(zblankHeader) : Number.NaN;
        for (let k = 0; k < size; k++) put(k, blank !== null && vals[k] === blank ? fill : vals[k]);
      }
    }
    for (let k = 0; k < ndim; k++) {
      if (++idx[k] < nTiles[k]) break;
      idx[k] = 0;
    }
  }
  return { data, shape: dims.slice().reverse(), bitpix };
}
