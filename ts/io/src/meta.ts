/**
 * Site location and exposure start read from a frame's metadata, for the web app to decide whether a dropped frame
 * can be calibrated without asking (location and a reliable UTC time both known) or what to prefill in the form.
 *
 * Not part of the Python parity (the reference never reads the location). The rule throughout is that a time is
 * reported as UTC (`utc: true`) only when the file says so in a way that can be checked; anything else is a clock
 * reading in an unknown zone, good only to prefill a field, and a location is reported only when it passes basic
 * validity checks (placeholder zeros rejected).
 *
 * FITS: DATE-OBS (+ TIME-OBS) checked against TIMESYS and against DATE (the file-writing time, UTC by the standard:
 * a difference of a whole number of hours betrays a local DATE-OBS); the location from the usual site keywords,
 * HIERARCH ESO TEL GEO*, or the geocentric OBSGEO-X/Y/Z. EXIF (JPEG, PNG, TIFF and TIFF-based raws, Fujifilm RAF
 * through its JPEG preview, Canon CR3 through its CMT boxes): DateTimeOriginal with OffsetTimeOriginal, or the GPS
 * date and time; the location from the GPS IFD. Last resort for the time: a timestamp in the file name.
 */
import { fromFields, fromIsoformat, type Instant, isoformat } from "@ascal/core/time";
import { exifTiffOffset, type Ifd, strptimeExif, Tiff, type Value } from "./exif.ts";
import { type CardValue, type FitsHdu, fitsTime, gunzipIfNeeded, parseHdus, parseValue } from "./fits.ts";
import { FILENAME_TIME, kindOf } from "./time.ts";

export interface FrameMeta {
  /** exposure start as "YYYY-MM-DDThh:mm:ss[.ffffff]" */
  time?: { iso: string; utc: boolean; source: string; note?: string }; // utc=false: a local/unknown-zone clock reading (prefill only)
  location?: { lat: number; lon: number; elev?: number; source: string }; // lon east positive, degrees; elev metres
  exposure_s?: number;
}

type Location = NonNullable<FrameMeta["location"]>;

interface Found {
  t: Instant;
  utc: boolean;
  source: string;
  note?: string;
}

const US_PER_HOUR = 3_600_000_000;
const MIN_YEAR = 1990;

/** Location, exposure start and exposure time from the metadata of a file. Never throws. */
export async function readMeta(name: string, bytes: Uint8Array): Promise<FrameMeta> {
  const out: FrameMeta = {};
  let time: Found | undefined;
  try {
    const sink = (t: Found | undefined) => {
      time = t;
    };
    if (kindOf(name) === "fits" || startsWith(bytes, "SIMPLE  =")) await fitsMeta(bytes, out, sink);
    else exifMeta(bytes, out, sink);
  } catch {
    // keep what was read
  }
  try {
    if (time && !plausible(time.t)) time = undefined;
    time ??= filenameTime(name);
    if (time) {
      out.time = { iso: isoformat(time.t), utc: time.utc, source: time.source };
      if (time.note) out.time.note = time.note;
    }
  } catch {
    // no time
  }
  return out;
}

function plausible(t: Instant): boolean {
  return Number.isFinite(t) && t >= fromFields(at(MIN_YEAR, 1, 1)) && t <= Date.now() * 1000 + 24 * US_PER_HOUR;
}

function at(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, microsecond = 0) {
  return { year, month, day, hour, minute, second, microsecond };
}

/** fromFields after checking the ranges (Date.UTC would roll invalid fields over). */
function validFields(year: number, month: number, day: number, hour: number, minute: number, second: number) {
  if (![year, month, day, hour, minute, second].every(Number.isFinite)) return undefined;
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return undefined;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second >= 60) return undefined;
  return fromFields(at(year, month, day, hour, minute, 0, Math.round(second * 1e6)));
}

function startsWith(bytes: Uint8Array, s: string): boolean {
  if (bytes.length < s.length) return false;
  for (let i = 0; i < s.length; i++) if (bytes[i] !== s.charCodeAt(i)) return false;
  return true;
}

function filenameTime(name: string): Found | undefined {
  const base = name.split(/[\\/]/).pop() ?? name;
  const m = FILENAME_TIME.exec(base);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = validFields(y, mo, d, h, mi, s);
  return t !== undefined && plausible(t) ? { t, utc: false, source: "filename" } : undefined;
}

const exposureOk = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0 && x < 1e5;

// ---------------------------------------------------------------------------------------------------------------
// FITS

/** Cards of one header with their full keys (HIERARCH keys without the prefix, e.g. "ESO TEL GEOLAT"). */
function headerCards(bytes: Uint8Array, hdu: FitsHdu): Map<string, CardValue> {
  const out = new Map<string, CardValue>();
  const dec = new TextDecoder("latin1");
  for (let p = hdu.headerOffset; p + 80 <= hdu.dataOffset; p += 80) {
    const card = dec.decode(bytes.subarray(p, p + 80));
    const key8 = card.slice(0, 8).trim();
    if (key8 === "END") break;
    let key: string;
    let raw: string;
    if (key8 === "HIERARCH") {
      const eq = card.indexOf("=", 8);
      if (eq < 0) continue;
      key = card.slice(8, eq).trim().replace(/\s+/g, " ");
      raw = card.slice(eq + 1);
    } else if (card.slice(8, 10) === "= ") {
      key = key8;
      raw = card.slice(10);
    } else {
      // non-standard keys longer than 8 characters ("LONGITUDE= ...")
      const m = /^([A-Z0-9_-]{9,})\s*=/.exec(card);
      if (!m) continue;
      key = m[1];
      raw = card.slice(m[0].length);
    }
    if (key && !out.has(key)) out.set(key, parseValue(raw));
  }
  return out;
}

async function fitsMeta(input: Uint8Array, out: FrameMeta, sink: (t: Found | undefined) => void): Promise<void> {
  const bytes = await gunzipIfNeeded(input);
  const hdus = parseHdus(bytes);
  if (!hdus.length) return;
  // the HDU read_image reads (for .fz the compressed image table, which carries the image header); a header-only
  // file falls back to the primary header. Keys missing from an extension are taken from the primary header.
  const k = Math.max(
    0,
    hdus.findIndex((x) => x.isTable || x.shape.length > 0),
  );
  const h = headerCards(bytes, hdus[k]);
  if (k > 0) for (const [key, v] of headerCards(bytes, hdus[0])) if (!h.has(key)) h.set(key, v);

  const exp = fitsTime(h).exposure_s;
  if (exposureOk(exp)) out.exposure_s = exp;
  const loc = fitsLocation(h);
  if (loc) out.location = loc;
  sink(fitsObsTime(h));
}

const str = (v: CardValue | undefined): string => (v === undefined || v === null ? "" : String(v).trim());
const HAS_CLOCK = /^\d{4}-?\d{2}-?\d{2}.\d{2}/;

function fitsObsTime(h: Map<string, CardValue>): Found | undefined {
  const key = ["DATE-OBS", "DATE_OBS"].find((k) => h.has(k));
  if (!key) return undefined;
  let v = str(h.get(key));
  let source = `fits:${key}`;
  if (!v.includes("T") && h.has("TIME-OBS")) {
    v = `${v}T${str(h.get("TIME-OBS"))}`;
    source += "+TIME-OBS";
  }
  if (!HAS_CLOCK.test(v)) return undefined; // a date without a time of day
  const ft = fitsTime(h);
  if (ft.datetime === undefined) return undefined;
  const t = ft.datetime;
  if (ft.aware) return { t, utc: true, source }; // explicit UTC offset: already converted
  const ts = h.get("TIMESYS");
  if (ts !== undefined && ts !== null && !/^(UTC?|GMT)$/i.test(str(ts)))
    return { t, utc: false, source, note: `TIMESYS='${str(ts)}' is not UTC` };
  const dv = str(h.get("DATE"));
  if (!HAS_CLOCK.test(dv)) return { t, utc: true, source };
  let date: Instant;
  try {
    date = fromIsoformat(dv.replace(/Z$/, "")).t;
  } catch {
    return { t, utc: true, source };
  }
  const d = (date - t) / US_PER_HOUR; // DATE - DATE-OBS, hours
  if (d >= -10 / 60 && d <= 2) return { t, utc: true, source };
  const r = Math.round(d);
  if (Math.abs(r) >= 1 && Math.abs(r) <= 14 && Math.abs(d - r) <= 0.25)
    return { t, utc: false, source, note: `${key} differs from DATE by ${d.toFixed(1)} h: probably local time` };
  if (d > 2) return { t, utc: true, source }; // file rewritten later (archive processing)
  return { t, utc: false, source, note: `${key} is ${(-d).toFixed(1)} h later than DATE (file creation)` };
}

const LOCATION_KEYS: [string, string, string?][] = [
  ["SITELAT", "SITELONG", "SITEELEV"],
  ["LAT-OBS", "LONG-OBS", "ALT-OBS"],
  ["OBSGEO-B", "OBSGEO-L", "OBSGEO-H"],
  ["OBS-LAT", "OBS-LONG", "OBS-ELEV"],
  ["LATITUDE", "LONGITUD"],
  ["LATITUDE", "LONGITUDE"],
  ["GEOLAT", "GEOLON"],
  ["ESO TEL GEOLAT", "ESO TEL GEOLON", "ESO TEL GEOELEV"],
];
// ALTITUDE is not here on purpose: some headers use it for the telescope altitude angle
const ELEVATION_KEYS = ["SITEELEV", "ALT-OBS", "OBSGEO-H", "OBS-ELEV", "ESO TEL GEOELEV", "ELEVATIO"];

function fitsLocation(h: Map<string, CardValue>): Location | undefined {
  const elevFrom = (keys: (string | undefined)[]) => {
    for (const k of keys) {
      if (!k || !h.has(k)) continue;
      const e = toNumber(h.get(k));
      if (elevationOk(e)) return e;
    }
    return undefined;
  };
  for (const [latKey, lonKey, elevKey] of LOCATION_KEYS) {
    if (!h.has(latKey) || !h.has(lonKey)) continue;
    const loc = location(parseAngle(h.get(latKey), "lat"), parseAngle(h.get(lonKey), "lon"), `fits:${latKey}`);
    if (!loc) continue;
    const elev = elevFrom([elevKey, ...ELEVATION_KEYS]);
    if (elev !== undefined) loc.elev = elev;
    return loc;
  }
  // geocentric position in metres (FITS WCS paper VII; what astropy writes)
  const xyz = ["OBSGEO-X", "OBSGEO-Y", "OBSGEO-Z"].map((k) => toNumber(h.get(k)));
  if (xyz.every((x) => x !== undefined)) {
    const g = geodetic(xyz[0] as number, xyz[1] as number, xyz[2] as number);
    const loc = g && location(g.lat, g.lon, "fits:OBSGEO-X");
    if (loc && g) {
      if (elevationOk(g.h)) loc.elev = g.h;
      return loc;
    }
  }
  return undefined;
}

function toNumber(v: CardValue | undefined): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || !v.trim()) return undefined;
  const x = Number(v.trim());
  return Number.isFinite(x) ? x : undefined;
}

const elevationOk = (e: number | undefined): e is number =>
  e !== undefined && Number.isFinite(e) && e > -1000 && e < 10000;

/**
 * A latitude or longitude in degrees from a header value: a number, or a string in decimal degrees or sexagesimal
 * ("31:41:12", "31 41 12", "+31:41:12:00" with a 4th field of fractional seconds), with an optional sign and an
 * optional N/S (latitude) or E/W (longitude) letter before or after (S and W negative).
 */
export function parseAngle(v: unknown, kind: "lat" | "lon"): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  let s = v
    .trim()
    .toUpperCase()
    .replace(/[°º'"′″]/g, " ")
    .trim();
  let hemi = "";
  if (/^[NSEW]/.test(s)) {
    hemi = s[0];
    s = s.slice(1).trim();
  }
  if (/[NSEW]$/.test(s)) {
    if (hemi) return undefined;
    hemi = s[s.length - 1];
    s = s.slice(0, -1).trim();
  }
  if (hemi && !(kind === "lat" ? "NS" : "EW").includes(hemi)) return undefined;
  let sign = 1;
  if (s[0] === "+" || s[0] === "-") {
    sign = s[0] === "-" ? -1 : 1;
    s = s.slice(1).trim();
  }
  if (hemi === "S" || hemi === "W") sign = -1;
  else if (hemi && sign < 0) return undefined; // "-10 N": contradictory
  const parts = s.split(/\s*:\s*|\s+/);
  if (!parts.length || parts.length > 4) return undefined;
  if (!parts.every((p) => /^(\d+(\.\d*)?|\.\d+)$/.test(p))) return undefined;
  // only the last field may have decimals; the 4th field is the fractional part of the seconds
  if (parts.slice(0, -1).some((p) => p.includes("."))) return undefined;
  if (parts.length === 4 && parts[3].includes(".")) return undefined;
  const n = parts.map(Number);
  if ((n[1] ?? 0) >= 60 || (n[2] ?? 0) >= 60) return undefined;
  const sec = (n[2] ?? 0) + (parts.length === 4 ? Number(`0.${parts[3]}`) : 0);
  return sign * (n[0] + (n[1] ?? 0) / 60 + sec / 3600);
}

/** A validated location, or undefined: |lat| <= 90, |lon| <= 360 (normalised to (-180, 180]), not (0, 0). */
function location(lat: number | undefined, lon: number | undefined, source: string): Location | undefined {
  if (lat === undefined || lon === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 360) return undefined;
  if (lat === 0 && lon === 0) return undefined; // placeholder
  if (lon > 180) lon -= 360;
  else if (lon <= -180) lon += 360;
  return { lat, lon, source };
}

/** WGS84 geodetic latitude, longitude (degrees) and height (m) from geocentric X, Y, Z in metres. */
function geodetic(x: number, y: number, z: number): { lat: number; lon: number; h: number } | undefined {
  const r = Math.hypot(x, y, z);
  if (!(r > 6.33e6 && r < 6.4e6)) return undefined;
  const a = 6378137;
  const f = 1 / 298.257223563;
  const e2 = f * (2 - f);
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - e2));
  for (let i = 0; i < 10; i++) {
    const sin = Math.sin(lat);
    const n = a / Math.sqrt(1 - e2 * sin * sin);
    lat = Math.atan2(z + e2 * n * sin, p);
  }
  const sin = Math.sin(lat);
  const h = p * Math.cos(lat) + z * sin - a * Math.sqrt(1 - e2 * sin * sin);
  const deg = 180 / Math.PI;
  return { lat: lat * deg, lon: Math.atan2(y, x) * deg, h };
}

// ---------------------------------------------------------------------------------------------------------------
// EXIF

interface ExifIfds {
  ifd0: Ifd;
  exif: Ifd;
  gps: Ifd;
}

const empty = (): Ifd => new Map();

function readIfdSafe(t: Tiff, offset: Value | undefined): Ifd {
  if (typeof offset !== "number" || offset <= 0) return empty();
  try {
    return t.readIfd(offset);
  } catch {
    return empty();
  }
}

/** IFD0, Exif and GPS IFDs of a TIFF structure whose header is at `base`. */
function tiffIfds(bytes: Uint8Array, base: number): ExifIfds {
  const t = new Tiff(bytes, base, true);
  const ifd0 = readIfdSafe(t, t.ifd0Offset());
  return { ifd0, exif: readIfdSafe(t, ifd0.get(0x8769)), gps: readIfdSafe(t, ifd0.get(0x8825)) };
}

/** The IFD0 of a TIFF structure (CR3 CMT boxes hold one IFD each). */
function firstIfd(bytes: Uint8Array): Ifd {
  try {
    const t = new Tiff(bytes, 0);
    return readIfdSafe(t, t.ifd0Offset());
  } catch {
    return empty();
  }
}

function findIfds(bytes: Uint8Array): ExifIfds | undefined {
  // Fujifilm RAF: the EXIF data is in the embedded JPEG preview (offset and length at bytes 84 and 88, big-endian)
  if (startsWith(bytes, "FUJIFILM")) {
    if (bytes.length < 92) return undefined;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const off = v.getUint32(84);
    const len = v.getUint32(88);
    if (off <= 0 || off >= bytes.length) return undefined;
    return findIfds(bytes.subarray(off, Math.min(bytes.length, off + len)));
  }
  const cr3 = cr3Ifds(bytes);
  if (cr3) return cr3;
  const off = exifTiffOffset(bytes);
  return off < 0 ? undefined : tiffIfds(bytes, off);
}

const CANON_UUID = "85c0b687820f11e08111f4ce462b6a48";

/** Boxes of an ISO BMFF region: [type, start of payload, end]. */
function* boxes(bytes: Uint8Array, from: number, to: number): Generator<[string, number, number]> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = from;
  while (p + 8 <= to) {
    let size = v.getUint32(p);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    let head = 8;
    if (size === 1) {
      if (p + 16 > to) return;
      size = Number(v.getBigUint64(p + 8));
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || p + size > to) return;
    yield [type, p + head, p + size];
    p += size;
  }
}

/** Canon CR3 (ISO BMFF): moov / uuid(Canon) / CMT1 (IFD0), CMT2 (Exif IFD), CMT4 (GPS IFD). */
function cr3Ifds(bytes: Uint8Array): ExifIfds | undefined {
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(4, 8)) !== "ftyp") return undefined;
  for (const [type, s, e] of boxes(bytes, 0, bytes.length)) {
    if (type !== "moov") continue;
    for (const [t2, s2, e2] of boxes(bytes, s, e)) {
      if (t2 !== "uuid" || e2 - s2 < 16) continue;
      const id = Array.from(bytes.subarray(s2, s2 + 16), (b) => b.toString(16).padStart(2, "0")).join("");
      if (id !== CANON_UUID) continue;
      const out: ExifIfds = { ifd0: empty(), exif: empty(), gps: empty() };
      for (const [t3, s3, e3] of boxes(bytes, s2 + 16, e2)) {
        const sub = bytes.subarray(s3, e3);
        if (t3 === "CMT1") out.ifd0 = firstIfd(sub);
        else if (t3 === "CMT2") out.exif = firstIfd(sub);
        else if (t3 === "CMT4") out.gps = firstIfd(sub);
      }
      return out;
    }
  }
  return undefined;
}

const asString = (v: Value | undefined): string => (typeof v === "string" ? v.trim() : "");
const asNumbers = (v: Value | undefined): number[] =>
  typeof v === "number" ? [v] : Array.isArray(v) ? v : ([] as number[]);

function exifMeta(bytes: Uint8Array, out: FrameMeta, sink: (t: Found | undefined) => void): void {
  const ifds = findIfds(bytes);
  if (!ifds) return;
  const { ifd0, exif, gps } = ifds;
  const exp = asNumbers(exif.get(33434) ?? ifd0.get(33434))[0];
  if (exposureOk(exp)) out.exposure_s = exp;
  const loc = gpsLocation(gps);
  if (loc) out.location = loc;
  sink(exifTime(ifd0, exif, gps));
}

function gpsLocation(gps: Ifd): Location | undefined {
  if (asString(gps.get(9)).toUpperCase() === "V") return undefined; // GPSStatus: measurement void
  const angle = (refTag: number, tag: number, pos: string, neg: string, max: number) => {
    const ref = asString(gps.get(refTag)).toUpperCase();
    if (ref !== pos && ref !== neg) return undefined; // the sign is unknown without the reference
    const [d, m = 0, s = 0] = asNumbers(gps.get(tag));
    if (![d, m, s].every((x) => Number.isFinite(x) && x >= 0) || d > max || m >= 60 || s > 60) return undefined; // s = 60: a rounding artefact
    return (ref === neg ? -1 : 1) * (d + m / 60 + s / 3600);
  };
  const loc = location(angle(1, 2, "N", "S", 90), angle(3, 4, "E", "W", 180), "exif:GPS");
  if (!loc) return undefined;
  const alt = asNumbers(gps.get(6))[0];
  const below = asNumbers(gps.get(5))[0] === 1;
  if (elevationOk(alt)) loc.elev = below ? -alt : alt;
  return loc;
}

/** A naive EXIF date-time with its sub-second digits. */
function exifClock(dt: Value | undefined, subsec: Value | undefined): Instant | undefined {
  const s = asString(dt);
  if (!s) return undefined;
  let t: Instant;
  try {
    t = strptimeExif(s);
  } catch {
    return undefined;
  }
  const ss = asString(subsec);
  if (/^\d+$/.test(ss)) t += Number(ss.slice(0, 6).padEnd(6, "0"));
  return t;
}

/** "+02:00" -> offset in microseconds, or undefined. */
function exifOffset(v: Value | undefined): number | undefined {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(asString(v));
  if (!m) return undefined;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (hh > 14 || mm > 59) return undefined;
  return (m[1] === "-" ? -1 : 1) * (hh * 60 + mm) * 60_000_000;
}

function gpsTime(gps: Ifd): Instant | undefined {
  const dm = /^(\d{4})[:-](\d{2})[:-](\d{2})$/.exec(asString(gps.get(29)));
  const hms = asNumbers(gps.get(7));
  if (!dm || hms.length !== 3) return undefined;
  return validFields(+dm[1], +dm[2], +dm[3], hms[0], hms[1], hms[2]);
}

function exifTime(ifd0: Ifd, exif: Ifd, gps: Ifd): Found | undefined {
  // DateTimeOriginal pairs with OffsetTimeOriginal and SubSecTimeOriginal, DateTime with OffsetTime and SubSecTime
  let clock = exifClock(exif.get(36867), exif.get(0x9291));
  let clockName = "DateTimeOriginal";
  let offsets: [number, string][] = [
    [0x9011, "OffsetTimeOriginal"],
    [0x9010, "OffsetTime"],
  ];
  if (clock === undefined) {
    clock = exifClock(ifd0.get(306), exif.get(0x9290));
    clockName = "DateTime";
    offsets = [offsets[1], offsets[0]];
  }
  if (clock !== undefined) {
    for (const [tag, name] of offsets) {
      const o = exifOffset(exif.get(tag));
      if (o !== undefined) return { t: clock - o, utc: true, source: `exif:${name}` };
    }
  }
  const g = gpsTime(gps);
  if (g !== undefined) {
    if (clock === undefined) return { t: g, utc: true, source: "exif:GPS" };
    // the camera clock should differ from the GPS time by a time-zone offset (a multiple of 15 min within 14 h);
    // otherwise the GPS time may be that of an old fix (or the camera clock is off): trust neither
    const d = (clock - g) / 60_000_000; // minutes
    const q = Math.round(d / 15) * 15;
    if (Math.abs(q) <= 14 * 60 && Math.abs(d - q) <= 5) return { t: g, utc: true, source: "exif:GPS" };
    const note = `camera clock without time zone; the GPS time differs from it by ${(d / 60).toFixed(2)} h (old GPS fix?)`;
    return { t: clock, utc: false, source: `exif:${clockName}`, note };
  }
  if (clock !== undefined)
    return { t: clock, utc: false, source: `exif:${clockName}`, note: "camera clock without time zone" };
  return undefined;
}
