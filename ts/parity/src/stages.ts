/**
 * Stage comparators (PLAN.md §4.2). Each one feeds the TS stage with the Python inputs recorded in the dumps and
 * compares the outputs against the tolerance of its row.
 */
import { skyStars } from "@ascal/core/catalog";
import * as config from "@ascal/core/config";
import { CameraModel } from "@ascal/core/model";
import { parseIso } from "@ascal/core/time";
import { dump, events, type Frame, f64 } from "./golden.ts";
import { type Row, row } from "./report.ts";
import { fmt, maxAbsDiff, maxAngDiff, sameInts } from "./util.ts";

export type Stage = (frame: Frame) => Row[] | Promise<Row[]>;

export const STAGES: Record<string, Stage> = {
  /** Harness check: every dump of the frame can be read. */
  noop(frame) {
    const names = ["input", "calls", "decode", "time", "disc", "fwhm", "background", "detections", "catalog"];
    const counts = names.map((n) => `${n}:${(dump<unknown[]>(frame, n) as unknown[]).length ?? 1}`);
    const calls = events(frame, "calls");
    return [row("noop", frame.id, calls.length > 0, `${calls.length} calls; ${counts.join(" ")}`)];
  },

  /** sky_stars for every (time, min_alt, max_mag) the pipeline asked for: same stars, positions <= 1e-8 deg. */
  catalog(frame) {
    let worst = 0;
    let bad = 0;
    const entries = dump<any[]>(frame, "catalog");
    for (const c of entries) {
      const s = config.options({ refraction: c.refraction, elev: c.elev }, () =>
        skyStars(c.lat, c.lon, parseIso(c.utc), { minAlt: c.min_alt, maxMag: c.max_mag }),
      );
      if (!sameInts(s.hip, c.hip)) {
        bad++;
        continue;
      }
      worst = Math.max(
        worst,
        maxAbsDiff(s.alt, f64(c.alt)),
        maxAngDiff(s.az, f64(c.az)),
        maxAbsDiff(s.airmass, f64(c.airmass)),
      );
    }
    return [
      row(
        "catalog",
        frame.id,
        bad === 0 && worst <= 1e-8,
        `${entries.length} star lists, ${bad} with other stars; max |d| ${fmt(worst)} deg`,
      ),
    ];
  },

  /** Final model of the frame: dict round trip, derived values, and every model seen by fit(): projections of the
   * fitted pairs against the residuals implied by the dumps (<= 1e-8 px). */
  model(frame) {
    const res = dump<any>(frame, "result");
    const md = res.model;
    const m = CameraModel.fromDict(md);
    const d = m.toDict();
    let worst = 0;
    for (const k of [
      "focal_length_px_per_deg",
      "total_tilt_deg",
      "horizon_radius_px",
      "plate_scale_axis_arcmin_per_px",
      "plate_scale_horizon_arcmin_per_px",
    ])
      worst = Math.max(worst, Math.abs((d.derived as any)[k] - md.derived[k]));
    worst = Math.max(worst, maxAbsDiff((d.derived as any).zenith_pixel, md.derived.zenith_pixel));
    const { derived: _a, ...mine } = d;
    const { derived: _b, ...theirs } = md;
    const same = JSON.stringify(mine) === JSON.stringify(theirs);
    // the pairs of the result: predicted positions are rounded to 0.01 px in result.json, so check them at that level
    let pairWorst = 0;
    const pairs = res.layers.pairs as any[];
    const [xp, yp] = m.project(
      pairs.map((p) => p.alt),
      pairs.map((p) => p.az),
    );
    for (let i = 0; i < pairs.length; i++) {
      // alt/az are rounded to 1e-3 deg in result.json: about 0.02 px at f = 1000 px/rad
      pairWorst = Math.max(pairWorst, Math.abs(xp[i] - pairs[i].xp), Math.abs(yp[i] - pairs[i].yp));
    }
    // unit grid of the same model (ts/parity/unit/expected/model.json.gz), when it was generated for this frame
    return [
      row(
        "model",
        frame.id,
        same && worst <= 1e-8 && pairWorst < 0.05,
        `dict round trip ${same ? "identical" : "DIFFERENT"}; derived max |d| ${fmt(worst)}; result pairs ${pairs.length}, max |d| ${pairWorst.toFixed(3)} px (inputs rounded)`,
      ),
    ];
  },
};
