import { describe, expect, it } from "vitest";
import { CameraModel, residuals } from "../src/model.ts";
import { arr, expected, maxAbsDiff, maxAngDiff, num } from "./expected.ts";

const E = expected("model");
const TOL = 1e-8; // px (PLAN §4.2 row model)

function every<T>(a: ArrayLike<T>, k: number): T[] {
  return Array.from(a).filter((_, i) => i % k === 0);
}

describe("camera model (PLAN §4.2 row model: <= 1e-8 px)", () => {
  const alt = arr(E.grid.alt);
  const az = arr(E.grid.az);
  for (const c of E.cases) {
    it(`${c.name}: project, unproject, theta, radius, rotations, derived values, vector`, () => {
      const m = CameraModel.fromDict(c.model);
      const [x, y] = m.project(every(alt, c.sub), every(az, c.sub));
      expect(maxAbsDiff(x, arr(c.project.x))).toBeLessThan(TOL);
      expect(maxAbsDiff(y, arr(c.project.y))).toBeLessThan(TOL);
      // unproject: only pixels inside the horizon circle. Beyond the maximum of r(theta) the Newton iteration of
      // theta does not converge (in Python either) and its value depends on the last bit (STATUS.md, oddities).
      const ux = arr(c.unproject.x);
      const uy = arr(c.unproject.y);
      const inside = Array.from(ux, (_, i) => i).filter(
        (i) => Math.hypot(ux[i] - m.cx, uy[i] - m.cy) < m.horizonRadius,
      );
      expect(inside.length).toBeGreaterThan(100);
      const pick = (a: ArrayLike<number>) => inside.map((i) => a[i]);
      const [ua, uz] = m.unproject(pick(ux), pick(uy));
      expect(maxAbsDiff(ua, pick(arr(c.unproject.alt)))).toBeLessThan(1e-9);
      expect(maxAngDiff(uz, pick(arr(c.unproject.az)))).toBeLessThan(1e-9);
      expect(maxAbsDiff(m.theta(arr(c.theta.r)), arr(c.theta.theta))).toBeLessThan(1e-11); // rad; 1e-11 rad is 1e-8 px at f = 1000
      expect(maxAbsDiff(m.radius(arr(c.radius.th)), arr(c.radius.r))).toBeLessThan(TOL);
      expect(maxAbsDiff(m.dradius(arr(c.radius.th)), arr(c.radius.dr))).toBeLessThan(TOL);
      const a7 = every(alt, 7);
      const z7 = every(az, 7);
      const [sa, sz] = m.skyToCamera(a7, z7);
      expect(maxAbsDiff(sa, arr(c.sky_to_camera[0]))).toBeLessThan(1e-10);
      expect(maxAngDiff(sz, arr(c.sky_to_camera[1]))).toBeLessThan(1e-10);
      const [ca, cz] = m.cameraToSky(a7, z7);
      expect(maxAbsDiff(ca, arr(c.camera_to_sky[0]))).toBeLessThan(1e-10);
      expect(maxAngDiff(cz, arr(c.camera_to_sky[1]))).toBeLessThan(1e-10);
      // derived values and the dict round trip
      const d = m.toDict();
      const ed = c.model.derived;
      for (const k of [
        "focal_length_px_per_deg",
        "total_tilt_deg",
        "horizon_radius_px",
        "plate_scale_axis_arcmin_per_px",
        "plate_scale_horizon_arcmin_per_px",
      ])
        expect(Math.abs((d.derived as any)[k] - ed[k])).toBeLessThan(1e-9);
      expect(maxAbsDiff((d.derived as any).zenith_pixel, ed.zenith_pixel)).toBeLessThan(TOL);
      const { derived: _a, ...mine } = d;
      const { derived: _b, ...theirs } = c.model;
      expect(mine).toEqual(theirs);
      const mv = m.withVector(arr(c.with_vector.vec)).toDict();
      const { derived: _c, ...mv0 } = mv;
      const { derived: _d, ...ev } = c.with_vector.model;
      expect(mv0).toEqual(ev);
      expect(Array.from(m.scales())).toEqual(c.scales.map(num));
      const r = residuals(
        m,
        every(alt, c.sub).slice(0, 300),
        every(az, c.sub).slice(0, 300),
        arr(c.residuals.x),
        arr(c.residuals.y),
      );
      expect(maxAbsDiff(r, arr(c.residuals.r))).toBeLessThan(TOL);
      for (const i of inside.filter((i) => i < 20)) {
        const s = m.solidAngle(num(c.unproject.x[i]), num(c.unproject.y[i]));
        expect(Math.abs(s - num(c.solid_angle[i])) / num(c.solid_angle[i])).toBeLessThan(1e-10);
      }
    });
  }
});

describe("calibration.json (PLAN Phase 2: identical in both directions)", async () => {
  const { pyJsonDumps } = await import("../src/pyjson.ts");
  for (const c of E.cases) {
    it(`${c.name}: Python file -> TS model -> file`, () => {
      const m = CameraModel.fromDict(JSON.parse(c.saved));
      const text = pyJsonDumps(m.toDict(), { indent: 1 });
      // every line identical except the derived values, which may differ in the last bit (libm vs V8)
      const a = text.split("\n");
      const b = c.saved.split("\n");
      expect(a.length).toBe(b.length);
      const derived = new Set([
        "focal_length_px_per_deg",
        "total_tilt_deg",
        "horizon_radius_px",
        "plate_scale_axis_arcmin_per_px",
        "plate_scale_horizon_arcmin_per_px",
      ]);
      let inZenith = false;
      for (let i = 0; i < a.length; i++) {
        const key = /"(\w+)"/.exec(b[i])?.[1] ?? "";
        if (key === "zenith_pixel") inZenith = true;
        else if (inZenith && b[i].trim() === "],") inZenith = false;
        if (a[i] !== b[i] && (derived.has(key) || inZenith)) {
          expect(
            Math.abs(
              Number(a[i].split(": ").pop()!.replace(",", "")) - Number(b[i].split(": ").pop()!.replace(",", "")),
            ),
          ).toBeLessThan(1e-9);
          continue;
        }
        expect(a[i]).toBe(b[i]);
      }
    });
  }
});
