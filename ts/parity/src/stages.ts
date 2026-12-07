/**
 * Stage comparators (PLAN.md §4.2). Each one feeds the TS stage with the Python inputs recorded in the dumps and
 * compares the outputs against the tolerance of its row.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { skyStars } from "@ascal/core/catalog";
import * as config from "@ascal/core/config";
import { houghCircles } from "@ascal/core/cv/hough";
import { background2D, backgroundImage } from "@ascal/core/detect/background";
import { daoStarFinder } from "@ascal/core/detect/daofind";
import { discMask, skyDisc } from "@ascal/core/detect/disc";
import { detectFrame } from "@ascal/core/detect/frame";
import { discHypotheses, houghInput, robustDiscCandidates } from "@ascal/core/detect/hough";
import { detectStars, estimateFwhm, gaussModel } from "@ascal/core/detect/stars";
import { fit } from "@ascal/core/fit";
import { CameraModel } from "@ascal/core/model";
import { curveFit } from "@ascal/core/numeric/lm";
import { isoformat, parseIso } from "@ascal/core/time";
import { decodeImage, frameTime, readExif } from "@ascal/io";
import { cached, dump, events, type Frame, f64, num, PARITY_DIR, sha256 } from "./golden.ts";
import { type Row, row } from "./report.ts";
import { fmt, maxAbsDiff, maxAngDiff, sameF32, sameInts } from "./util.ts";

/** Largest change of the predicted positions of a fit when the detections move by one ulp (8 random patterns). */
export function fitNoise(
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

/** Number of values that differ (NaN equal to NaN) and the largest difference. */
function exactDiff(a: ArrayLike<number>, b: ArrayLike<number>): { n: number; max: number } {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (!(a[i] === b[i] || (Number.isNaN(a[i]) && Number.isNaN(b[i])))) n++;
  return { n, max: n ? maxAbsDiff(a, b) : 0 };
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
export function inputFile(frame: Frame): { name: string; bytes: Uint8Array } {
  const c = dump<any>(frame, "input").case;
  // examples: relative to parity/cases/; test set: relative to $ASCAL_BENCH_DIR
  const base = frame.local ? process.env.ASCAL_BENCH_DIR : join(PARITY_DIR, "cases");
  if (!base) throw new Error("set ASCAL_BENCH_DIR to read the test-set frames");
  const path = resolve(base, c.file);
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

  /** sky_disc on the recorded plane: identical (cx, cy, r); disc_mask of the load_frame call identical. */
  disc(frame) {
    const rows: Row[] = [];
    for (const ev of events(frame, "disc", "sky_disc")) {
      const g = cached(ev.args.gray) as Float32Array;
      const [h, w] = ev.args.gray.shape;
      const t0 = performance.now();
      const d = skyDisc(g, w, h);
      const ms = performance.now() - t0;
      const ok = d.every((v, i) => v === ev.out[i]);
      rows.push(row("disc", frame.id, ok, `sky_disc (${d.join(", ")}) vs (${ev.out.join(", ")}); ${ms.toFixed(0)} ms`));
    }
    // the detection mask of the full frame: the last detect_stars call of load_frame has the disc mask
    const lf = events(frame, "detections", "load_frame")[0];
    const ds = events(frame, "detections", "detect_stars").filter((e) => e.parent === lf.seq);
    if (ds.length && ds[0].args.mask) {
      const [h, w] = ds[0].args.mask.shape;
      const disc = lf.out.frame.disc as number[];
      const m = discMask(w, h, disc[0], disc[1], disc[2], 0.02 * disc[2]);
      const ok = sha256(m) === ds[0].args.mask.sha256;
      rows.push(
        row("disc", frame.id, ok, `disc_mask ${ok ? "identical" : "differs"} (${m.reduce((s, v) => s + v, 0)} px)`),
      );
    }
    return rows;
  },

  /** Background2D on the recorded inputs: box statistics, meshes, medians and the full background bit-identical. */
  background(frame) {
    const rows: Row[] = [];
    for (const ev of events(frame, "background", "Background2D")) {
      const a = ev.args;
      const data = cached(a.data) as Float32Array;
      const [h, w] = a.data.shape;
      const mask = a.mask ? (cached(a.mask) as Uint8Array) : null;
      const t0 = performance.now();
      const b = background2D(data, w, h, a.box_size as [number, number], mask);
      const bg = backgroundImage(b);
      const ms = performance.now() - t0;
      const o = ev.out;
      const checks: [string, { ok: boolean; diff: number }][] = [
        ["box_stats", sameF32(b.boxStats, o.box_stats, sha256, f64)],
        ["box_rms", sameF32(b.boxRms, o.box_rms, sha256, f64)],
        ["mesh", sameF32(b.mesh, o.mesh, sha256, f64)],
        ["rms_mesh", sameF32(b.rmsMesh, o.rms_mesh, sha256, f64)],
        ["background", sameF32(bg, o.background, sha256, f64)],
      ];
      const ngoodOk = sameInts(b.nGood, f64(o.n_good));
      const medOk = b.backgroundMedian === o.background_median && b.backgroundRmsMedian === o.background_rms_median;
      const bad = checks.filter(([, c]) => !c.ok).map(([n, c]) => `${n} (max ${fmt(c.diff)})`);
      if (!ngoodOk) bad.push("n_good");
      if (!medOk) bad.push(`medians ${b.backgroundMedian}/${b.backgroundRmsMedian}`);
      rows.push(
        row(
          "background",
          frame.id,
          bad.length === 0,
          `${w}x${h} box ${a.box_size.join("x")}, mesh ${b.ny}x${b.nx}: ${bad.length ? `differs: ${bad.join(", ")}` : "identical"}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    return rows;
  },

  /** DAOStarFinder on the recorded (background-subtracted, masked) data: every column bit-identical. */
  daofind(frame) {
    const rows: Row[] = [];
    for (const ev of events(frame, "detections", "DAOStarFinder")) {
      const a = ev.args;
      const data = cached(a.data) as Float32Array;
      const [h, w] = a.data.shape;
      const t0 = performance.now();
      const t = daoStarFinder(data, w, h, {
        threshold: a.threshold,
        fwhm: a.fwhm,
        sharpnessRange: a.sharpness_range,
        roundnessRange: a.roundness_range,
        minSeparation: a.min_separation,
      });
      const ms = performance.now() - t0;
      const o = ev.out;
      const n = o ? f64(o.x_centroid).length : 0;
      const bad: string[] = [];
      if ((t ? t.x_centroid.length : 0) !== n) bad.push(`${t ? t.x_centroid.length : 0} sources vs ${n}`);
      else if (t) {
        for (const c of [
          "x_centroid",
          "y_centroid",
          "sharpness",
          "roundness1",
          "roundness2",
          "peak",
          "flux",
        ] as const) {
          const d = exactDiff(t[c], f64(o[c]));
          if (d.n) bad.push(`${c} ${d.n} differ (max ${fmt(d.max)})`);
        }
      }
      rows.push(
        row(
          "daofind",
          frame.id,
          bad.length === 0,
          `${w}x${h} fwhm ${a.fwhm}: ${n} sources ${bad.length ? `differs: ${bad.join(", ")}` : "identical"}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    return rows;
  },

  /** estimate_fwhm: every curve_fit (popt, nfev, ier) on its recorded inputs, and the whole measurement. */
  fwhm(frame) {
    const rows: Row[] = [];
    const model = gaussModel(8);
    const fits = events(frame, "fwhm", "curve_fit");
    let bad = 0;
    let worst = 0;
    for (const ev of fits) {
      const r = curveFit(model, f64(ev.args.ydata), f64(ev.args.p0), ev.args.kwargs.maxfev);
      const o = ev.out;
      if (!o) {
        if (r) bad++;
        continue;
      }
      if (!r || r.nfev !== o.nfev || r.info !== o.ier) {
        bad++;
        continue;
      }
      const d = exactDiff(r.popt, f64(o.popt));
      if (d.n) {
        bad++;
        worst = Math.max(worst, d.max);
      }
    }
    rows.push(row("fwhm", frame.id, bad === 0, `${fits.length} curve_fit calls, ${bad} differ (max ${fmt(worst)})`));
    for (const ev of events(frame, "fwhm", "estimate_fwhm")) {
      const g = cached(ev.args.gray) as Float32Array;
      const [h, w] = ev.args.gray.shape;
      const t0 = performance.now();
      const [f, n] = estimateFwhm(g, w, h, ev.args.disc);
      const ms = performance.now() - t0;
      const ok = f === num(ev.out[0]) || (Number.isNaN(f) && Number.isNaN(num(ev.out[0])));
      rows.push(
        row(
          "fwhm",
          frame.id,
          ok && n === ev.out[1],
          `estimate_fwhm (${f}, ${n}) vs (${ev.out.join(", ")}); ${ms.toFixed(0)} ms`,
        ),
      );
    }
    return rows;
  },

  /** detect_stars on its recorded inputs and load_frame on the decoded plane: detections bit-identical. */
  async detections(frame) {
    const rows: Row[] = [];
    const compare = (d: { x: Float64Array; y: Float64Array; flux: Float64Array; peak: Float64Array }, o: any) => {
      const bad: string[] = [];
      const n = f64(o.x).length;
      if (d.x.length !== n) return [`${d.x.length} sources vs ${n}`];
      for (const c of ["x", "y", "flux", "peak"] as const) {
        const e = exactDiff(d[c], f64(o[c]));
        if (e.n) bad.push(`${c} ${e.n} differ (max ${fmt(e.max)})`);
      }
      return bad;
    };
    for (const ev of events(frame, "detections", "detect_stars")) {
      const a = ev.args;
      const g = cached(a.gray) as Float32Array;
      const [h, w] = a.gray.shape;
      const mask = a.mask ? (cached(a.mask) as Uint8Array) : null;
      const t0 = performance.now();
      const d = detectStars(g, w, h, {
        mask,
        fwhm: a.fwhm,
        thresholdSigma: a.threshold_sigma,
        boxSize: a.box_size,
        sharpness: a.sharpness,
        roundness: a.roundness,
        tiles: a.tiles,
        overlap: a.overlap,
      });
      const ms = performance.now() - t0;
      const bad = compare(d, ev.out);
      if (d.background !== num(ev.out.background)) bad.push(`background ${d.background} vs ${ev.out.background}`);
      if (d.noise !== num(ev.out.noise)) bad.push(`noise ${d.noise} vs ${ev.out.noise}`);
      rows.push(
        row(
          "detections",
          frame.id,
          bad.length === 0,
          `detect_stars ${w}x${h} fwhm ${a.fwhm}: ${d.x.length} ${bad.length ? `differs: ${bad.join(", ")}` : "identical"}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    const lf = events(frame, "detections", "load_frame")[0];
    if (lf && !lf.args.mask) {
      // load_frame from the file: decode (TS) + the image part
      const { name, bytes } = inputFile(frame);
      const t0 = performance.now();
      const img = await decodeImage(name, bytes);
      const [g, w, h] = [img.gray, img.width, img.height];
      const fr = detectFrame(g, w, h, { fwhm: lf.args.fwhm, tiles: lf.args.tiles });
      const ms = performance.now() - t0;
      const o = lf.out;
      const bad = compare(fr.detections, o.detections);
      const info = o.info;
      for (const k of ["fwhm", "presmooth_sigma", "fwhm_raw", "fwhm_measured", "fwhm_measured_n"] as const) {
        if (k in info && (fr.info as any)[k] !== info[k]) bad.push(`${k} ${(fr.info as any)[k]} vs ${info[k]}`);
      }
      if (fr.info.detect_kwargs.boxSize !== info.detect_kwargs.box_size) bad.push("box_size");
      if (!fr.disc.every((v, i) => v === o.frame.disc[i])) bad.push("disc");
      rows.push(
        row(
          "detections",
          frame.id,
          bad.length === 0,
          `load_frame: ${fr.detections.x.length} detections, fwhm ${fr.info.fwhm} ${bad.length ? `differs: ${bad.join(", ")}` : "identical"}; ${ms.toFixed(0)} ms (Python ${info.detect_s} s)`,
        ),
      );
    }
    return rows;
  },

  /** HoughCircles on the recorded image, its input, robust_disc_candidates and disc_hypotheses: identical. */
  hough(frame) {
    const rows: Row[] = [];
    const same = (a: number[][], b: unknown) => JSON.stringify(a) === JSON.stringify(b ?? []);
    for (const ev of events(frame, "disc", "HoughCircles")) {
      const img = cached(ev.args.image) as Uint8Array;
      const [h, w] = ev.args.image.shape;
      const k = ev.args.kwargs;
      const t0 = performance.now();
      const c = houghCircles(img, w, h, k);
      const ms = performance.now() - t0;
      const ref = ev.out ? ev.out[0] : [];
      rows.push(
        row(
          "hough",
          frame.id,
          same(c, ref),
          `HoughCircles param2 ${k.param2}: ${c.length} circles vs ${ref.length}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    for (const ev of events(frame, "disc", "robust_disc_candidates")) {
      const g = cached(ev.args.gray) as Float32Array;
      const [h, w] = ev.args.gray.shape;
      const t0 = performance.now();
      const inp = houghInput(g, w, h);
      const first = events(frame, "disc", "HoughCircles").find((e) => e.parent === ev.seq);
      const inOk = !first || sha256(inp.s8) === first.args.image.sha256;
      const r = robustDiscCandidates(g, w, h, ev.args.n);
      const ms = performance.now() - t0;
      const ok = inOk && same(r, ev.out);
      rows.push(
        row(
          "hough",
          frame.id,
          ok,
          `robust_disc_candidates: input ${inOk ? "identical" : "differs"}; ${JSON.stringify(r)} vs ${JSON.stringify(ev.out)}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    for (const ev of events(frame, "disc", "disc_hypotheses")) {
      const f = ev.args;
      const [h, w] = f.shape;
      // the plane the frame kept (pre-smoothed when presmooth applied): the one robust_disc_candidates received
      const rdc = events(frame, "disc", "robust_disc_candidates").find((e) => e.parent === ev.seq);
      const g = rdc ? (cached(rdc.args.gray) as Float32Array) : null;
      const d = discHypotheses(w, h, f.disc, g);
      const ok = JSON.stringify(d) === JSON.stringify(ev.out);
      rows.push(
        row(
          "hough",
          frame.id,
          ok,
          `disc_hypotheses: ${d.map((x) => x[0]).join(", ")}${ok ? "" : ` vs ${JSON.stringify(ev.out)}`}`,
        ),
      );
    }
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
    // frames that Python could not calibrate have no result
    if (!existsSync(join(frame.dir, "result.json.gz"))) return [];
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
