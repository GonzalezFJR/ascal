import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAngle, readMeta } from "../src/meta.ts";

const FILES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "parity", "unit", "files");

// ---------------------------------------------------------------------------------------------------------------
// synthetic FITS headers

const pad = (s: string, n: number) => s.padEnd(n, " ").slice(0, n);

/** A card from a key and a value (strings quoted), or a raw card text (HIERARCH...). */
function card(key: string, value?: string | number | boolean, comment?: string): string {
  if (value === undefined) return pad(key, 80);
  let v: string;
  if (typeof value === "string") v = `'${pad(value.replaceAll("'", "''"), Math.max(8, value.length))}'`;
  else if (typeof value === "boolean") v = (value ? "T" : "F").padStart(20);
  else v = String(value).padStart(20);
  return pad(`${pad(key, 8)}= ${v}${comment ? ` / ${comment}` : ""}`, 80);
}

/** A header-only FITS file (primary HDU with NAXIS = 0) holding `cards`. */
function fits(cards: string[]): Uint8Array {
  const all = [card("SIMPLE", true), card("BITPIX", 8), card("NAXIS", 0), ...cards, pad("END", 80)];
  const text = all.join("").padEnd(Math.ceil((all.length * 80) / 2880) * 2880, " ");
  return new TextEncoder().encode(text);
}

// ---------------------------------------------------------------------------------------------------------------
// synthetic TIFF / EXIF structures

type Entry = { tag: number; type: number; count: number; data: number[] };
const ascii = (tag: number, s: string): Entry => ({
  tag,
  type: 2,
  count: s.length + 1,
  data: [...s].map((c) => c.charCodeAt(0)).concat(0),
});
const rational = (tag: number, vals: number[]): Entry => {
  const data: number[] = [];
  for (const v of vals) {
    const den = 10000;
    const num = Math.round(v * den);
    data.push(...u32le(num), ...u32le(den));
  }
  return { tag, type: 5, count: vals.length, data };
};
const byte = (tag: number, vals: number[]): Entry => ({ tag, type: 1, count: vals.length, data: vals });
const u32le = (x: number) => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, (x >>> 24) & 255];

/** A little-endian TIFF structure: IFD0 (with pointers to the Exif and GPS IFDs when given). */
function tiff(ifd0: Entry[], exif?: Entry[], gps?: Entry[]): Uint8Array {
  const ifds: Entry[][] = [ifd0.slice()];
  const ptr = (tag: number): Entry => ({ tag, type: 4, count: 1, data: [0, 0, 0, 0] });
  if (exif) {
    ifds[0].push(ptr(0x8769));
    ifds.push(exif);
  }
  if (gps) {
    ifds[0].push(ptr(0x8825));
    ifds.push(gps);
  }
  const offsets: number[] = [];
  let p = 8;
  for (const ifd of ifds) {
    offsets.push(p);
    p += 2 + 12 * ifd.length + 4;
  }
  if (exif) ifds[0].find((e) => e.tag === 0x8769)!.data = u32le(offsets[1]);
  if (gps) ifds[0].find((e) => e.tag === 0x8825)!.data = u32le(offsets[exif ? 2 : 1]);
  const out: number[] = [0x49, 0x49, 42, 0, ...u32le(8)];
  const extra: number[] = [];
  for (const ifd of ifds) {
    ifd.sort((a, b) => a.tag - b.tag);
    out.push(ifd.length & 255, ifd.length >> 8);
    for (const e of ifd) {
      out.push(e.tag & 255, e.tag >> 8, e.type, 0, ...u32le(e.count));
      if (e.data.length <= 4) out.push(...e.data, ...Array(4 - e.data.length).fill(0));
      else {
        out.push(...u32le(p + extra.length));
        extra.push(...e.data);
        if (extra.length % 2) extra.push(0);
      }
    }
    out.push(0, 0, 0, 0);
  }
  return Uint8Array.from([...out, ...extra]);
}

/** SOI + APP1 Exif + EOI. */
function jpeg(t: Uint8Array): Uint8Array {
  const len = 2 + 6 + t.length;
  return Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe1,
    len >> 8,
    len & 255,
    ...[..."Exif"].map((c) => c.charCodeAt(0)),
    0,
    0,
    ...t,
    0xff,
    0xd9,
  ]);
}

const gpsEntries = (lat: number, latRef: string, lon: number, lonRef: string, alt?: number): Entry[] => {
  const dms = (x: number) => {
    const d = Math.floor(x);
    const m = Math.floor((x - d) * 60);
    return [d, m, (x - d - m / 60) * 3600];
  };
  const out = [ascii(1, latRef), rational(2, dms(lat)), ascii(3, lonRef), rational(4, dms(lon))];
  if (alt !== undefined) out.push(byte(5, [0]), rational(6, [alt]));
  return out;
};

// ---------------------------------------------------------------------------------------------------------------

describe("readMeta: FITS", () => {
  it("FRIPON style: decimal site keywords, TIMESYS UTC, DATE 2 s later -> trusted", async () => {
    const m = await readMeta(
      "GBWL01_20210228T193215_UT-0.fit",
      fits([
        card("DATE", "2021-02-28T19:32:17.412359"),
        card("DATE-OBS", "2021-02-28T19:32:15.4444"),
        card("EXPOSURE", 5.0),
        card("SITELONG", -3.17787),
        card("SITELAT", 51.48611),
        card("SITEELEV", 33.0),
        card("TIMESYS", "UTC"),
      ]),
    );
    expect(m.time).toEqual({ iso: "2021-02-28T19:32:15.444400", utc: true, source: "fits:DATE-OBS" });
    expect(m.location).toEqual({ lat: 51.48611, lon: -3.17787, elev: 33, source: "fits:SITELAT" });
    expect(m.exposure_s).toBe(5);
  });

  it("MMT style: sexagesimal strings, DATE-OBS 7 h before DATE -> local, not trusted", async () => {
    const m = await readMeta(
      "mmto.fits",
      fits([
        card("DATE", "2026-09-13T08:30:04.981900", "Date of FITS file creation"),
        card("SITELAT", "+31:41:12:00      "),
        card("SITELONG", "-110:53:03:00     "),
        card("DATE-OBS", "2026-09-13T01:29:42.919200", "UT date of Observation"),
        card("EXPOSURE", 20.0),
      ]),
    );
    expect(m.time?.utc).toBe(false);
    expect(m.time?.iso).toBe("2026-09-13T01:29:42.919200");
    expect(m.time?.note).toBe("DATE-OBS differs from DATE by 7.0 h: probably local time");
    expect(m.location?.lat).toBeCloseTo(31.686667, 5);
    expect(m.location?.lon).toBeCloseTo(-110.884167, 5);
    expect(m.location?.elev).toBeUndefined();
    expect(m.exposure_s).toBe(20);
  });

  it("ALPACA style: zero placeholders fall through to HIERARCH ESO TEL GEO*", async () => {
    const m = await readMeta(
      "ALPACA.fits",
      fits([
        card("EXPTIME", 120.0),
        card("SITELAT", "00 00 00"),
        card("SITELONG", "00 00 00"),
        card("DATE-OBS", "2026-09-12T04:02:02.450"),
        card("HIERARCH ESO TEL GEOELEV = 2648.0"),
        card("HIERARCH ESO TEL GEOLAT = -24.6275997"),
        card("HIERARCH ESO TEL GEOLON = -70.405098 / [deg] Tel geo longitude (+East)"),
      ]),
    );
    expect(m.location?.source).toBe("fits:ESO TEL GEOLAT");
    expect(m.location?.lat).toBeCloseTo(-24.6276, 4);
    expect(m.location?.lon).toBeCloseTo(-70.4051, 4);
    expect(m.location?.elev).toBe(2648);
    expect(m.time).toEqual({ iso: "2026-09-12T04:02:02.450000", utc: true, source: "fits:DATE-OBS" });
    expect(m.exposure_s).toBe(120);
  });

  it("ESO style: DATE == DATE-OBS -> trusted", async () => {
    const t = "2026-09-12T07:00:39.000";
    const m = await readMeta("x.fits", fits([card("DATE-OBS", t), card("DATE", t)]));
    expect(m.time?.utc).toBe(true);
  });

  it("DATE much later and not near whole hours (archive) -> trusted; DATE earlier -> not trusted", async () => {
    const later = await readMeta(
      "x.fits",
      fits([card("DATE-OBS", "2026-09-12T07:00:39"), card("DATE", "2026-11-02T10:31:00")]),
    );
    expect(later.time?.utc).toBe(true);
    const local = await readMeta(
      "x.fits",
      fits([card("DATE-OBS", "2026-09-12T09:00:39"), card("DATE", "2026-09-12T07:01:00")]),
    );
    expect(local.time).toMatchObject({ utc: false, note: "DATE-OBS differs from DATE by -2.0 h: probably local time" });
    const earlier = await readMeta(
      "x.fits",
      fits([card("DATE-OBS", "2026-09-12T07:40:00"), card("DATE", "2026-09-12T07:00:00")]),
    );
    expect(earlier.time?.utc).toBe(false);
  });

  it("TIMESYS other than UTC -> not trusted; a date without a time -> no time", async () => {
    for (const ts of ["TT", "LOCAL"]) {
      const m = await readMeta("x.fits", fits([card("DATE-OBS", "2026-09-12T07:00:39"), card("TIMESYS", ts)]));
      expect(m.time).toMatchObject({ utc: false, note: `TIMESYS='${ts}' is not UTC` });
    }
    const gmt = await readMeta("x.fits", fits([card("DATE-OBS", "2026-09-12T07:00:39"), card("TIMESYS", "gmt")]));
    expect(gmt.time?.utc).toBe(true);
    const day = await readMeta("x.fits", fits([card("DATE-OBS", "2026-09-12")]));
    expect(day.time).toBeUndefined();
    const split = await readMeta("x.fits", fits([card("DATE-OBS", "2026-09-12"), card("TIME-OBS", "07:00:39.5")]));
    expect(split.time).toEqual({ iso: "2026-09-12T07:00:39.500000", utc: true, source: "fits:DATE-OBS+TIME-OBS" });
  });

  it("other keyword families, N/S/E/W letters, lon > 180, OBSGEO-X/Y/Z, ALTITUDE ignored", async () => {
    const a = await readMeta(
      "x.fits",
      fits([card("LAT-OBS", "31 41 12 N"), card("LONG-OBS", "W110:53:03"), card("ALTITUDE", 59.6)]),
    );
    expect(a.location?.source).toBe("fits:LAT-OBS");
    expect(a.location?.lat).toBeCloseTo(31.686667, 5);
    expect(a.location?.lon).toBeCloseTo(-110.884167, 5);
    expect(a.location?.elev).toBeUndefined();
    const b = await readMeta("x.fits", fits([card("OBSGEO-B", 28.7625), card("OBSGEO-L", 342.120833)]));
    expect(b.location?.lon).toBeCloseTo(-17.879167, 5);
    // La Palma (28.7625 N, 17.879167 W, 2363 m) as WGS84 geocentric X, Y, Z
    const c = await readMeta(
      "x.fits",
      fits([card("OBSGEO-X", 5327292.476), card("OBSGEO-Y", -1718529.733), card("OBSGEO-Z", 3051989.205)]),
    );
    expect(c.location?.source).toBe("fits:OBSGEO-X");
    expect(c.location?.lat).toBeCloseTo(28.7625, 6);
    expect(c.location?.lon).toBeCloseTo(-17.879167, 6);
    expect(c.location?.elev).toBeCloseTo(2363, 2);
    const bad = await readMeta("x.fits", fits([card("SITELAT", 95.0), card("SITELONG", 10.0)]));
    expect(bad.location).toBeUndefined();
  });

  it("parseAngle", () => {
    expect(parseAngle("+31:41:12:00", "lat")).toBeCloseTo(31.686667, 6);
    expect(parseAngle("-110:53:03:00", "lon")).toBeCloseTo(-110.884167, 6);
    expect(parseAngle("31 41 12", "lat")).toBeCloseTo(31.686667, 6);
    expect(parseAngle("50.80", "lat")).toBe(50.8);
    expect(parseAngle("3.18W", "lon")).toBe(-3.18);
    expect(parseAngle("S 24 37 39.4", "lat")).toBeCloseTo(-24.6276, 4);
    expect(parseAngle("10 N", "lon")).toBeUndefined();
    expect(parseAngle("-10 N", "lat")).toBeUndefined();
    expect(parseAngle("31:75:00", "lat")).toBeUndefined();
    expect(parseAngle("abc", "lat")).toBeUndefined();
    expect(parseAngle("", "lat")).toBeUndefined();
  });
});

describe("readMeta: EXIF", () => {
  it("GPS with S/W references and OffsetTimeOriginal +02:00 -> UTC = local - 2 h", async () => {
    const t = tiff(
      [ascii(306, "2026:10:03 23:59:59")],
      [rational(33434, [20]), ascii(36867, "2026:10:03 23:30:52"), ascii(0x9011, "+02:00"), ascii(0x9291, "25")],
      gpsEntries(33.5, "S", 70.25, "W", 1200),
    );
    const m = await readMeta("IMG_0001.jpg", jpeg(t));
    expect(m.time).toEqual({ iso: "2026-10-03T21:30:52.250000", utc: true, source: "exif:OffsetTimeOriginal" });
    expect(m.location?.source).toBe("exif:GPS");
    expect(m.location?.lat).toBeCloseTo(-33.5, 6);
    expect(m.location?.lon).toBeCloseTo(-70.25, 6);
    expect(m.location?.elev).toBeCloseTo(1200, 6);
    expect(m.exposure_s).toBe(20);
  });

  it("DateTimeOriginal only -> camera clock, not trusted", async () => {
    const m = await readMeta("a.jpg", jpeg(tiff([], [ascii(36867, "2026:10:03 23:30:52")])));
    expect(m.time).toEqual({
      iso: "2026-10-03T23:30:52",
      utc: false,
      source: "exif:DateTimeOriginal",
      note: "camera clock without time zone",
    });
    expect(m.location).toBeUndefined();
  });

  it("GPS date and time without an offset -> trusted; inconsistent with the camera clock -> not", async () => {
    const gps = [...gpsEntries(48.1, "N", 0.79, "E"), rational(7, [19, 16, 14.5]), ascii(29, "2026:10:03")];
    const only = await readMeta("a.jpg", jpeg(tiff([], [rational(33434, [1 / 30])], gps)));
    expect(only.time).toEqual({ iso: "2026-10-03T19:16:14.500000", utc: true, source: "exif:GPS" });
    expect(only.exposure_s).toBeCloseTo(1 / 30, 4);
    const ok = await readMeta("a.jpg", jpeg(tiff([], [ascii(36867, "2026:10:03 21:16:15")], gps)));
    expect(ok.time).toMatchObject({ iso: "2026-10-03T19:16:14.500000", utc: true, source: "exif:GPS" });
    const stale = await readMeta("a.jpg", jpeg(tiff([], [ascii(36867, "2026:10:03 23:24:00")], gps)));
    expect(stale.time).toMatchObject({ iso: "2026-10-03T23:24:00", utc: false, source: "exif:DateTimeOriginal" });
  });

  it("GPS placeholders: zeros, missing reference, void status -> no location", async () => {
    const zero = await readMeta("a.jpg", jpeg(tiff([], [], gpsEntries(0, "N", 0, "E"))));
    expect(zero.location).toBeUndefined();
    const noRef = await readMeta("a.jpg", jpeg(tiff([], [], [rational(2, [40, 0, 0]), rational(4, [3, 0, 0])])));
    expect(noRef.location).toBeUndefined();
    const v = await readMeta("a.jpg", jpeg(tiff([], [], [...gpsEntries(40, "N", 3, "W"), ascii(9, "V")])));
    expect(v.location).toBeUndefined();
  });

  it("TIFF file, Fujifilm RAF preview and Canon CR3 boxes", async () => {
    const gps = gpsEntries(43.25, "N", 6.6, "W", 650);
    const t = tiff([], [ascii(36867, "2026:08:09 03:00:46"), ascii(0x9010, "+02:00")], gps);
    const tif = await readMeta("a.tif", t);
    expect(tif.time).toEqual({ iso: "2026-08-09T01:00:46", utc: true, source: "exif:OffsetTime" });
    expect(tif.location?.lon).toBeCloseTo(-6.6, 6);

    const jp = jpeg(t);
    const raf = new Uint8Array(100 + jp.length);
    raf.set(new TextEncoder().encode("FUJIFILMCCD-RAW 0201FF383501"));
    new DataView(raf.buffer).setUint32(84, 100);
    new DataView(raf.buffer).setUint32(88, jp.length);
    raf.set(jp, 100);
    const r = await readMeta("a.raf", raf);
    expect(r.time?.iso).toBe("2026-08-09T01:00:46");
    expect(r.location?.lat).toBeCloseTo(43.25, 6);

    const box = (type: string, ...payload: Uint8Array[]) => {
      const n = 8 + payload.reduce((a, p) => a + p.length, 0);
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, n);
      out.set(new TextEncoder().encode(type), 4);
      let p = 8;
      for (const x of payload) {
        out.set(x, p);
        p += x.length;
      }
      return out;
    };
    const uuid = Uint8Array.from("85c0b687820f11e08111f4ce462b6a48".match(/../g)!.map((h) => parseInt(h, 16)));
    const cr3 = Uint8Array.from([
      ...box("ftyp", new TextEncoder().encode("crx \0\0\0\x01crx isom")),
      ...box(
        "moov",
        box(
          "uuid",
          uuid,
          box("CMT1", tiff([rational(33434, [0])])),
          box("CMT2", tiff([rational(33434, [30]), ascii(36867, "2026:08:09 03:00:46"), ascii(0x9011, "+02:00")])),
          box("CMT4", tiff(gps)),
        ),
      ),
    ]);
    const c = await readMeta("a.cr3", cr3);
    expect(c.time).toEqual({ iso: "2026-08-09T01:00:46", utc: true, source: "exif:OffsetTimeOriginal" });
    expect(c.location?.elev).toBeCloseTo(650, 6);
    expect(c.exposure_s).toBe(30);
  });
});

describe("readMeta: fallbacks and robustness", () => {
  it("time from the file name when the metadata has none", async () => {
    const m = await readMeta("cam_2026_03_29_02_30_00.jpg", jpeg(tiff([], [rational(33434, [10])])));
    expect(m.time).toEqual({ iso: "2026-03-29T02:30:00", utc: false, source: "filename" });
    expect(m.exposure_s).toBe(10);
  });

  it("implausible times are dropped (before 1990, more than a day ahead)", async () => {
    const old = await readMeta("a.jpg", jpeg(tiff([], [ascii(36867, "1980:01:01 00:00:00")])));
    expect(old.time).toBeUndefined();
    const future = await readMeta("x_2026_01_02_03_04_05.fits", fits([card("DATE-OBS", "2099-01-01T00:00:00")]));
    expect(future.time).toEqual({ iso: "2026-01-02T03:04:05", utc: false, source: "filename" });
    const zero = await readMeta("a.jpg", jpeg(tiff([], [rational(33434, [0])])));
    expect(zero.exposure_s).toBeUndefined();
  });

  it("garbage, empty and truncated inputs: no throw, empty result", async () => {
    const junk = Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251);
    for (const name of ["a.jpg", "a.fits", "a.fits.gz", "a.fz", "a.nef", "a.cr3", "a.raf", "a.png"]) {
      expect(await readMeta(name, junk)).toEqual({});
      expect(await readMeta(name, new Uint8Array(0))).toEqual({});
    }
    const j = jpeg(tiff([], [ascii(36867, "2026:10:03 23:30:52")], gpsEntries(40, "N", 3, "W")));
    for (let n = 0; n < j.length; n += 7) await readMeta("a.jpg", j.subarray(0, n));
    expect(await readMeta("a.fits.gz", Uint8Array.from([0x1f, 0x8b, 8, 0, 1, 2, 3]))).toEqual({});
    const f = fits([card("DATE-OBS", "2026-09-12T07:00:39"), card("SITELAT", 10), card("SITELONG", 10)]);
    for (let n = 0; n < f.length; n += 997) await readMeta("a.fits", f.subarray(0, n));
  });

  it("unit test files: no throw", async () => {
    const files = readdirSync(FILES).filter((f) => /\.(fits|fz|gz|jpg|png|tif|dng)$/i.test(f));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      const m = await readMeta(f, new Uint8Array(readFileSync(join(FILES, f))));
      expect(typeof m).toBe("object");
      if (m.time) expect(m.time.iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{6})?$/);
    }
    const full = await readMeta("exif_full.jpg", new Uint8Array(readFileSync(join(FILES, "exif_full.jpg"))));
    expect(full.time?.utc).toBe(false);
  });
});
