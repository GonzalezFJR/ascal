/**
 * Reference star positions: Hipparcos catalogue, precession, sidereal time, horizontal coordinates
 * (port of ascal/catalog.py; same formulas, float64).
 */
import * as config from "./config.ts";
import HIP from "./data/hipparcos.generated.json" with { type: "json" };
import type { CameraModel } from "./model.ts";
import { D2R, pymod, R2D } from "./numeric/pymath.ts";
import { fields, type Instant } from "./time.ts";

export const J2000_JD = 2451545.0;

export class Catalog {
  readonly ra: Float64Array; // degrees, J2000
  readonly dec: Float64Array;
  readonly mag: Float64Array;
  readonly hip: Int32Array;
  readonly names: string[];

  constructor(ra: Float64Array, dec: Float64Array, mag: Float64Array, hip: Int32Array, names: string[]) {
    this.ra = ra;
    this.dec = dec;
    this.mag = mag;
    this.hip = hip;
    this.names = names;
  }

  get length(): number {
    return this.ra.length;
  }

  brighterThan(maxMag: number): Catalog {
    const idx: number[] = [];
    for (let i = 0; i < this.mag.length; i++) if (this.mag[i] <= maxMag) idx.push(i);
    return this.take(idx);
  }

  take(idx: ArrayLike<number>): Catalog {
    const n = idx.length;
    const ra = new Float64Array(n);
    const dec = new Float64Array(n);
    const mag = new Float64Array(n);
    const hip = new Int32Array(n);
    const names: string[] = new Array(n);
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      ra[k] = this.ra[i];
      dec[k] = this.dec[i];
      mag[k] = this.mag[i];
      hip[k] = this.hip[i];
      names[k] = this.names[i];
    }
    return new Catalog(ra, dec, mag, hip, names);
  }
}

const CACHE = new Map<number, Catalog>();

/** Hipparcos stars brighter than maxMag (8789 stars down to 6.5 in the bundled file). */
export function loadCatalog(maxMag = 6.5): Catalog {
  let c = CACHE.get(maxMag);
  if (!c) {
    const rows: number[] = [];
    const mags = HIP.mag as (number | null)[];
    for (let i = 0; i < mags.length; i++) {
      const m = mags[i];
      if (m !== null && m <= maxMag) rows.push(i);
    }
    const ra = HIP.ra as (number | null)[];
    const dec = HIP.dec as (number | null)[];
    const hip = HIP.hip as (number | null)[];
    const name = HIP.name as (string | null)[];
    c = new Catalog(
      Float64Array.from(rows, (i) => ra[i] ?? Number.NaN),
      Float64Array.from(rows, (i) => dec[i] ?? Number.NaN),
      Float64Array.from(rows, (i) => mags[i] as number),
      Int32Array.from(rows, (i) => hip[i] || 0),
      rows.map((i) => name[i] || `HIP ${hip[i]}`),
    );
    CACHE.set(maxMag, c);
  }
  return c;
}

// ---------------------------------------------------------------------- time

export function julianDate(t: Instant): number {
  const f = fields(t);
  let y = f.year;
  let m = f.month;
  const d = f.day + (f.hour + (f.minute + (f.second + f.microsecond / 1e6) / 60.0) / 60.0) / 24.0;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + b - 1524.5;
}

/** Apparent minus mean sidereal time (degrees), from the two main nutation terms. */
export function equationOfEquinoxesDeg(jd: number): number {
  const T = (jd - J2000_JD) / 36525.0;
  const omega = (125.04452 - 1934.136261 * T) * D2R;
  const L = (280.4665 + 36000.7698 * T) * D2R;
  const Lp = (218.3165 + 481267.8813 * T) * D2R;
  const dpsiArcsec =
    -17.2 * Math.sin(omega) - 1.32 * Math.sin(2 * L) - 0.23 * Math.sin(2 * Lp) + 0.21 * Math.sin(2 * omega);
  const eps = (23.439291 - 0.0130042 * T) * D2R + ((9.2 * Math.cos(omega) + 0.57 * Math.cos(2 * L)) / 3600.0) * D2R;
  return (dpsiArcsec * Math.cos(eps)) / 3600.0;
}

/** Local (apparent) sidereal time in degrees for east longitude lonDeg. */
export function siderealTimeDeg(lonDeg: number, t: Instant, apparent = true): number {
  const jd = julianDate(t);
  const T = (jd - J2000_JD) / 36525.0;
  let gmst = 280.46061837 + 360.98564736629 * (jd - J2000_JD) + 0.000387933 * T * T - T ** 3 / 38710000.0;
  if (apparent) gmst += equationOfEquinoxesDeg(jd);
  return pymod(gmst + lonDeg, 360.0);
}

// ---------------------------------------------------------------------- coordinates

/** IAU 1976 precession (Lieske et al. 1977) from J2000 to the date. */
export function precessJ2000(
  raDeg: ArrayLike<number>,
  decDeg: ArrayLike<number>,
  t: Instant,
): [Float64Array, Float64Array] {
  const T = (julianDate(t) - J2000_JD) / 36525.0;
  const arcsec = Math.PI / 648000.0;
  const zeta = (2306.2181 * T + 0.30188 * T ** 2 + 0.017998 * T ** 3) * arcsec;
  const z = (2306.2181 * T + 1.09468 * T ** 2 + 0.018203 * T ** 3) * arcsec;
  const theta = (2004.3109 * T - 0.42665 * T ** 2 - 0.041833 * T ** 3) * arcsec;
  const cz = Math.cos(zeta);
  const sz = Math.sin(zeta);
  const cth = Math.cos(theta);
  const sth = Math.sin(theta);
  const czz = Math.cos(z);
  const szz = Math.sin(z);
  const n = raDeg.length;
  const raOut = new Float64Array(n);
  const decOut = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ra = raDeg[i] * D2R;
    const dec = decDeg[i] * D2R;
    const v0 = Math.cos(dec) * Math.cos(ra);
    const v1 = Math.cos(dec) * Math.sin(ra);
    const v2 = Math.sin(dec);
    // r3a @ v
    const a0 = cz * v0 + -sz * v1 + 0.0 * v2;
    const a1 = sz * v0 + cz * v1 + 0.0 * v2;
    const a2 = 0.0 * v0 + 0.0 * v1 + 1.0 * v2;
    // r2 @ a
    const b0 = cth * a0 + 0.0 * a1 + -sth * a2;
    const b1 = 0.0 * a0 + 1.0 * a1 + 0.0 * a2;
    const b2 = sth * a0 + 0.0 * a1 + cth * a2;
    // r3b @ b
    const w0 = czz * b0 + -szz * b1 + 0.0 * b2;
    const w1 = szz * b0 + czz * b1 + 0.0 * b2;
    const w2 = 0.0 * b0 + 0.0 * b1 + 1.0 * b2;
    raOut[i] = pymod(Math.atan2(w1, w0) * R2D, 360.0);
    decOut[i] = Math.asin(Math.min(Math.max(w2, -1.0), 1.0)) * R2D;
  }
  return [raOut, decOut];
}

export function radecToAltaz(
  raDeg: ArrayLike<number>,
  decDeg: ArrayLike<number>,
  latDeg: number,
  lstDeg: number,
): [Float64Array, Float64Array] {
  const n = raDeg.length;
  const alt = new Float64Array(n);
  const az = new Float64Array(n);
  const lat = latDeg * D2R;
  const sl = Math.sin(lat);
  const cl = Math.cos(lat);
  for (let i = 0; i < n; i++) {
    const ha = pymod(lstDeg - raDeg[i], 360.0) * D2R;
    const dec = decDeg[i] * D2R;
    const sinAlt = Math.sin(dec) * sl + Math.cos(dec) * cl * Math.cos(ha);
    const a = Math.asin(Math.min(Math.max(sinAlt, -1.0), 1.0)); // NaN propagates, as np.clip
    const cosAlt = Math.max(Math.cos(a), 1e-9);
    const sinAz = (-Math.cos(dec) * Math.sin(ha)) / cosAlt;
    const cosAz = (Math.sin(dec) - sl * sinAlt) / (cl * cosAlt);
    alt[i] = a * R2D;
    az[i] = pymod(Math.atan2(sinAz, cosAz) * R2D, 360.0);
  }
  return [alt, az];
}

/** Kasten & Young (1989). */
export function airmass(altDeg: number): number {
  const a = Math.min(Math.max(altDeg, 0.1), 90.0);
  return 1.0 / (Math.sin(a * D2R) + 0.50572 * (a + 6.07995) ** -1.6364);
}

/** Catalogue stars above the horizon at one instant, optionally projected with a model. */
export class SkyStars {
  x: Float64Array | null = null;
  y: Float64Array | null = null;
  inFrame: Uint8Array | null = null;

  readonly names: string[];
  readonly hip: Int32Array;
  readonly mag: Float64Array;
  readonly alt: Float64Array;
  readonly az: Float64Array;
  readonly airmass: Float64Array;

  constructor(
    names: string[],
    hip: Int32Array,
    mag: Float64Array,
    alt: Float64Array,
    az: Float64Array,
    airmass: Float64Array,
  ) {
    this.names = names;
    this.hip = hip;
    this.mag = mag;
    this.alt = alt;
    this.az = az;
    this.airmass = airmass;
  }

  get length(): number {
    return this.mag.length;
  }
}

export interface SkyStarsOptions {
  minAlt?: number;
  maxMag?: number;
  catalog?: Catalog;
  model?: CameraModel | null;
  /** detection mask of the sensor shape (non-zero = inside), row-major */
  mask?: { data: ArrayLike<number>; width: number } | null;
}

/** Stars above minAlt at instant t (UTC) seen from (lat, lon east, degrees). */
export function skyStars(lat: number, lon: number, t: Instant, opts: SkyStarsOptions = {}): SkyStars {
  const minAlt = opts.minAlt ?? 0.0;
  const maxMag = opts.maxMag ?? 6.5;
  const cat = (opts.catalog ?? loadCatalog()).brighterThan(maxMag);
  const lst = siderealTimeDeg(lon, t);
  const [ra, dec] = precessJ2000(cat.ra, cat.dec, t);
  const [alt, az] = radecToAltaz(ra, dec, lat, lst);
  if (config.CFG.refraction) {
    const elev = config.CFG.elev ?? 0.0;
    for (let i = 0; i < alt.length; i++) alt[i] = alt[i] + config.refractionDeg(alt[i], elev);
  }
  const keep: number[] = [];
  for (let i = 0; i < alt.length; i++) if (alt[i] >= minAlt) keep.push(i);
  const n = keep.length;
  const out = new SkyStars(
    keep.map((i) => cat.names[i]),
    Int32Array.from(keep, (i) => cat.hip[i]),
    Float64Array.from(keep, (i) => cat.mag[i]),
    Float64Array.from(keep, (i) => alt[i]),
    Float64Array.from(keep, (i) => az[i]),
    Float64Array.from(keep, (i) => airmass(alt[i])),
  );
  const model = opts.model;
  if (model) {
    const [x, y] = model.project(out.alt, out.az);
    const w = model.width;
    const h = model.height;
    const ok = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      ok[i] = Number.isFinite(x[i]) && Number.isFinite(y[i]) && x[i] >= 0 && x[i] < w && y[i] >= 0 && y[i] < h ? 1 : 0;
    }
    if (opts.mask) {
      for (let i = 0; i < n; i++) {
        // np.clip(np.nan_to_num(x).astype(int), 0, w - 1): nan -> 0, truncation toward zero
        const xi = Math.min(Math.max(Math.trunc(Number.isNaN(x[i]) ? 0 : x[i]), 0), w - 1);
        const yi = Math.min(Math.max(Math.trunc(Number.isNaN(y[i]) ? 0 : y[i]), 0), h - 1);
        if (!(opts.mask.data[yi * opts.mask.width + xi] > 0)) ok[i] = 0;
      }
    }
    out.x = x;
    out.y = y;
    out.inFrame = ok;
  }
  return out;
}
