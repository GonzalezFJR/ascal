/**
 * ascal.detect.read_exif: ExposureTime, DateTimeOriginal (or DateTime) and ISO, read as Pillow 12 does
 * (Image.getexif() and get_ifd(0x8769)) from a JPEG APP1 "Exif" segment, a PNG eXIf chunk or the IFD0 of a TIFF
 * (camera raw files built on TIFF included).
 *
 * Python reads the three values in order inside one try block: an exception (for example a date that does not match
 * "%Y:%m:%d %H:%M:%S") stops the reading and keeps what was read before. The port does the same.
 */
import { type Fields, fromFields, type Instant } from "@ascal/core/time";

export type Value = number | string | number[] | null;
export type Ifd = Map<number, Value>;

export interface Exif {
  exposure_s?: number;
  /** DateTimeOriginal / DateTime as written (naive) */
  datetime?: Instant;
  iso?: number;
}

const TYPE_SIZE: Record<number, number> = {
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
  13: 4,
};

// TIFF variants with another magic number (Olympus ORF "IIRO" / "IISR", Panasonic RW2 "IIU\0"): read by meta.ts only
const RAW_MAGIC = [0x4f52, 0x5352, 0x55];

export class Tiff {
  readonly v: DataView;
  readonly le: boolean;
  readonly base: number;

  /** `rawMagic`: also accept the magic numbers of TIFF-like raw formats (readExif does not, as Pillow). */
  constructor(bytes: Uint8Array, base: number, rawMagic = false) {
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.base = base;
    const bo = String.fromCharCode(bytes[base], bytes[base + 1]);
    if (bo !== "II" && bo !== "MM") throw new Error("not a TIFF header");
    this.le = bo === "II";
    const magic = this.u16(base + 2);
    if (magic !== 42 && !(rawMagic && RAW_MAGIC.includes(magic))) throw new Error("not a classic TIFF");
  }

  u16(o: number): number {
    return this.v.getUint16(o, this.le);
  }

  u32(o: number): number {
    return this.v.getUint32(o, this.le);
  }

  ifd0Offset(): number {
    return this.u32(this.base + 4);
  }

  /** Entries of the IFD at `offset` (relative to the TIFF header). */
  readIfd(offset: number): Ifd {
    const out: Ifd = new Map();
    const p = this.base + offset;
    const n = this.u16(p);
    for (let k = 0; k < n; k++) {
      const e = p + 2 + 12 * k;
      if (e + 12 > this.v.byteLength) break;
      const tag = this.u16(e);
      const type = this.u16(e + 2);
      const count = this.u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 0) * count;
      if (!TYPE_SIZE[type]) continue;
      const at = size <= 4 ? e + 8 : this.base + this.u32(e + 8);
      if (at + size > this.v.byteLength) continue;
      out.set(tag, this.value(type, count, at));
    }
    return out;
  }

  private value(type: number, count: number, at: number): Value {
    const v = this.v;
    const le = this.le;
    if (type === 2) {
      // Pillow's load_string: drop one trailing NUL, decode latin-1
      let end = at + count;
      if (count > 0 && v.getUint8(end - 1) === 0) end--;
      let s = "";
      for (let i = at; i < end; i++) s += String.fromCharCode(v.getUint8(i));
      return s;
    }
    if (type === 7) return null; // UNDEFINED: not needed here
    const vals: number[] = [];
    for (let i = 0; i < count; i++) {
      const o = at + i * TYPE_SIZE[type];
      switch (type) {
        case 1:
          vals.push(v.getUint8(o));
          break;
        case 3:
          vals.push(v.getUint16(o, le));
          break;
        case 4:
        case 13:
          vals.push(v.getUint32(o, le));
          break;
        case 5:
        case 10: {
          const num = type === 5 ? v.getUint32(o, le) : v.getInt32(o, le);
          const den = type === 5 ? v.getUint32(o + 4, le) : v.getInt32(o + 4, le);
          vals.push(den === 0 ? Number.NaN : num / den);
          break;
        }
        case 6:
          vals.push(v.getInt8(o));
          break;
        case 8:
          vals.push(v.getInt16(o, le));
          break;
        case 9:
          vals.push(v.getInt32(o, le));
          break;
        case 11:
          vals.push(v.getFloat32(o, le));
          break;
        case 12:
          vals.push(v.getFloat64(o, le));
          break;
      }
    }
    return count === 1 ? vals[0] : vals;
  }
}

/** Offset of the TIFF header holding the EXIF data, or -1. */
export function exifTiffOffset(bytes: Uint8Array): number {
  // JPEG: the first APP1 segment that starts with "Exif\0\0"
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2;
    while (p + 4 <= bytes.length && bytes[p] === 0xff) {
      const marker = bytes[p + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
        p += marker === 0xff ? 1 : 2;
        continue;
      }
      const len = (bytes[p + 2] << 8) | bytes[p + 3];
      if (
        marker === 0xe1 &&
        len >= 8 &&
        String.fromCharCode(...bytes.subarray(p + 4, p + 8)) === "Exif" &&
        bytes[p + 8] === 0 &&
        bytes[p + 9] === 0
      )
        return p + 10;
      p += 2 + len;
    }
    return -1;
  }
  // PNG: eXIf chunk
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = 8;
    while (p + 8 <= bytes.length) {
      const len = v.getUint32(p);
      const type = String.fromCharCode(...bytes.subarray(p + 4, p + 8));
      if (type === "eXIf") {
        // Pillow accepts an "Exif\0\0" prefix too
        const d = p + 8;
        return String.fromCharCode(...bytes.subarray(d, d + 4)) === "Exif" ? d + 6 : d;
      }
      if (type === "IEND") break;
      p += 12 + len;
    }
    return -1;
  }
  // TIFF (and TIFF-based raw files)
  const bo = String.fromCharCode(bytes[0], bytes[1]);
  if (bo === "II" || bo === "MM") return 0;
  return -1;
}

const STRPTIME =
  /^(\d{4}):(1[0-2]|0[1-9]|[1-9]):(3[01]|[12]\d|0[1-9]|[1-9]| [1-9])\s+(2[0-3]|[01]\d|\d):([0-5]\d|\d):(6[01]|[0-5]\d|\d)$/;

/** datetime.strptime(s, "%Y:%m:%d %H:%M:%S"); throws ValueError-like errors as Python does. */
export function strptimeExif(s: string): Instant {
  const m = STRPTIME.exec(s);
  if (!m) throw new Error(`time data '${s}' does not match format '%Y:%m:%d %H:%M:%S'`);
  const f: Fields = {
    year: +m[1],
    month: +m[2],
    day: +m[3].trim(),
    hour: +m[4],
    minute: +m[5],
    second: +m[6],
    microsecond: 0,
  };
  const dim = new Date(Date.UTC(f.year, f.month, 0)).getUTCDate();
  if (f.day > dim || f.second > 59 || f.year < 1) throw new Error("day or second is out of range");
  return fromFields(f);
}

function truthy(v: Value | undefined): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "number") return v !== 0; // NaN is truthy in Python
  if (typeof v === "string") return v.length > 0;
  return v.length > 0;
}

function pyFloat(v: Value): number {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const x = Number(v.trim());
    if (v.trim() === "" || Number.isNaN(x)) throw new Error(`could not convert string to float: '${v}'`);
    return x;
  }
  throw new Error("float() argument must be a string or a real number");
}

function pyInt(v: Value): number {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("cannot convert to integer");
    return Math.trunc(v);
  }
  if (typeof v === "string" && /^\s*[+-]?\d+\s*$/.test(v)) return Number.parseInt(v, 10);
  throw new Error("int() argument must be a string or a real number");
}

/** read_exif(path) on the file bytes. FITS files are not read (frame_time skips them). */
export function readExif(bytes: Uint8Array): Exif {
  const out: Exif = {};
  try {
    const off = exifTiffOffset(bytes);
    if (off < 0) return out;
    const t = new Tiff(bytes, off);
    const ifd0 = t.readIfd(t.ifd0Offset());
    const p = ifd0.get(0x8769);
    const ifd = typeof p === "number" ? t.readIfd(p) : new Map<number, Value>();
    const exp = truthy(ifd.get(33434)) ? ifd.get(33434) : ifd0.get(33434);
    if (truthy(exp ?? null)) out.exposure_s = pyFloat(exp as Value);
    const dt = truthy(ifd.get(36867)) ? ifd.get(36867) : ifd0.get(306);
    if (truthy(dt ?? null)) out.datetime = strptimeExif(String(dt));
    const iso = ifd.get(34855);
    if (truthy(iso ?? null)) out.iso = pyInt(iso as Value);
  } catch {
    // as Python: keep what was read before the exception
  }
  return out;
}
