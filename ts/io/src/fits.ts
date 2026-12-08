/**
 * FITS reading as ascal.detect.read_image and fits_time do it through astropy 8.0: the first HDU with data, BZERO /
 * BSCALE / BLANK scaling in astropy's dtypes (float32 for BITPIX 8/16, float64 for 32/64, pseudo-unsigned integers
 * kept as integers), cast to float32, colour cubes averaged, NaN -> 0, rows as stored. Gzipped files are inflated;
 * tile-compressed images (`.fz`) are decompressed by fitsz.ts (Python's read_image does not accept the extension: this
 * is what it would return through astropy if it did).
 */
import { fromIsoformat, type Instant } from "@ascal/core/time";
import { decompressImage, isTileCompressed } from "./fitsz.ts";
import type { FitsTime } from "./time.ts";

const BLOCK = 2880;
const F32_MAX = 3.4028234663852886e38;
const f32 = Math.fround;

export type CardValue = string | number | boolean | null;

export interface FitsHdu {
  /** offset of the first header card */
  headerOffset: number;
  header: Map<string, CardValue>;
  dataOffset: number;
  shape: number[]; // numpy order (NAXISn ... NAXIS1)
  bitpix: number;
  isTable: boolean;
}

export async function gunzipIfNeeded(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The value of a card (the text after "= "): quoted string, T/F, number, or the bare text. */
export function parseValue(raw: string): CardValue {
  const s = raw.trimStart();
  if (s.startsWith("'")) {
    // quoted string with '' escapes; trailing spaces are not significant
    let out = "";
    let i = 1;
    while (i < s.length) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        break;
      }
      out += s[i++];
    }
    return out.replace(/ +$/, "");
  }
  const v = s.split("/")[0].trim();
  if (v === "T") return true;
  if (v === "F") return false;
  if (v === "") return null;
  const num = Number(v.replace(/[dD]/, "E"));
  return Number.isNaN(num) ? v : num;
}

/** Header cards and HDU layout. */
export function parseHdus(bytes: Uint8Array): FitsHdu[] {
  const hdus: FitsHdu[] = [];
  let p = 0;
  const dec = new TextDecoder("latin1");
  while (p + BLOCK <= bytes.length) {
    const header = new Map<string, CardValue>();
    let end = false;
    let q = p;
    while (!end && q + BLOCK <= bytes.length) {
      for (let c = 0; c < 36; c++) {
        const card = dec.decode(bytes.subarray(q + 80 * c, q + 80 * (c + 1)));
        const key = card.slice(0, 8).trim();
        if (key === "END") {
          end = true;
          break;
        }
        if (card.slice(8, 10) === "= " && !header.has(key)) header.set(key, parseValue(card.slice(10)));
      }
      q += BLOCK;
    }
    if (!end) break;
    const naxis = Number(header.get("NAXIS") ?? 0);
    const axes: number[] = [];
    for (let k = 1; k <= naxis; k++) axes.push(Number(header.get(`NAXIS${k}`) ?? 0));
    const bitpix = Number(header.get("BITPIX") ?? 8);
    const xt = String(header.get("XTENSION") ?? "").trim();
    const isTable = xt === "BINTABLE" || xt === "TABLE";
    const gcount = Number(header.get("GCOUNT") ?? 1);
    const pcount = Number(header.get("PCOUNT") ?? 0);
    const nelem = naxis ? axes.reduce((a, b) => a * b, 1) : 0;
    const size = naxis ? (Math.abs(bitpix) / 8) * gcount * (pcount + nelem) : 0;
    hdus.push({ headerOffset: p, header, dataOffset: q, shape: axes.slice().reverse(), bitpix, isTable });
    p = q + Math.ceil(size / BLOCK) * BLOCK;
  }
  return hdus;
}

/** The HDU astropy's `next(h for h in hdul if h.data is not None)` picks. */
function firstDataHdu(hdus: FitsHdu[]): FitsHdu {
  const h = hdus.find((x) => x.isTable || x.shape.length > 0);
  if (!h) throw new Error("FITS: no HDU with data");
  return h;
}

/** Scaled data as float32 (the result of np.asarray(hdu.data, dtype=np.float32)). */
function scaledData(bytes: Uint8Array, h: FitsHdu): Float32Array {
  if (h.isTable) throw new Error("FITS: the first HDU with data is a table");
  const n = h.shape.reduce((a, b) => a * b, 1);
  const v = new DataView(bytes.buffer, bytes.byteOffset + h.dataOffset);
  const bp = h.bitpix;
  const raw = (i: number): number => {
    switch (bp) {
      case 8:
        return v.getUint8(i);
      case 16:
        return v.getInt16(2 * i);
      case 32:
        return v.getInt32(4 * i);
      case 64:
        return Number(v.getBigInt64(8 * i));
      case -32:
        return v.getFloat32(4 * i);
      case -64:
        return v.getFloat64(8 * i);
      default:
        throw new Error(`FITS: BITPIX ${bp}`);
    }
  };
  return scale(raw, n, bp, h.header);
}

/** astropy's _scale_data on raw values of type `bp`, then the cast to float32. */
function scale(raw: (i: number) => number, n: number, bp: number, header: Map<string, CardValue>): Float32Array {
  const bz = Number(header.get("BZERO") ?? 0);
  const bs = Number(header.get("BSCALE") ?? 1);
  const blankRaw = header.get("BLANK");
  const blank = typeof blankRaw === "number" && Number.isInteger(blankRaw) ? blankRaw : null;
  const out = new Float32Array(n);
  if (bz === 0 && bs === 1 && (blank === null || bp < 0)) {
    for (let i = 0; i < n; i++) out[i] = raw(i);
    return out;
  }
  // pseudo-unsigned integers (astropy's uint=True): bscale 1 and bzero 2^(bits-1), or bitpix 8 with bzero -128
  if (bs === 1 && ((bp === 8 && bz === -128) || (bp > 8 && bz === 2 ** (bp - 1)))) {
    for (let i = 0; i < n; i++) out[i] = raw(i) + bz;
    return out;
  }
  // bitpix 8/16 scale in float32; 32/64 and floats keep or use float64; then cast to float32
  const inF32 = bp === 8 || bp === 16 || bp === -32;
  for (let i = 0; i < n; i++) {
    const r = raw(i);
    if (blank !== null && bp > 0 && r === blank) {
      out[i] = Number.NaN;
      continue;
    }
    let x = inF32 ? f32(r) : r;
    if (bs !== 1) x = inF32 ? f32(x * f32(bs)) : x * bs;
    if (bz !== 0) x = inF32 ? f32(x + f32(bz)) : x + bz;
    out[i] = x;
  }
  return out;
}

export interface FitsImage {
  gray: Float32Array;
  width: number;
  height: number;
  time: FitsTime;
}

/** read_image for FITS (plus fits_time on the same header). */
export async function readFits(input: Uint8Array): Promise<FitsImage> {
  const bytes = await gunzipIfNeeded(input);
  const h = firstDataHdu(parseHdus(bytes));
  let data: Float32Array;
  let shape: number[];
  if (isTileCompressed(h.header)) {
    const t = await decompressImage(bytes, h);
    data = scale((i) => t.data[i], t.data.length, t.bitpix, h.header);
    shape = t.shape;
  } else {
    data = scaledData(bytes, h);
    shape = h.shape;
  }
  if (shape.length === 3) {
    // data.mean(axis=0) if shape[0] in (3, 4) else data.mean(axis=-1): float32 sums, divided in float64
    const [a, b, c] = shape;
    if (a === 3 || a === 4) {
      const plane = b * c;
      const m = new Float32Array(plane);
      for (let k = 0; k < a; k++) for (let i = 0; i < plane; i++) m[i] = f32(m[i] + data[k * plane + i]);
      for (let i = 0; i < plane; i++) m[i] = f32(m[i] / a);
      data = m;
      shape = [b, c];
    } else {
      const m = new Float32Array(a * b);
      for (let i = 0; i < a * b; i++) {
        let s = f32(-0.0);
        for (let k = 0; k < c; k++) s = f32(s + data[i * c + k]);
        m[i] = f32(f32(0 + s) / c);
      }
      data = m;
      shape = [a, b];
    }
  }
  if (shape.length !== 2) throw new Error(`FITS: unsupported data shape (${shape.join(", ")})`);
  // np.nan_to_num on float32
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    if (Number.isNaN(x)) data[i] = 0;
    else if (x === Infinity) data[i] = F32_MAX;
    else if (x === -Infinity) data[i] = -F32_MAX;
  }
  return { gray: data, width: shape[1], height: shape[0], time: fitsTime(h.header) };
}

/** fits_time: DATE-OBS / DATE_OBS (+ TIME-OBS) and EXPTIME / EXPOSURE / ONTIME. */
export function fitsTime(h: Map<string, CardValue>): FitsTime {
  const out: FitsTime = {};
  for (const key of ["DATE-OBS", "DATE_OBS"]) {
    if (!h.has(key)) continue;
    let v = pyStr(h.get(key) ?? null)
      .trim()
      .replaceAll("Z", "");
    if (!v.includes("T") && h.has("TIME-OBS")) v = `${v}T${pyStr(h.get("TIME-OBS") ?? null)}`;
    try {
      const r = fromIsoformat(v.slice(0, 26));
      out.datetime = r.t as Instant;
      out.aware = r.aware;
    } catch {
      // unparsable: no time
    }
    break;
  }
  for (const key of ["EXPTIME", "EXPOSURE", "ONTIME"]) {
    if (!h.has(key)) continue;
    const x = h.get(key);
    const f = typeof x === "number" ? x : typeof x === "boolean" ? Number(x) : Number(String(x).trim());
    if (x !== null && String(x).trim() !== "" && !Number.isNaN(f)) {
      out.exposure_s = f;
      break;
    }
  }
  return out;
}

function pyStr(v: CardValue): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "True" : "False";
  return String(v);
}
