/**
 * Survey for the statistical quality gate (Phase 11, IMPROVEMENTS.md): runs the whole cascade of a frame without
 * stopping at the first accepted calibration and records, for every refinement, the numbers a gate could use and
 * the distance of its model to the reference calibration (the one Python accepts, which TS reproduces).
 *
 *   node parity/experiments/gate_survey.ts --out survey.jsonl [--frame id,id]
 *
 * Every line of the output is one refinement:
 *   frame, level, disc, parity, pose_n, margin, prior, ok (refine and cascade gate as they are), n (inliers),
 *   med (median inlier residual, px), S (radius scale), f, k[m][r] (pairs with residual <= R[r] among the catalogue
 *   stars brighter than M[m]), lam[m][r] (pairs expected by chance: sum over those stars of 1 - exp(-rho pi R^2),
 *   rho the local density of detections), nstar[m], ref (median and max grid distance to the reference model, px).
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { CalibrationError, type CalibrationResult, calibrate, refine, type Site } from "@ascal/core/calibrate";
import { gate, mirrored, quickPoseFit, RADIAL_PRIORS, rasterPose } from "@ascal/core/cascade";
import { loadCatalog, skyStars } from "@ascal/core/catalog";
import * as config from "@ascal/core/config";
import { type Frame as CalFrame, detectFrame, redetect } from "@ascal/core/detect/frame";
import { discHypothesesLazy } from "@ascal/core/detect/hough";
import type { CameraModel } from "@ascal/core/model";
import { median, pyRound } from "@ascal/core/numeric/pymath";
import { parseIso } from "@ascal/core/time";
import { decodeImage, frameTime } from "@ascal/io";
import { dump, frames } from "../src/golden.ts";
import { inputFile } from "../src/stages.ts";
import { gridDiff } from "../src/stages_match.ts";

export const R = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6];
export const M = [3.0, 3.5, 4.0, 4.5, 5.0, 5.5];
const LOCAL_PX = 40; // radius of the local detection density

const { values } = parseArgs({ options: { out: { type: "string" }, frame: { type: "string" } } });
const out = values.out ?? "survey.jsonl";
const wanted = values.frame ? new Set(values.frame.split(",")) : null;
const cat = loadCatalog();

/** Pair counts and chance expectations on the R x M grid for one refinement. */
function chanceGrid(r: CalibrationResult, fr: CalFrame, site: Site) {
  const m = r.model;
  // local density of detections around every catalogue star (bucket grid of LOCAL_PX)
  const det = fr.detections;
  const cell = LOCAL_PX;
  const gw = Math.ceil(fr.width / cell) + 1;
  const gh = Math.ceil(fr.height / cell) + 1;
  const buckets: number[][] = Array.from({ length: gw * gh }, () => []);
  for (let i = 0; i < det.x.length; i++) {
    const bx = Math.floor(det.x[i] / cell);
    const by = Math.floor(det.y[i] / cell);
    if (bx >= 0 && bx < gw && by >= 0 && by < gh) buckets[by * gw + bx].push(i);
  }
  const density = (x: number, y: number) => {
    const bx = Math.floor(x / cell);
    const by = Math.floor(y / cell);
    let c = 0;
    for (let j = by - 1; j <= by + 1; j++)
      for (let i = bx - 1; i <= bx + 1; i++) {
        if (i < 0 || i >= gw || j < 0 || j >= gh) continue;
        for (const t of buckets[j * gw + i]) if (Math.hypot(det.x[t] - x, det.y[t] - y) <= LOCAL_PX) c++;
      }
    return c / (Math.PI * LOCAL_PX * LOCAL_PX);
  };
  const s = skyStars(site.lat, site.lon, fr.utc, { minAlt: 3.0, maxMag: 5.5, catalog: cat, model: m });
  const lam = M.map(() => R.map(() => 0));
  const nstar = M.map(() => 0);
  for (let i = 0; i < s.length; i++) {
    if (!s.inFrame![i]) continue;
    const rho = density(s.x![i], s.y![i]);
    M.forEach((mm, a) => {
      if (s.mag[i] > mm) return;
      nstar[a]++;
      R.forEach((rr, b) => {
        lam[a][b] += 1 - Math.exp(-rho * Math.PI * rr * rr);
      });
    });
  }
  const d = r.residualPx;
  const k = M.map((mm) => R.map((rr) => d.filter((v, i) => r.pairs.mag[i] <= mm && v <= rr).length));
  return { k, lam, nstar };
}

async function survey(frame: ReturnType<typeof frames>[number]) {
  const input = dump<any>(frame, "input");
  const c = input.case;
  const site: Site = { lat: c.lat, lon: c.lon, elev: c.elev ?? 0.0 };
  const { name, bytes } = inputFile(frame);
  const img = await decodeImage(name, bytes);
  const ft = frameTime(name, bytes, {
    time: c.utc ? parseIso(`${c.utc}+00:00`) : undefined,
    tz: c.tz ?? undefined,
    exposure_s: c.exposure ?? undefined,
    fits: img.fits,
  } as any);
  const load = (): CalFrame => ({
    ...detectFrame(img.gray, img.width, img.height, { fwhm: "auto" }),
    name,
    utc: ft.utc,
    exposure_s: ft.exposure_s,
  });
  return config.options({ elev: site.elev, max_time: input.options.max_time, parity: input.options.parity }, () => {
    // reference: the calibration as it is (equal to Python's on every frame of the test set)
    let ref: CameraModel | null = null;
    let refInfo: any = null;
    try {
      const res = calibrate([load()], site, { maxTime: 1e9 });
      ref = res.model;
      refInfo = res.info.cascade?.accepted ?? null;
    } catch (e) {
      if (!(e instanceof CalibrationError)) throw e;
    }
    const frame0 = load();
    const fOrig = Number(frame0.info.fwhm ?? 4.0);
    const lazy = discHypothesesLazy(frame0.width, frame0.height, frame0.disc, frame0.gray);
    let nRec = 0;
    for (let level = 0; level < 3; level++) {
      if (level > 0) redetect(frame0, pyRound([1.5, 2.0][level - 1] * fOrig, 2));
      const byParity: Record<string, CalFrame> = { direct: frame0, mirror: mirrored(frame0) };
      const parities =
        input.options.parity === "auto" || !input.options.parity ? ["direct", "mirror"] : [input.options.parity];
      const tried = new Set<string>();
      for (let kd = 0; lazy.get(kd); kd++) {
        const [discName, disc] = lazy.get(kd)!;
        const scored: [number, string, CameraModel][] = [];
        for (const p of parities)
          for (const [, m] of rasterPose(byParity[p], site, cat, disc, { top: 2 })) {
            const [n, mq] = quickPoseFit(m, byParity[p], site, cat);
            scored.push([n, p, mq]);
          }
        scored.sort((a, b) => b[0] - a[0]);
        const angDiff = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
        for (const [n, parity, m] of scored.slice(0, 2)) {
          if (n < 12) continue;
          const key = `${parity}|${Math.round(m.f / (0.03 * m.f))}|${Math.round(m.psi / 3.0)}`;
          if (tried.has(key)) continue;
          tried.add(key);
          const rivals = scored
            .filter(
              (t) =>
                t[2] !== m && (t[1] !== parity || angDiff(t[2].psi, m.psi) > 4 || Math.abs(t[2].f - m.f) > 0.05 * m.f),
            )
            .map((t) => t[0]);
          const margin = n / Math.max(rivals.length ? Math.max(...rivals) : 1, 1);
          const fr = byParity[parity];
          for (const kp of RADIAL_PRIORS) {
            let r: CalibrationResult;
            try {
              config.CFG.max_median_px = 1e9; // not an options() name: set directly, removed below
              try {
                r = config.options({ min_pairs: 0 }, () => refine(m.copy({ k: [...kp] }), [fr], site, cat));
              } finally {
                delete config.CFG.max_median_px;
              }
            } catch (e) {
              if (!(e instanceof CalibrationError)) throw e;
              continue;
            }
            const nIn = r.nInliers;
            const med = median(r.inlierResiduals());
            const refineOk = nIn >= 30 && med <= 2.0;
            const [gateOk, why] = gate(r, fr, site, cat, margin);
            // the reference is in direct coordinates: compare a mirrored model through its mirror image
            let diff: { max: number; median: number } | null = null;
            if (ref) {
              const mm = parity === "mirror" ? mirrorModel(r.model, frame0.width) : r.model;
              diff = gridDiff(ref, mm);
            }
            const g = chanceGrid(r, fr, site);
            const rec = {
              frame: frame.id,
              level,
              disc: discName,
              parity,
              pose_n: n,
              margin: pyRound(margin, 3),
              prior: kp,
              ok: refineOk && gateOk,
              why,
              n: nIn,
              npairs: r.pairs.length,
              med: pyRound(med, 4),
              S: config.radiusScale(r.model.f),
              f: pyRound(r.model.f, 2),
              ...g,
              ref: diff && { med: pyRound(diff.median, 3), max: pyRound(diff.max, 3) },
              ref_accepted: refInfo,
            };
            appendFileSync(out, `${JSON.stringify(rec)}\n`);
            nRec++;
          }
        }
      }
    }
    return nRec;
  });
}

/** A model fitted on mirrored detections, expressed in the direct image (x -> w - 1 - x). */
function mirrorModel(m: CameraModel, w: number): CameraModel {
  return {
    width: m.width,
    height: m.height,
    project(alt: ArrayLike<number>, az: ArrayLike<number>) {
      const [x, y] = m.project(alt, az);
      return [x.map((v) => w - 1 - v), y];
    },
  } as unknown as CameraModel;
}

if (!values.out) writeFileSync(out, "");
for (const fr of frames()) {
  if (wanted && !wanted.has(fr.id)) continue;
  const t0 = performance.now();
  const n = await survey(fr);
  console.log(`${fr.id}: ${n} refinements, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
}
