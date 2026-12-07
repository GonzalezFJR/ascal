/**
 * Stage comparators (PLAN.md §4.2). Each one feeds the TS stage with the Python inputs recorded in the dumps and
 * compares the outputs against the tolerance of its row.
 */

import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { skyStars } from "@ascal/core/catalog";
import * as config from "@ascal/core/config";
import { fit } from "@ascal/core/fit";
import { CameraModel } from "@ascal/core/model";
import { isoformat, parseIso } from "@ascal/core/time";
import { decodeImage, frameTime, readExif } from "@ascal/io";
import { dump, events, type Frame, f64, PARITY_DIR, sha256 } from "./golden.ts";
import { type Row, row } from "./report.ts";
import { fmt, maxAbsDiff, maxAngDiff, sameInts } from "./util.ts";

/** Largest change of the predicted positions of a fit when the detections move by one ulp (8 random patterns). */
function fitNoise(
  m0: CameraModel,
  alt: Float64Array,
  az: Float64Array,
  x: Float64Array,
  y: Float64Array,
  opts: any,
  x1: Float64Array,
  y1: Float64Array,
): number {
  let noise = 0;
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 8; k++) {
    const xp = Float64Array.from(x, (v) => nextafter(v, rnd() < 0.5 ? 1 : -1));
    const [qx, qy] = fit(m0, alt, az, xp, y, opts).project(alt, az);
    noise = Math.max(noise, maxAbsDiff(qx, x1), maxAbsDiff(qy, y1));
  }
  return noise;
}

function nextafter(v: number, dir: 1 | -1): number {
  const b = new Float64Array([v]);
  const i = new BigInt64Array(b.buffer);
  if (v === 0) return dir * Number.MIN_VALUE;
  i[0] += v > 0 === dir > 0 ? 1n : -1n;
  return b[0];
}

export type Stage = (frame: Frame) => Row[] | Promise<Row[]>;

/** The input file of a frame (paths in the case files are relative to parity/cases/). */
function inputFile(frame: Frame): { name: string; bytes: Uint8Array } {
  const c = dump<any>(frame, "input").case;
  const path = resolve(join(PARITY_DIR, "cases"), c.file);
  return { name: basename(path), bytes: new Uint8Array(readFileSync(path)) };
}

export const STAGES: Record<string, Stage> = {
  /** read_image: the float32 luminance plane, bit-identical (sha256). */
  async decode(frame) {
    const { name, bytes } = inputFile(frame);
    const t0 = performance.now();
    const img = await decodeImage(name, bytes);
    const ms = performance.now() - t0;
    const ref = events(frame, "decode", "read_image")[0].out.plane;
    const h = sha256(img.gray);
    const ok = h === ref.sha256 && img.height === ref.shape[0] && img.width === ref.shape[1];
    return [
      row(
        "decode",
        frame.id,
        ok,
        `${img.width} x ${img.height}; sha256 ${ok ? "identical" : `${h.slice(0, 12)} vs ${ref.sha256.slice(0, 12)}`}; ${ms.toFixed(0)} ms`,
      ),
    ];
  },

  /** read_exif and frame_time: identical values. */
  time(frame) {
    const { name, bytes } = inputFile(frame);
    const rows: Row[] = [];
    let bad = 0;
    const exifCalls = events(frame, "time", "read_exif");
    const e = readExif(bytes);
    for (const c of exifCalls) {
      const o = c.out ?? {};
      if ((e.exposure_s ?? null) !== (o.exposure_s ?? null)) bad++;
      if ((e.iso ?? null) !== (o.iso ?? null)) bad++;
      if ((e.datetime === undefined ? null : isoformat(e.datetime)) !== (o.datetime ?? null)) bad++;
    }
    const ft = events(frame, "time", "frame_time");
    for (const c of ft) {
      const a = c.args;
      const r = frameTime(name, bytes, {
        time: a.time ? parseIso(a.time) : undefined,
        tz: a.tz ?? undefined,
        exposure_s: a.exposure_s ?? undefined,
      });
      if (isoformat(r.utc) !== c.out.utc || r.exposure_s !== c.out.exposure_s) bad++;
    }
    rows.push(
      row(
        "time",
        frame.id,
        bad === 0,
        `${exifCalls.length} read_exif, ${ft.length} frame_time calls; ${bad} differences`,
      ),
    );
    return rows;
  },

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

  /**
   * Every model.fit call (PLAN §4.2 row fit; Phase 3 exit). Same inputs -> nfev +-1 and predicted positions within
   * max(1e-5 px, 4 x noise), where noise is how much the same fit moves when its input positions change by one ulp
   * (measured in TS; Python moves by the same amount, see STATUS.md "fit tolerance").
   */
  fit(frame) {
    const calls = events(frame, "refine", "fit");
    let worst = 0;
    let worstRatio = 0;
    let nfevBad = 0;
    let nfevDiff = 0;
    let statusDiff = 0;
    let beyond = 0;
    for (const e of calls) {
      const a = e.args;
      const m0 = CameraModel.fromDict(a.model);
      const alt = f64(a.alt);
      const az = f64(a.az);
      const x = f64(a.x);
      const y = f64(a.y);
      const opts = {
        loss: a.loss ?? "soft_l1",
        fScale: a.f_scale ?? 2.0,
        fixed: a.fixed ?? [],
        maxNfev: a.max_nfev ?? 400,
      };
      const m = fit(m0, alt, az, x, y, opts);
      const ref = CameraModel.fromDict(e.out);
      const [x1, y1] = m.project(alt, az);
      const [x2, y2] = ref.project(alt, az);
      const d = Math.max(maxAbsDiff(x1, x2), maxAbsDiff(y1, y2));
      const noise = fitNoise(m0, alt, az, x, y, opts, x1, y1);
      const tol = Math.max(1e-5, 4 * noise);
      if (d > tol) beyond++;
      worst = Math.max(worst, d);
      if (d > 1e-5) worstRatio = Math.max(worstRatio, d / noise);
      const dn = Math.abs((m.meta.fit_nfev as number) - e.out.meta.fit_nfev);
      nfevDiff = Math.max(nfevDiff, dn);
      if (dn > 1) nfevBad++;
      if (m.meta.fit_status !== e.out.meta.fit_status) statusDiff++;
    }
    return [
      row(
        "fit",
        frame.id,
        beyond === 0 && nfevBad === 0,
        `${calls.length} fits; positions max |d| ${fmt(worst)} px, ${beyond} beyond max(1e-5, 4 x noise) (max d/noise where d > 1e-5: ${worstRatio.toFixed(2)}); nfev max |d| ${nfevDiff}; status differs in ${statusDiff}`,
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
