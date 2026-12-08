import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fields, isoformat, parseIso } from "@ascal/core/time";
import { describe, expect, it } from "vitest";
import { expected } from "../../core/test/expected.ts";
import { readExif } from "../src/exif.ts";
import { readFits } from "../src/fits.ts";
import { decodeImage } from "../src/index.ts";
import { frameTime } from "../src/time.ts";

const FILES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "parity", "unit", "files");
const io = expected<any>("io");
const read = (name: string) => new Uint8Array(readFileSync(join(FILES, name)));
const sha = (a: Float32Array) =>
  createHash("sha256")
    .update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength))
    .digest("hex");

for (const group of ["png", "tiff", "jpeg", "fits", "fitsz", "raw"] as const) {
  describe(`read_image: ${group}`, () => {
    for (const c of io[group]) {
      if (c.error) {
        it(`${c.file}: refused (${c.error})`, async () => {
          await expect(decodeImage(c.file, read(c.file))).rejects.toThrow(c.error);
        });
        continue;
      }
      it(`${c.file}: luminance plane bit-identical`, async () => {
        const img = await decodeImage(c.file, read(c.file));
        expect([img.height, img.width]).toEqual(c.expected.shape);
        if (sha(img.gray) !== c.expected.sha256 && c.expected.values) {
          const exp = Float32Array.from(c.expected.values as number[]);
          const i = img.gray.findIndex((v, k) => !Object.is(v, exp[k]));
          expect(`#${i}: ${img.gray[i]}`).toBe(`#${i}: ${exp[i]}`);
        }
        expect(sha(img.gray)).toBe(c.expected.sha256);
      });
    }
  });
}

describe("fits_time", () => {
  for (const c of [...io.fits, ...io.fitsz.filter((x: any) => !x.error)]) {
    it(`${c.file}: DATE-OBS and exposure`, async () => {
      const f = await readFits(read(c.file));
      if (c.time === null) expect(f.time.datetime).toBeUndefined();
      else {
        // Python keeps an aware datetime as written; compare the UTC instant
        expect(f.time.datetime).toBe(parseIso(c.time));
        expect(Boolean(f.time.aware)).toBe(c.tz);
      }
      expect(f.time.exposure_s ?? null).toBe(c.exposure);
    });
  }
});

describe("read_exif", () => {
  for (const c of io.exif) {
    it(`${c.file}`, () => {
      const e = readExif(read(c.file));
      expect(e.exposure_s ?? null).toBe(c.exposure_s);
      expect(e.datetime === undefined ? null : isoformat(e.datetime)).toBe(c.datetime);
      expect(e.iso ?? null).toBe(c.iso);
    });
  }
});

describe("frame_time", () => {
  for (const c of io.time) {
    it(`${c.file} ${JSON.stringify(c.kw)}`, () => {
      const kw = c.kw;
      const opts: Parameters<typeof frameTime>[2] = {};
      if (kw.tz) opts.tz = kw.tz;
      if (kw.exposure_s !== undefined && kw.exposure_s !== null) opts.exposure_s = kw.exposure_s;
      if (kw.mid_exposure === false) opts.midExposure = false;
      if (kw.time) {
        if (/[+-]\d\d:\d\d$/.test(kw.time)) opts.time = parseIso(kw.time);
        else opts.localTime = fields(parseIso(kw.time));
      }
      if (c.error) {
        // Python raises from the bad EXIF date only through the missing time; here the file name has no timestamp
        expect(() => frameTime(c.file, read(c.file), opts)).toThrow();
        return;
      }
      const r = frameTime(c.file, read(c.file), opts);
      expect(isoformat(r.utc)).toBe(c.utc);
      expect(r.exposure_s).toBe(c.exposure);
    });
  }
});
