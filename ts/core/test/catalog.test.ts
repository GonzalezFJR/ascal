import { describe, expect, it } from "vitest";
import {
  airmass,
  equationOfEquinoxesDeg,
  julianDate,
  loadCatalog,
  precessJ2000,
  radecToAltaz,
  siderealTimeDeg,
  skyStars,
} from "../src/catalog.ts";
import * as config from "../src/config.ts";
import { parseIso } from "../src/time.ts";
import { arr, expected, maxAbsDiff, maxAngDiff, num } from "./expected.ts";

const E = expected("catalog");
const TOL = 1e-8; // degrees (PLAN §4.2)

describe("catalogue and sky positions (PLAN §4.2 row catalog: <= 1e-8 deg)", () => {
  it("loads the 8789 stars of the bundled file", () => {
    const c = loadCatalog();
    expect(c.length).toBe(8789);
    expect(c.names[0]).toBe("Sirius");
    expect(Number.isNaN(c.ra[Array.from(c.hip).indexOf(55203)])).toBe(true);
  });
  it("Julian date, sidereal time, equation of the equinoxes, precession, alt/az", () => {
    const ra = arr(E.ra);
    const dec = arr(E.dec);
    let worst = 0;
    for (const r of E.times) {
      const t = parseIso(r.utc);
      expect(julianDate(t)).toBe(num(r.jd));
      const jd = julianDate(t);
      expect(Math.abs(equationOfEquinoxesDeg(jd) - num(r.eqeq))).toBeLessThan(1e-12);
      expect(maxAngDiff([siderealTimeDeg(-6.60345, t)], [num(r.lst)])).toBeLessThan(TOL);
      expect(maxAngDiff([siderealTimeDeg(0.0, t, false)], [num(r.gmst_mean)])).toBeLessThan(TOL);
      const [pra, pdec] = precessJ2000(ra, dec, t);
      const [alt, az] = radecToAltaz(pra, pdec, 43.259147, siderealTimeDeg(-6.60345, t));
      worst = Math.max(worst, maxAngDiff(pra, arr(r.ra)), maxAbsDiff(pdec, arr(r.dec)));
      worst = Math.max(worst, maxAbsDiff(alt, arr(r.alt)), maxAngDiff(az, arr(r.az)));
    }
    expect(worst).toBeLessThan(TOL);
  });
  it("airmass and refraction", () => {
    const a = arr(E.airmass.alt);
    expect(maxAbsDiff(Float64Array.from(a, airmass), arr(E.airmass.X))).toBeLessThan(1e-12);
    expect(
      maxAbsDiff(
        Float64Array.from(a, (h) => config.refractionDeg(h, 0)),
        arr(E.refraction.r0),
      ),
    ).toBeLessThan(1e-12);
    expect(
      maxAbsDiff(
        Float64Array.from(a, (h) => config.refractionDeg(h, 2000)),
        arr(E.refraction.r2000),
      ),
    ).toBeLessThan(1e-12);
  });
  it("skyStars: same stars, same order, positions within 1e-8 deg", () => {
    for (const c of E.sky_stars) {
      const s = config.options({ refraction: c.refraction, elev: c.elev }, () =>
        skyStars(c.lat, c.lon, parseIso(c.utc), { minAlt: c.min_alt, maxMag: c.max_mag }),
      );
      expect(Array.from(s.hip)).toEqual(c.hip);
      expect(s.names).toEqual(c.names);
      expect(maxAbsDiff(s.alt, arr(c.alt))).toBeLessThan(TOL);
      expect(maxAngDiff(s.az, arr(c.az))).toBeLessThan(TOL);
      expect(maxAbsDiff(s.airmass, arr(c.airmass))).toBeLessThan(1e-10);
    }
  });
});
