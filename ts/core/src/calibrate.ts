/**
 * Zero-shot calibration (port of ascal/bootstrap.py): progressive refinement, the full pipeline with the cascade
 * of cascade.ts, and evaluation of a fixed model on other frames.
 */

import { CalibrationError, CalibrationResult, type Dict, type Logger, type Site } from "./calibration.ts";
import { calibrateFast, mirrored } from "./cascade.ts";
import { type Catalog, loadCatalog, skyStars } from "./catalog.ts";
import * as config from "./config.ts";
import type { Frame } from "./detect/frame.ts";
import { fit, robustFit } from "./fit.ts";
import { associate, frameZeroPoint, Pairs } from "./match.ts";
import type { CameraModel } from "./model.ts";
import { median, percentile, pyFixed, pyRepr, pyRound } from "./numeric/pymath.ts";

export { CalibrationError, CalibrationResult, type Dict, type Logger, type Site } from "./calibration.ts";

const say = (log: Logger | undefined, msg: string) => {
  if (log) log(msg);
};

// ---------------------------------------------------------------------- progressive refinement
export const MIN_PAIRS = 80;
export const MAX_MEDIAN_PX = 2.0;

/** max_mag, min_alt, radius_px, n_brightest_detections, f_scale */
export type Stage = [number, number, number, number | null, number];
export const STAGES: readonly Stage[] = [
  [4.5, 15.0, 25.0, 1500, 3.0],
  [5.5, 5.0, 12.0, null, 3.0],
  [5.5, 3.0, 7.0, null, 1.5],
];

export interface RefineOptions {
  decentering?: boolean;
  stages?: readonly Stage[];
  log?: Logger;
}

/** refine: progressive association and fitting from an approximate model; ends with per-band clipping. */
export function refine(
  model0: CameraModel,
  frames: readonly Frame[],
  site: Site,
  catalog: Catalog,
  opts: RefineOptions = {},
): CalibrationResult {
  const t0 = performance.now();
  let model = model0;
  const S = config.radiusScale(model.f);
  const base = opts.stages ?? STAGES;
  const stages: Stage[] = [];
  const repeats = Math.trunc(config.get("stage_repeats", 1) as number);
  for (let r = 0; r < repeats; r++) stages.push(...base);
  let pairs = Pairs.empty();
  stages.forEach(([maxMag, minAlt, radius0, nDet, fScale0], k) => {
    const radius = radius0 * S;
    const fScale = fScale0 * S;
    pairs = Pairs.concatenate(
      frames.map((fr, i) =>
        associate(model, skyStars(site.lat, site.lon, fr.utc, { minAlt, maxMag, catalog, model }), fr.detections, {
          radius,
          nBrightest: nDet,
          frameIndex: i,
        }),
      ),
    );
    if (pairs.length < 12) throw new CalibrationError(`Stage ${k}: only ${pairs.length} pairs; cannot fit`);
    if (opts.decentering && k >= 1 && model.p === null) model = model.copy({ p: [0, 0] });
    model = fit(model, pairs.alt, pairs.az, pairs.x, pairs.y, { loss: "soft_l1", fScale });
    const d = pairs.residuals(model);
    say(
      opts.log,
      `  stage ${k}: mag <= ${pyRepr(maxMag)}, radius ${pyFixed(radius, 0)} px -> ${pairs.length} pairs, median ${pyFixed(median(d), 2)} px, p90 ${pyFixed(percentile(d, 90), 2)} px`,
    );
  });
  const [m2, keep] = robustFit(model, pairs.alt, pairs.az, pairs.x, pairs.y, { floorPx: 3.0 * S });
  model = m2;
  const all = pairs.residuals(model);
  const d = all.filter((_, i) => keep[i]);
  const nKeep = keep.reduce((s, v) => s + v, 0);
  const info = {
    refine_s: Math.round((performance.now() - t0) / 100) / 10,
    n_candidates: pairs.length,
    n_inliers: nKeep,
  };
  const med = median(d);
  say(
    opts.log,
    `  final: ${nKeep} pairs, median ${pyFixed(med, 2)} px, rms ${pyFixed(Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length), 2)} px`,
  );
  const minPairs = config.get("min_pairs", MIN_PAIRS) as number;
  const maxMed = (config.CFG.max_median_px ?? MAX_MEDIAN_PX) as number;
  if (nKeep < minPairs || med > maxMed) {
    throw new CalibrationError(
      `Calibration not reliable: ${nKeep} pairs, median ${pyFixed(med, 2)} px (gate: >= ${minPairs} pairs and median <= ${pyRepr(maxMed)} px)`,
    );
  }
  return new CalibrationResult(model, pairs, keep, info);
}

// ---------------------------------------------------------------------- full pipeline

/** Express a result obtained on horizontally mirrored detections in the coordinates of the original image. */
export function unmirrorResult(result: CalibrationResult, width: number): CalibrationResult {
  result.model = result.model.copy({ mirror: !result.model.mirror });
  result.pairs.x = result.pairs.x.map((v) => width - 1 - v);
  return result;
}

export interface CalibrateOptions {
  decentering?: boolean;
  catalog?: Catalog;
  initial?: CameraModel | null;
  log?: Logger;
  /** seconds; overrides config max_time */
  maxTime?: number | null;
  /** the clock (ms, performance.now() scale) the budget starts from; default: when calibrate is called */
  tStart?: number;
}

/** calibrate: zero-shot calibration from detected frames (see bootstrap.py). */
export function calibrate(frames: Frame[], site: Site, opts: CalibrateOptions = {}): CalibrationResult {
  const tStart = opts.tStart ?? performance.now();
  const cat = opts.catalog ?? loadCatalog();
  const { width: w, height: h } = frames[0];
  for (const fr of frames)
    if (fr.width !== w || fr.height !== h) throw new CalibrationError("All frames must have the same size");
  const decentering = Boolean(opts.decentering);
  return config.options({ elev: site.elev }, () => {
    let res: CalibrationResult;
    let info: Dict;
    if (opts.initial) {
      const m0 = opts.initial.copy({ width: w, height: h });
      if (m0.mirror) {
        res = refine(m0.copy({ mirror: false }), frames.map(mirrored), site, cat, { decentering, log: opts.log });
        res = unmirrorResult(res, w);
      } else res = refine(m0, frames, site, cat, { decentering, log: opts.log });
      info = { cascade: null };
    } else {
      // max(range(n), key=len(detections)): the first frame with the most detections
      let lead = 0;
      for (let i = 1; i < frames.length; i++)
        if (frames[i].detections.x.length > frames[lead].detections.x.length) lead = i;
      const budget = Number(opts.maxTime ?? config.get("max_time", 40.0));
      const [r, log] = calibrateFast(frames[lead], site, {
        log: opts.log,
        catalog: cat,
        deadline: tStart + budget * 1000,
      });
      res = r;
      info = { cascade: log };
      const parity = log.parity as string;
      if (frames.length > 1 || decentering) {
        const group = frames.map((fr) => (parity === "direct" ? fr : mirrored(fr)));
        res = refine(res.model, group, site, cat, { decentering, log: opts.log });
      }
      if (parity === "mirror") res = unmirrorResult(res, w);
    }
    Object.assign(info, {
      n_frames: frames.length,
      frames: frames.map((fr) => fr.name),
      n_detections: frames.map((fr) => fr.detections.x.length),
      fwhm: frames.map((fr) => fr.info.fwhm ?? null),
      fwhm_measured: frames.map((fr) => fr.info.fwhm_measured ?? null),
      elapsed_s: Math.round((performance.now() - tStart) / 100) / 10,
    });
    Object.assign(res.info, info);
    const d = res.inlierResiduals();
    Object.assign(res.model.meta, {
      calibration: "ascal 1.0 cascade",
      frames: info.frames,
      site: { lat: site.lat, lon: site.lon, elev: site.elev },
      n_pairs: res.nInliers,
      median_px: pyRound(median(d), 3),
      detection_fwhm_px: info.fwhm,
      refraction: Boolean(config.get("refraction")),
    });
    return res;
  });
}

export interface EvaluateOptions {
  maxMag?: number;
  minAlt?: number;
  radius?: number;
  photometricGate?: boolean;
  catalog?: Catalog;
}

/** evaluate: associate stars of `frames` with a fixed model (no fitting), optionally with a photometric gate. */
export function evaluate(model: CameraModel, frames: readonly Frame[], site: Site, opts: EvaluateOptions = {}): Pairs {
  const cat = opts.catalog ?? loadCatalog();
  const maxMag = opts.maxMag ?? 5.5;
  const minAlt = opts.minAlt ?? 3.0;
  const radius = opts.radius ?? 10.0;
  const gate = opts.photometricGate ?? true;
  return config.options({ elev: site.elev }, () =>
    Pairs.concatenate(
      frames.map((fr, i) => {
        const stars = skyStars(site.lat, site.lon, fr.utc, { minAlt, maxMag, catalog: cat, model });
        const zp = gate ? frameZeroPoint(model, stars, fr.detections) : null;
        return associate(model, stars, fr.detections, { radius, zp, frameIndex: i });
      }),
    ),
  );
}
