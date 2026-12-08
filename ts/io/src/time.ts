/**
 * ascal.detect.frame_time and fits_time: the mid-exposure instant of a frame.
 *
 * Priority: explicit time > EXIF DateTimeOriginal (or the FITS DATE-OBS) > timestamp in the file name
 * (YYYY_MM_DD_HH_MM_SS). Naive times are in the IANA zone `tz` (UTC when absent); ambiguous and non-existent local
 * times resolve as Python's zoneinfo does with fold=0 (the offset in force before the transition). Half the exposure
 * is added when `midExposure` is true.
 */
import { addSeconds, type Fields, fields, fromFields, type Instant } from "@ascal/core/time";
import { readExif } from "./exif.ts";

export const FILENAME_TIME = /(\d{4})[-_](\d{2})[-_](\d{2})[-_T](\d{2})[-_](\d{2})[-_](\d{2})/;
// Python's list plus tile-compressed ".fz" (fits.ts; Python's read_image does not accept it)
export const FITS_EXT = [".fits", ".fit", ".fts", ".fits.gz", ".fit.gz", ".fts.gz", ".fz"];
// Python's list plus older formats checked against rawpy on raw.pixls.us samples (parity/raw_samples.py): Nikon
// Coolpix NRW, Canon CRW, Sigma X3F, Minolta MRW, Sony SR2, Kodak DCR (Python's read_image does not accept them)
export const RAW_EXT = [
  ".nef",
  ".cr2",
  ".cr3",
  ".arw",
  ".dng",
  ".raf",
  ".orf",
  ".rw2",
  ".pef",
  ".srw",
  ".nrw",
  ".crw",
  ".x3f",
  ".mrw",
  ".sr2",
  ".dcr",
];

export type Kind = "fits" | "raw" | "image";

/** detect._kind: by file-name extension. */
export function kindOf(name: string): Kind {
  const n = name.toLowerCase();
  if (FITS_EXT.some((e) => n.endsWith(e))) return "fits";
  if (RAW_EXT.some((e) => n.endsWith(e))) return "raw";
  return "image";
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();

/** UTC offset of zone `tz` at instant `t`, in microseconds (Intl resolves to seconds). */
export function zoneOffset(t: Instant, tz: string): number {
  let fmt = fmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      era: "short",
    });
    fmtCache.set(tz, fmt);
  }
  const us = ((t % 1_000_000) + 1_000_000) % 1_000_000;
  const whole = t - us;
  const parts = Object.fromEntries(fmt.formatToParts(new Date(whole / 1000)).map((p) => [p.type, p.value]));
  let year = Number(parts.year);
  if (parts.era === "BC" || parts.era === "B") year = 1 - year;
  const local = fromFields({
    year,
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    microsecond: 0,
  });
  return local - whole;
}

/** A naive local time in `tz` to UTC, with zoneinfo's fold=0 rule. */
export function localToUtc(naive: Instant, tz: string): Instant {
  const day = 86_400_000_000;
  const a = zoneOffset(naive - day, tz);
  const b = zoneOffset(naive + day, tz);
  if (a === b) {
    // no transition nearby (the offset is checked at the result too, for zones with short-lived offsets)
    const o = zoneOffset(naive - a, tz);
    return naive - (o === a ? a : o);
  }
  if (zoneOffset(naive - a, tz) === a) return naive - a; // valid with the earlier offset (also when ambiguous)
  if (zoneOffset(naive - b, tz) === b) return naive - b;
  return naive - a; // in the gap: fold=0 uses the offset before the transition
}

export interface FitsTime {
  datetime?: Instant;
  /** DATE-OBS carried a UTC offset: `datetime` is already UTC */
  aware?: boolean;
  exposure_s?: number;
}

export interface FrameTimeOptions {
  /** explicit time: an aware instant (UTC) */
  time?: Instant;
  /** explicit time given as naive local fields, interpreted in `tz` */
  localTime?: Fields;
  /** IANA zone for naive times; UTC when absent */
  tz?: string;
  exposure_s?: number;
  midExposure?: boolean;
  /** FITS header values (from fits.ts) for FITS files */
  fits?: FitsTime;
}

/** frame_time(path, ...) with the file name and bytes. Returns the mid-exposure UTC instant and the exposure. */
export function frameTime(
  name: string,
  bytes: Uint8Array | null,
  opts: FrameTimeOptions = {},
): { utc: Instant; exposure_s: number } {
  const kind = kindOf(name);
  const exif: { datetime?: Instant; aware?: boolean; exposure_s?: number } =
    kind !== "fits" && bytes ? readExif(bytes) : { ...(opts.fits ?? {}) };
  const exposure = opts.exposure_s ?? exif.exposure_s ?? 0.0;
  const toUtc = (naive: Instant) => (opts.tz ? localToUtc(naive, opts.tz) : naive);
  let t: Instant;
  if (opts.time !== undefined) t = opts.time;
  else if (opts.localTime) t = toUtc(fromFields(opts.localTime));
  else if (exif.datetime !== undefined) t = exif.aware ? exif.datetime : toUtc(exif.datetime);
  else {
    const base = name.split(/[\\/]/).pop() ?? name;
    const m = FILENAME_TIME.exec(base);
    if (!m) throw new Error(`No time given, no EXIF DateTimeOriginal and no timestamp in the file name: ${name}`);
    const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
    const dim = month >= 1 && month <= 12 ? new Date(Date.UTC(year, month, 0)).getUTCDate() : 0;
    if (!dim || day < 1 || day > dim || hour > 23 || minute > 59 || second > 59 || year < 1)
      throw new Error(`invalid timestamp in the file name: ${m[0]}`);
    t = toUtc(fromFields({ year, month, day, hour, minute, second, microsecond: 0 }));
  }
  if (opts.midExposure ?? true) t = addSeconds(t, exposure / 2.0);
  return { utc: t, exposure_s: exposure };
}

export { fields };
