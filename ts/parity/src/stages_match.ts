/**
 * Phase 6 stage comparators (PLAN §4.2 rows DistMap, raster_pose, quick_pose_fit, associate, refine, gate and the
 * cascade; §4.3 end to end). Frames are rebuilt from the dumps: the detections of a frame summary are found by the
 * sha256 of their x column among the detect_stars outputs (direct or mirrored).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { CalibrationError, CalibrationResult, calibrate, evaluate, refine, type Site } from "@ascal/core/calibrate";
import { gate, mirrored, quickPoseFit, rasterPose } from "@ascal/core/cascade";
import { loadCatalog, skyStars } from "@ascal/core/catalog";
import * as config from "@ascal/core/config";
import { type Frame as CalFrame, detectFrame } from "@ascal/core/detect/frame";
import type { Detections } from "@ascal/core/detect/stars";
import { associate, Pairs } from "@ascal/core/match";
import { CameraModel } from "@ascal/core/model";
import { median } from "@ascal/core/numeric/pymath";
import { buildResult } from "@ascal/core/result";
import { parseIso } from "@ascal/core/time";
import { decodeImage, frameTime } from "@ascal/io";
import { bools, cached, dump, type Event, events, type Frame, f64, PARITY_DIR } from "./golden.ts";
import { type Row, row } from "./report.ts";
import { fitNoise, inputFile } from "./stages.ts";
import { fmt, maxAbsDiff } from "./util.ts";

const cat = () => loadCatalog();

// ---------------------------------------------------------------------------------------------------------------
// rebuilding frames and models from the dumps

const sha16 = (x: Float64Array) =>
  createHash("sha256")
    .update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength))
    .digest("hex")
    .slice(0, 16);

const registries = new Map<string, Map<string, Detections>>();

/** Every detection set of the run (load_frame and redetect outputs), direct and mirrored, by sha256(x)[:16]. */
function registry(frame: Frame): Map<string, Detections> {
  const hit = registries.get(frame.id);
  if (hit) return hit;
  const reg = new Map<string, Detections>();
  const w = (dump<any>(frame, "decode")[0]?.out?.shape ?? [0, 0])[1];
  for (const ev of events(frame, "detections", "detect_stars")) {
    if (!ev.out) continue;
    const d: Detections = {
      x: f64(ev.out.x),
      y: f64(ev.out.y),
      flux: f64(ev.out.flux),
      peak: f64(ev.out.peak),
      background: ev.out.background,
      noise: ev.out.noise,
    };
    reg.set(sha16(d.x), d);
    const m = { ...d, x: d.x.map((v) => w - 1 - v) };
    reg.set(sha16(m.x), m);
  }
  registries.set(frame.id, reg);
  return reg;
}

/** A calibration frame from a dumped frame summary (no image). */
function frameFrom(frame: Frame, s: any): CalFrame {
  const det = registry(frame).get(s.det_x_sha256);
  if (!det) throw new Error(`detections ${s.det_x_sha256} not found in the dumps`);
  const [h, w] = s.shape;
  return {
    name: "",
    utc: parseIso(s.utc),
    exposure_s: 0,
    width: w,
    height: h,
    disc: s.disc,
    detections: det,
    gray: null,
    info: { fwhm_mode: "fixed", fwhm: 0, detect_kwargs: { fwhm: 0, tiles: 1 }, n_detections: det.x.length },
    mask: null,
  };
}

const model = (d: any) => CameraModel.fromDict(d);

function siteOf(frame: Frame): Site {
  const c = dump<any>(frame, "input").case;
  return { lat: c.lat, lon: c.lon, elev: c.elev ?? 0.0 };
}

const withElev = <T>(frame: Frame, fn: () => T): T => config.options({ elev: siteOf(frame).elev }, fn);

/** Largest and median distance between the projections of two models on the §4.3 grid (alt 3-90 by 1, az by 2). */
export function gridDiff(a: CameraModel, b: CameraModel): { max: number; median: number } {
  const alt: number[] = [];
  const az: number[] = [];
  for (let h = 3; h <= 90; h++) {
    for (let z = 0; z < 360; z += 2) {
      alt.push(h);
      az.push(z);
    }
  }
  const [x1, y1] = a.project(alt, az);
  const [x2, y2] = b.project(alt, az);
  const d: number[] = [];
  for (let i = 0; i < alt.length; i++) {
    const inA = Number.isFinite(x1[i]) && x1[i] >= 0 && x1[i] < a.width && y1[i] >= 0 && y1[i] < a.height;
    if (!inA) continue;
    d.push(Math.hypot(x1[i] - x2[i], y1[i] - y2[i]));
  }
  d.sort((p, q) => p - q);
  return { max: d.length ? d[d.length - 1] : 0, median: d.length ? d[d.length >> 1] : 0 };
}

function pairsFrom(o: any): Pairs {
  return new Pairs(
    f64(o.alt),
    f64(o.az),
    f64(o.x),
    f64(o.y),
    f64(o.mag),
    Int32Array.from(f64(o.hip)),
    f64(o.flux),
    Int32Array.from(f64(o.frame)),
  );
}

/** Same pairs: detections and stars identical; alt/az within the catalogue tolerance (1e-8 deg, PLAN §4.2). */
function samePairs(a: Pairs, b: Pairs): boolean {
  if (a.length !== b.length) return false;
  for (const k of ["x", "y", "mag", "hip", "flux"] as const)
    for (let i = 0; i < a.length; i++) if (a[k][i] !== b[k][i]) return false;
  for (const k of ["alt", "az"] as const)
    for (let i = 0; i < a.length; i++) if (Math.abs(a[k][i] - b[k][i]) > 1e-8) return false;
  return true;
}

const boolMask = (v: unknown) => Uint8Array.from(bools(v), (x) => (x ? 1 : 0));

function sibling(frame: Frame, dumpName: string, fn: string, ev: Event): Event | undefined {
  let best: Event | undefined;
  for (const e of events(frame, dumpName, fn))
    if (e.parent === ev.parent && e.seq < ev.seq && (!best || e.seq > best.seq)) best = e;
  return best;
}

function parentOf(frame: Frame, ev: Event): Event | undefined {
  for (const n of ["pose", "refine", "cascade"]) {
    const e = events(frame, n).find((x) => x.seq === ev.parent);
    if (e) return e;
  }
  return undefined;
}

/**
 * A result with its detections layer ordered by (-flux, x, y): the layer is in np.argsort(-flux) order, whose order
 * of equal fluxes (x86-simd-sort) is not reproduced, so it is compared as a set.
 */
function canonResult(r: any): any {
  const L = r.layers.detections;
  const idx = L.x.map((_: number, i: number) => i);
  idx.sort((i: number, j: number) => L.flux[j] - L.flux[i] || L.x[i] - L.x[j] || L.y[i] - L.y[j]);
  const pick = (a: number[]) => idx.map((i: number) => a[i]);
  return { ...r, layers: { ...r.layers, detections: { x: pick(L.x), y: pick(L.y), flux: pick(L.flux) } } };
}

/**
 * Deep comparison of two JSON values. Numbers may differ by one unit of the rounding of the reference (its decimals);
 * timing fields (*_s) are skipped. Returns structural differences, the count of numbers beyond one unit and the
 * largest difference among pixel coordinates (x, y, xp, yp, line points, labels, markers).
 */
function compareJson(a: any, b: any, path: string) {
  const out = { structure: [] as string[], numbers: 0, beyondUnit: 0, coordMax: 0, worst: "" };
  const coordKey = /(^|\.)(x|y|xp|yp|label|line|lines|zenith|centre|\d+)$/;
  const walk = (u: any, v: any, p: string) => {
    if (/_s$/.test(p) || /\.(elapsed_s|refine_s|pose_s|priors_s|detect_s)$/.test(p)) return;
    if (typeof v === "number" && typeof u === "number") {
      out.numbers++;
      const dec = (String(v).split(".")[1] ?? "").length;
      const unit = 10 ** -Math.min(Math.max(dec, 0), 15);
      const diff = Math.abs(u - v);
      // unrounded values (summary statistics) differ in the last bits through the residuals (model tolerance 1e-8 px)
      if (diff > 1.01 * unit && diff > 1e-9 * Math.max(1, Math.abs(v))) {
        out.beyondUnit++;
        if (!out.worst) out.worst = `${p}: ${u} vs ${v}`;
      }
      if (coordKey.test(p) || /layers\.(detections|grid|cardinal|constellations)/.test(p))
        out.coordMax = Math.max(out.coordMax, diff);
      return;
    }
    if (v === null || u === null || typeof v !== "object" || typeof u !== "object") {
      if (u !== v && !(u === null && v === null))
        out.structure.push(`${p}: ${JSON.stringify(u)?.slice(0, 40)} vs ${JSON.stringify(v)?.slice(0, 40)}`);
      return;
    }
    if (Array.isArray(v)) {
      if (!Array.isArray(u) || u.length !== v.length) {
        out.structure.push(`${p}: length ${Array.isArray(u) ? u.length : typeof u} vs ${v.length}`);
        return;
      }
      for (let i = 0; i < v.length; i++) walk(u[i], v[i], `${p}.${i}`);
      return;
    }
    const keys = new Set([...Object.keys(u), ...Object.keys(v)]);
    for (const k of keys) {
      if (!(k in u) || !(k in v)) {
        out.structure.push(`${p}.${k}: missing in ${k in u ? "Python" : "TS"}`);
        continue;
      }
      walk(u[k], v[k], `${p}.${k}`);
    }
  };
  walk(a, b, path);
  if (out.worst) out.structure.length === 0 && out.structure.push(`first number beyond one unit: ${out.worst}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

export const STAGES_MATCH: Record<string, (frame: Frame) => Row[] | Promise<Row[]>> = {
  /** raster_pose on the recorded frame: every count cube identical, the candidates identical. */
  pose(frame) {
    const rows: Row[] = [];
    const site = siteOf(frame);
    for (const ev of events(frame, "pose", "raster_pose")) {
      const fr = frameFrom(frame, ev.args.frame);
      const cubes: Int16Array[] = [];
      const t0 = performance.now();
      const out = withElev(frame, () =>
        rasterPose(fr, site, cat(), ev.args.disc, { top: ev.args.top, onCube: (c) => cubes.push(c.slice()) }),
      );
      const ms = performance.now() - t0;
      const ref = events(frame, "pose", "pose_cube")
        .filter((e) => e.parent === ev.seq)
        .sort((a, b) => a.seq - b.seq);
      let badCubes = 0;
      let badCells = 0;
      ref.forEach((e, k) => {
        const r = cached(e.out.cube) as unknown as Int16Array;
        const c = cubes[k];
        let n = 0;
        if (!c || c.length !== new Int16Array(r.buffer).length) n = 1;
        else {
          const rr = new Int16Array(r.buffer, r.byteOffset, r.byteLength / 2);
          for (let i = 0; i < rr.length; i++) if (rr[i] !== c[i]) n++;
        }
        if (n) badCubes++;
        badCells += n;
      });
      const okC =
        out.length === ev.out.length &&
        out.every(
          ([n, m], i) =>
            n === ev.out[i].n &&
            m.cx === ev.out[i].model.cx &&
            m.cy === ev.out[i].model.cy &&
            m.f === ev.out[i].model.f &&
            m.psi === ev.out[i].model.psi,
        );
      rows.push(
        row(
          "pose",
          frame.id,
          badCubes === 0 && okC && cubes.length === ref.length,
          `raster_pose ${ev.args.frame.frame}: ${cubes.length} cubes, ${badCubes} differ (${badCells} cells); candidates ${okC ? "identical" : `differ: ${JSON.stringify(out.map(([n, m]) => [n, m.psi, m.f]))} vs ${JSON.stringify(ev.out.map((o: any) => [o.n, o.model.psi, o.model.f]))}`}; ${ms.toFixed(0)} ms`,
        ),
      );
    }
    return rows;
  },

  /**
   * quick_pose_fit: the same score, and the fitted pose within the fit tolerance of the `fit` stage (positions of
   * the fitted pairs within max(1e-5 px, 4 x the noise of the fit itself)).
   */
  quickpose(frame) {
    const site = siteOf(frame);
    const evs = events(frame, "pose", "quick_pose_fit");
    let bad = 0;
    let worst = 0;
    let worstRatio = 0;
    for (const ev of evs) {
      const fr = frameFrom(frame, ev.args.frame);
      const [n, m] = withElev(frame, () => quickPoseFit(model(ev.args.model), fr, site, cat()));
      const fe = events(frame, "refine", "fit").find((e) => e.parent === ev.seq);
      let d = 0;
      let tol = 1e-5;
      if (fe) {
        const a = fe.args;
        const [alt, az, x, y] = [f64(a.alt), f64(a.az), f64(a.x), f64(a.y)];
        const [x1, y1] = m.project(alt, az);
        const [x2, y2] = model(ev.out.model).project(alt, az);
        d = Math.max(maxAbsDiff(x1, x2), maxAbsDiff(y1, y2));
        const opts = {
          loss: a.loss ?? "soft_l1",
          fScale: a.f_scale ?? 2.0,
          fixed: a.fixed ?? [],
          maxNfev: a.max_nfev ?? 400,
        };
        tol = Math.max(1e-5, 4 * fitNoise(model(a.model), alt, az, x, y, opts, x1, y1));
      }
      worst = Math.max(worst, d);
      if (d > 1e-5) worstRatio = Math.max(worstRatio, d / (tol / 4));
      if (n !== ev.out.n || d > tol) bad++;
    }
    return [
      row(
        "quickpose",
        frame.id,
        bad === 0,
        `${evs.length} quick_pose_fit, ${bad} differ; fitted positions max ${fmt(worst)} px (max d/noise ${worstRatio.toFixed(2)})`,
      ),
    ];
  },

  /** associate with the recorded model and stars: identical pairs. */
  associate(frame) {
    const evs = events(frame, "refine", "associate");
    let bad = 0;
    for (const ev of evs) {
      const p = parentOf(frame, ev);
      const ss = sibling(frame, "refine", "sky_stars", ev);
      const summary = p?.args?.frame ?? p?.args?.frames?.[0];
      if (!p || !ss || !summary) {
        bad++;
        continue;
      }
      const [lat, lon, utc, minAlt, maxMag, refraction, elev] = JSON.parse(ss.args.key);
      const fr = frameFrom(frame, summary);
      const pairs = config.options({ refraction, elev }, () => {
        const stars = skyStars(lat, lon, parseIso(utc), {
          minAlt,
          maxMag,
          catalog: cat(),
          model: ss.args.model ? model(ss.args.model) : null,
        });
        return associate(model(ev.args.model), stars, fr.detections, {
          radius: ev.args.radius,
          nBrightest: ev.args.n_brightest ?? null,
        });
      });
      if (!samePairs(pairs, pairsFrom(ev.out))) bad++;
    }
    return [row("associate", frame.id, bad === 0, `${evs.length} associate calls, ${bad} with other pairs`)];
  },

  /** refine from the recorded model: same outcome, pairs and mask; final model within 1e-4 px. */
  refine(frame) {
    const site = siteOf(frame);
    const rows: Row[] = [];
    for (const ev of events(frame, "refine", "refine")) {
      const frs = ev.args.frames.map((s: any) => frameFrom(frame, s));
      const t0 = performance.now();
      let res: CalibrationResult | null = null;
      let err = "";
      try {
        res = withElev(frame, () => refine(model(ev.args.model), frs, site, cat()));
      } catch (e) {
        if (!(e instanceof CalibrationError)) throw e;
        err = e.message;
      }
      const ms = performance.now() - t0;
      let ok: boolean;
      let msg: string;
      if (ev.raised) {
        ok = err === ev.raised.message;
        msg = ok ? `raised as Python: ${err.slice(0, 60)}` : `"${err || "no error"}" vs "${ev.raised.message}"`;
      } else if (!res) {
        ok = false;
        msg = `raised "${err}" where Python did not`;
      } else {
        const pr = pairsFrom(ev.out.pairs);
        const same = samePairs(res.pairs, pr);
        const keep = boolMask(ev.out.inliers);
        const mask = same && res.inliers.every((v, i) => v === keep[i]);
        const g = gridDiff(res.model, model(ev.out.model)).max;
        ok = same && mask && g <= 1e-4;
        msg = `${res.pairs.length} pairs ${same ? "identical" : `vs ${pr.length}`}, mask ${mask ? "identical" : "differs"}, model max ${fmt(g)} px`;
      }
      rows.push(row("refine", frame.id, ok, `refine: ${msg}; ${ms.toFixed(0)} ms`));
    }
    return rows;
  },

  /** gate on the preceding refinement result: same decision and message. */
  gate(frame) {
    const site = siteOf(frame);
    const evs = events(frame, "refine", "gate");
    let bad = 0;
    const diffs: string[] = [];
    for (const ev of evs) {
      const r = sibling(frame, "refine", "refine", ev);
      if (!r?.out) {
        bad++;
        continue;
      }
      const res = new CalibrationResult(model(r.out.model), pairsFrom(r.out.pairs), boolMask(r.out.inliers));
      const fr = frameFrom(frame, ev.args.frame);
      const [ok, why] = withElev(frame, () => gate(res, fr, site, cat(), ev.args.margin));
      if (ok !== ev.out.ok || why !== ev.out.why) {
        bad++;
        diffs.push(`${why} vs ${ev.out.why}`);
      }
    }
    return [
      row("gate", frame.id, bad === 0, `${evs.length} gate calls, ${bad} differ${diffs.length ? `: ${diffs[0]}` : ""}`),
    ];
  },

  /** End to end from the file (PLAN §4.3): outcome, accepted step, model, pairs and residuals. */
  async cascade(frame) {
    const input = dump<any>(frame, "input");
    const c = input.case;
    const site: Site = { lat: c.lat, lon: c.lon, elev: c.elev ?? 0.0 };
    const { name, bytes } = inputFile(frame);
    const t0 = performance.now();
    const img = await decodeImage(name, bytes);
    const ft = frameTime(name, bytes, {
      time: c.utc ? parseIso(`${c.utc}+00:00`) : undefined,
      tz: c.tz ?? undefined,
      exposure_s: c.exposure ?? undefined,
      fits: img.fits,
    } as any);
    const det = detectFrame(img.gray, img.width, img.height, { fwhm: "auto" });
    const fr: CalFrame = { ...det, name, utc: ft.utc, exposure_s: ft.exposure_s };
    const tDet = performance.now() - t0;
    const py = input.outcome;
    let res: CalibrationResult | null = null;
    let err = "";
    try {
      res = config.options({ max_time: input.options.max_time, parity: input.options.parity }, () =>
        calibrate([fr], site, { maxTime: input.options.max_time }),
      );
    } catch (e) {
      if (!(e instanceof CalibrationError)) throw e;
      err = e.message;
    }
    const ms = performance.now() - t0;
    if (py.outcome !== "calibrated") {
      const ok = !res && err === py.message;
      return [
        row(
          "cascade",
          frame.id,
          ok,
          `${res ? "calibrated" : `error "${err.slice(0, 50)}"`} vs Python error; ${(ms / 1000).toFixed(1)} s`,
        ),
      ];
    }
    if (!res) return [row("cascade", frame.id, false, `error "${err}" vs calibrated; ${(ms / 1000).toFixed(1)} s`)];
    const rows: Row[] = [];
    const cal = events(frame, "cascade", "calibrate")[0];
    const pm = model(cal.out.model);
    const g = gridDiff(res.model, pm);
    const s = res.summary();
    const ps = py.summary;
    const acc = res.info.cascade?.accepted ?? {};
    const pacc = events(frame, "cascade", "calibrate_fast")[0]?.out?.log ?? {};
    // radial prior: a tie (two priors converging to the same fit) is decided by the last bit of the score
    const tsPrior = JSON.stringify(res.info.cascade?.radial_prior);
    const pyPrior = JSON.stringify(pacc.radial_prior);
    let priorNote = "";
    let samePrior = tsPrior === pyPrior;
    if (!samePrior) {
      const fits = events(frame, "refine", "refine").filter((e) => e.out);
      const stat = (k: string) => {
        const e = fits.filter((x) => JSON.stringify(x.args.model.k) === k).pop();
        if (!e) return null;
        const keep = bools(e.out.inliers);
        const d = model(e.out.model);
        const r = new CalibrationResult(d, pairsFrom(e.out.pairs), Uint8Array.from(keep, Number));
        return [r.nInliers, median(r.inlierResiduals())];
      };
      const a = stat(tsPrior);
      const b = stat(pyPrior);
      // same pairs and medians within the refine tolerance (1e-4 px): the scores differ below the noise of the fits
      samePrior = !!a && !!b && a[0] === b[0] && Math.abs(a[1] - b[1]) <= 1e-4;
      if (samePrior)
        priorNote = ` (prior ${tsPrior} vs ${pyPrior}: tie: same pairs and medians within 1e-4 px in Python)`;
    }
    const sameStep =
      acc.disc === pacc.accepted?.disc &&
      acc.detection === pacc.accepted?.detection &&
      acc.parity === pacc.accepted?.parity &&
      samePrior;
    const dn = Math.abs(s.n_pairs - ps.n_pairs);
    const checks = {
      step: sameStep,
      model: g.max <= 0.15 && g.median <= 0.05,
      pairs: dn <= Math.max(3, 0.01 * ps.n_pairs),
      median: Math.abs(s.median_px - ps.median_px) <= 0.02,
      rms: Math.abs(s.rms_px - ps.rms_px) <= 0.03,
    };
    const ok = Object.values(checks).every(Boolean);
    // result.json of the TS calibration against Python's (§4.3: same entries, coordinates within 0.15 px)
    const tsRes = buildResult(
      fr,
      res,
      site,
      py.summary ? dump<any>(frame, "result").timings : { detection_s: 0, calibration_s: 0, total_s: 0 },
    );
    const rd = compareJson(canonResult(tsRes), canonResult(dump<any>(frame, "result")), "");
    const resultOk = rd.structure.filter((x) => !x.startsWith("first number")).length === 0 && rd.coordMax <= 0.15;
    rows.push(
      row(
        "cascade",
        frame.id,
        resultOk,
        `result.json: ${rd.numbers} numbers, ${rd.beyondUnit} beyond one rounding unit, max coordinate |d| ${fmt(rd.coordMax)} px${rd.structure.length ? `; ${rd.structure.slice(0, 2).join("; ")}` : ""}`,
      ),
    );
    return [
      ...rows,
      row(
        "cascade",
        frame.id,
        ok,
        `${s.n_pairs} vs ${ps.n_pairs} pairs, median ${s.median_px.toFixed(3)} vs ${ps.median_px.toFixed(3)}, model max ${fmt(g.max)} / median ${fmt(g.median)} px, step ${sameStep ? `same${priorNote}` : `${JSON.stringify([acc.disc, acc.detection, acc.parity])} vs ${JSON.stringify([pacc.accepted?.disc, pacc.accepted?.detection, pacc.accepted?.parity])}`}${
          ok
            ? ""
            : ` [${Object.entries(checks)
                .filter(([, v]) => !v)
                .map(([k]) => k)
                .join(", ")}]`
        }; detect ${(tDet / 1000).toFixed(1)} s, total ${(ms / 1000).toFixed(1)} s`,
      ),
    ];
  },

  /** calibrate with several frames and decentering, with an initial model (direct and mirrored), and evaluate. */
  async extra(frame) {
    if (frame.id !== "zro_0708") return [];
    const ref = JSON.parse(gunzipSync(readFileSync(join(PARITY_DIR, "golden", "extra.json.gz"))).toString("utf8"));
    const cases = JSON.parse(readFileSync(join(PARITY_DIR, "cases", "examples.json"), "utf8"));
    const frs: Record<string, CalFrame> = {};
    for (const c of cases) {
      const path = resolve(join(PARITY_DIR, "cases"), c.file);
      const bytes = new Uint8Array(readFileSync(path));
      const name = basename(path);
      const img = await decodeImage(name, bytes);
      const ft = frameTime(name, bytes, { time: parseIso(`${c.utc}+00:00`), exposure_s: c.exposure });
      const det = detectFrame(img.gray, img.width, img.height, { fwhm: "auto" });
      frs[c.id] = { ...det, name, utc: ft.utc, exposure_s: ft.exposure_s };
    }
    const c0 = cases[0];
    const site: Site = { lat: c0.lat, lon: c0.lon, elev: c0.elev };
    const rows: Row[] = [];
    const check = (label: string, res: CalibrationResult, r: any) => {
      const g = gridDiff(res.model, model(r.model));
      const s = res.summary();
      const ok =
        g.max <= 0.15 &&
        g.median <= 0.05 &&
        Math.abs(s.n_pairs - r.n_inliers) <= Math.max(3, 0.01 * r.n_inliers) &&
        Math.abs(s.median_px - r.median_px) <= 0.02 &&
        Math.abs(s.rms_px - r.rms_px) <= 0.03 &&
        JSON.stringify(res.info.cascade?.accepted ?? null) === JSON.stringify(r.accepted);
      rows.push(
        row(
          "extra",
          frame.id,
          ok,
          `${label}: ${s.n_pairs} vs ${r.n_inliers} inliers, median ${s.median_px.toFixed(4)} vs ${r.median_px.toFixed(4)}, model max ${fmt(g.max)} px${
            res.model.p
              ? `, p = ${Array.from(res.model.p)
                  .map((v) => v.toExponential(3))
                  .join(", ")}`
              : ""
          }`,
        ),
      );
    };
    config.options({ max_time: 1e6, workers: 1 }, () => {
      const a = calibrate([frs.zro_0708, frs.zro_0809], site, { decentering: true });
      check("2 frames + decentering", a, ref.multi_decentering);
      check("initial", calibrate([frs.zro_0728], site, { initial: a.model }), ref.initial);
      check(
        "initial, mirrored",
        calibrate([mirrored(frs.zro_0728)], site, { initial: a.model.copy({ mirror: true }) }),
        ref.initial_mirror,
      );
      for (const [label, gateOn] of [
        ["evaluate", true],
        ["evaluate_nogate", false],
      ] as const) {
        const p = evaluate(a.model, [frs.zro_0728], site, { photometricGate: gateOn });
        const r = ref[label];
        const same = p.length === r.x.length && p.hip.every((v, i) => v === r.hip[i]);
        rows.push(
          row(
            "extra",
            frame.id,
            Math.abs(p.length - r.x.length) <= Math.max(3, 0.01 * r.x.length),
            `${label}: ${p.length} vs ${r.x.length} pairs${same ? " (identical stars)" : ""}`,
          ),
        );
      }
    });
    return rows;
  },

  /**
   * build_result from Python's calibration (model, pairs, inliers, info) and frame: the same structure and entries
   * as result.json, numbers within one unit of their rounding (coordinates within the §4.3 tolerance, 0.15 px).
   */
  result(frame) {
    if (!existsSync(join(frame.dir, "result.json.gz"))) return [];
    const py = dump<any>(frame, "result");
    const cal = events(frame, "cascade", "calibrate")[0];
    const lf = events(frame, "detections", "load_frame")[0];
    const site = siteOf(frame);
    // the detections of the frame build_result received: the last redetection, or load_frame's
    const red = events(frame, "detections", "redetect");
    const lastDet = red.length
      ? events(frame, "detections", "detect_stars").filter((e) => e.parent === red[red.length - 1].seq)[0]
      : events(frame, "detections", "detect_stars")
          .filter((e) => e.parent === lf.seq)
          .pop();
    const det: Detections = {
      x: f64(lastDet?.out.x),
      y: f64(lastDet?.out.y),
      flux: f64(lastDet?.out.flux),
      peak: f64(lastDet?.out.peak),
      background: 0,
      noise: 0,
    };
    const info = { ...lf.out.info };
    if (red.length) info.fwhm = red[red.length - 1].args.fwhm;
    const [h, w] = lf.out.frame.shape;
    const fr: CalFrame = {
      name: py.frame.name,
      utc: parseIso(lf.out.frame.utc),
      exposure_s: py.frame.exposure_s,
      width: w,
      height: h,
      disc: lf.out.frame.disc,
      detections: det,
      gray: null,
      info,
      mask: null,
    };
    const res = new CalibrationResult(
      model(cal.out.model),
      pairsFrom(cal.out.pairs),
      boolMask(cal.out.inliers),
      cal.out.info,
    );
    const t0 = performance.now();
    const ts = buildResult(fr, res, site, py.timings);
    const ms = performance.now() - t0;
    // the detections layer is in np.argsort(-flux) order, whose order of equal fluxes (x86-simd-sort) is not
    // reproduced: compare it as a set, ordered by (-flux, x, y) on both sides
    const canon = (L: any) => {
      const idx = L.x.map((_: number, i: number) => i);
      idx.sort((i: number, j: number) => L.flux[j] - L.flux[i] || L.x[i] - L.x[j] || L.y[i] - L.y[j]);
      return {
        x: idx.map((i: number) => L.x[i]),
        y: idx.map((i: number) => L.y[i]),
        flux: idx.map((i: number) => L.flux[i]),
      };
    };
    const tsc = { ...ts, layers: { ...ts.layers, detections: canon(ts.layers.detections) } };
    const pyc = { ...py, layers: { ...py.layers, detections: canon(py.layers.detections) } };
    const d = compareJson(tsc, pyc, "");
    const ok = d.structure.length === 0 && d.coordMax <= 0.15 && d.beyondUnit === 0;
    return [
      row(
        "result",
        frame.id,
        ok,
        `${d.numbers} numbers: ${d.beyondUnit} beyond one rounding unit, max coordinate |d| ${fmt(d.coordMax)} px${d.structure.length ? `; structure: ${d.structure.slice(0, 3).join("; ")}` : ""}; ${ms.toFixed(0)} ms`,
      ),
    ];
  },
};
