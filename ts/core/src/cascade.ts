/**
 * Incremental ("cascade") single-frame calibration with a raster pose search (port of ascal/fast.py).
 *
 * Differences that cannot change results: the mirrored frame does not carry a flipped copy of the image (Python
 * flips it but never reads it), and the pose search loops replace numpy's broadcasting with the same element
 * operations in the same order.
 */
import { refine } from "./calibrate.ts";
import { CalibrationError, type CalibrationResult, type Dict, type Logger, type Site } from "./calibration.ts";
import { type Catalog, loadCatalog, skyStars } from "./catalog.ts";
import * as config from "./config.ts";
import { distanceChamferF32 } from "./cv/distance.ts";
import { type Frame, redetect } from "./detect/frame.ts";
import { discHypothesesLazy } from "./detect/hough.ts";
import { detectionOrder } from "./detect/stars.ts";
import { fit } from "./fit.ts";
import { associate } from "./match.ts";
import { CameraModel } from "./model.ts";
import { argsortNumpyQuick } from "./numeric/npsort.ts";
import { arange, median, percentile, pyFixed, pymod, pyRepr, pyRound, rint } from "./numeric/pymath.ts";

const f32 = Math.fround;

export const RADIAL_PRIORS: readonly [number, number][] = [
  [-0.03, 0.0],
  [0.04, 0.0],
  [0.0, 0.0],
];

/** Distance (px) from every (downsampled) pixel to the nearest of the brightest detections. */
export class DistMap {
  readonly q: number;
  readonly H: number;
  readonly W: number;
  /** distanceTransform(DIST_L2, 3) * q, float32, H x W */
  readonly d: Float32Array;

  constructor(x: ArrayLike<number>, y: ArrayLike<number>, width: number, height: number, q: number) {
    this.q = q;
    this.H = Math.floor(height / q) + 1;
    this.W = Math.floor(width / q) + 1;
    const img = new Uint8Array(this.H * this.W).fill(255);
    for (let i = 0; i < x.length; i++) {
      const xi = Math.min(Math.max(Math.trunc(x[i] / q), 0), this.W - 1);
      const yi = Math.min(Math.max(Math.trunc(y[i] / q), 0), this.H - 1);
      img[yi * this.W + xi] = 0;
    }
    const dt = distanceChamferF32(img, this.W, this.H);
    this.d = dt.map((v) => v * q);
  }

  /** hits(X, Y, tol): d at the nearest map pixel <= tol (tol compared in float32, NEP 50). */
  hits(X: ArrayLike<number>, Y: ArrayLike<number>, tol: number): Uint8Array {
    const t = f32(tol);
    const out = new Uint8Array(X.length);
    for (let i = 0; i < X.length; i++) {
      const xi = rint(X[i] / this.q);
      const yi = rint(Y[i] / this.q);
      if (xi >= 0 && xi < this.W && yi >= 0 && yi < this.H) out[i] = this.d[yi * this.W + xi] <= t ? 1 : 0;
    }
    return out;
  }
}

/** The frame with horizontally mirrored detections and disc. */
export function mirrored(fr: Frame): Frame {
  const w = fr.width;
  return {
    ...fr,
    detections: { ...fr.detections, x: fr.detections.x.map((v) => w - 1 - v) },
    disc: [w - 1 - fr.disc[0], fr.disc[1], fr.disc[2]],
    gray: null,
    info: { ...fr.info, parity: "mirror" } as Frame["info"],
  };
}

/** One cell of a pose count cube: [count, psi (deg), dx, dy, focal scale]. */
export type PoseCell = [number, number, number, number, number];

export interface RasterPoseOptions {
  nDet?: number;
  top?: number;
  /** called with the count cube of each focal scale (P x S x S, int16), for the parity harness */
  onCube?: (cube: Int16Array, fs: number) => void;
}

/** raster_pose: exhaustive pose search (focal scale, rotation, zenith shift) on a distance map of the detections. */
export function rasterPose(
  fr: Frame,
  site: Site,
  cat: Catalog,
  disc: readonly [number, number, number],
  opts: RasterPoseOptions = {},
): [number, CameraModel][] {
  const nDet = opts.nDet ?? 250;
  const top = opts.top ?? 3;
  const { width: w, height: h } = fr;
  const [cx0, cy0, rh] = disc;
  const m0 = CameraModel.initial(w, h, cx0, cy0, rh);
  const f0 = m0.f;
  const tol = Math.max(2.0, 0.021 * f0);
  const q = Math.max(1, Math.trunc(Math.floor(tol / 3)));
  const order = detectionOrder(fr.detections).subarray(0, nDet);
  const dm = new DistMap(
    Float64Array.from(order, (i) => fr.detections.x[i]),
    Float64Array.from(order, (i) => fr.detections.y[i]),
    w,
    h,
    q,
  );
  let b = skyStars(site.lat, site.lon, fr.utc, { minAlt: 40.0, maxMag: 3.0, catalog: cat });
  if (b.alt.length < 6) b = skyStars(site.lat, site.lon, fr.utc, { minAlt: 30.0, maxMag: 3.5, catalog: cat });
  const psis = arange(0.0, 360.0, 1.5).map((v) => v * (Math.PI / 180));
  const P = psis.length;
  const c = psis.map(Math.cos);
  const s = psis.map(Math.sin);
  const shiftMax = 0.22 * f0;
  const shifts = arange(-shiftMax, shiftMax + 1e-9, tol);
  const S = shifts.length;
  const tolf = f32(tol);
  const hitMap = Uint8Array.from(dm.d, (v) => (v <= tolf ? 1 : 0));
  const cands: PoseCell[] = [];
  for (const fs of arange(0.7, 1.36, 0.03)) {
    const m = m0.copy({ cx: 0.0, cy: 0.0, f: f0 * fs, psi: 0.0, tauX: 0.0, tauY: 0.0 });
    const [u0, v0] = m.project(b.alt, b.az);
    const keep = Array.from(u0.keys()).filter((i) => Number.isFinite(u0[i]));
    const N = keep.length;
    // (U + cx0) and (V + cy0) per (psi, star), then + shift: X = U + cx0 + dx as numpy evaluates it
    const UX = new Float64Array(P * N);
    const VY = new Float64Array(P * N);
    for (let p = 0; p < P; p++) {
      for (let n = 0; n < N; n++) {
        const u = u0[keep[n]];
        const v = v0[keep[n]];
        UX[p * N + n] = u * c[p] - v * s[p] + cx0;
        VY[p * N + n] = u * s[p] + v * c[p] + cy0;
      }
    }
    // map column and row offset of each (shift, psi, star), a large negative value outside the map, so that a hit is
    // hitMap[XI + YO] with a non-negative index (the same test as d <= tol on the nearest map pixel)
    const OUT = -(1 << 30);
    const XI = new Int32Array(S * P * N);
    const YO = new Int32Array(S * P * N);
    for (let a = 0; a < S; a++) {
      const sh = shifts[a];
      for (let k = 0; k < P * N; k++) {
        const xi = rint((UX[k] + sh) / q);
        const yi = rint((VY[k] + sh) / q);
        XI[a * P * N + k] = xi >= 0 && xi < dm.W ? xi : OUT;
        YO[a * P * N + k] = yi >= 0 && yi < dm.H ? yi * dm.W : OUT;
      }
    }
    const best = new Int16Array(P * S * S);
    for (let a = 0; a < S; a++) {
      for (let bb = 0; bb < S; bb++) {
        for (let p = 0; p < P; p++) {
          let cnt = 0;
          const ox = a * P * N + p * N;
          const oy = bb * P * N + p * N;
          for (let n = 0; n < N; n++) {
            const idx = XI[ox + n] + YO[oy + n];
            if (idx >= 0) cnt += hitMap[idx];
          }
          best[(p * S + a) * S + bb] = cnt;
        }
      }
    }
    opts.onCube?.(best, fs);
    // np.argsort(best, axis=None)[::-1][:top]
    const srt = argsortNumpyQuick(best);
    for (let t = 0; t < top && t < srt.length; t++) {
      const flat = srt[srt.length - 1 - t];
      const p = Math.floor(flat / (S * S));
      const a = Math.floor(flat / S) % S;
      const bb = flat % S;
      cands.push([best[flat], psis[p] * (180 / Math.PI), shifts[a], shifts[bb], fs]);
    }
  }
  cands.sort((x, y) => y[0] - x[0]); // stable, as list.sort(key=-n)
  const out: [number, CameraModel][] = [];
  const seen: [number, number][] = [];
  for (const [n, psi, dx, dy, fs] of cands) {
    if (seen.some(([p, f]) => Math.abs(pymod(psi - p + 180, 360) - 180) < 4 && Math.abs(fs - f) < 0.07)) continue;
    seen.push([psi, fs]);
    out.push([n, m0.copy({ cx: cx0 + dx, cy: cy0 + dy, f: f0 * fs, psi, tauX: 0.0, tauY: 0.0 })]);
    if (out.length >= top) break;
  }
  return out;
}

/** quick_pose_fit: associate bright stars generously, fit the pose (radial fixed), score with a 0.7 deg criterion. */
export function quickPoseFit(m0: CameraModel, fr: Frame, site: Site, cat: Catalog): [number, CameraModel] {
  let m = m0;
  const S = m.f / config.REF_F;
  const pairs = associate(
    m,
    skyStars(site.lat, site.lon, fr.utc, { minAlt: 20.0, maxMag: 3.5, catalog: cat, model: m }),
    fr.detections,
    { radius: Math.max(4.0, 30.0 * S), nBrightest: 400 },
  );
  if (pairs.length >= 8)
    m = fit(m, pairs.alt, pairs.az, pairs.x, pairs.y, {
      loss: "soft_l1",
      fScale: Math.max(2.0, 8.0 * S),
      fixed: ["k"],
    });
  const n = associate(
    m,
    skyStars(site.lat, site.lon, fr.utc, { minAlt: 15.0, maxMag: 4.5, catalog: cat, model: m }),
    fr.detections,
    { radius: Math.max(2.0, 0.0122 * m.f), nBrightest: 1500 },
  ).length;
  return [n, m];
}

export function expectedStars(m: CameraModel, fr: Frame, site: Site, cat: Catalog, maxMag = 5.5): number {
  const s = skyStars(site.lat, site.lon, fr.utc, { minAlt: 10.0, maxMag, catalog: cat, model: m });
  return s.inFrame ? s.inFrame.reduce((a, v) => a + v, 0) : s.alt.length;
}

/**
 * gate: accept when the fit is tight and either covers a fair fraction of the stars bright enough to be seen in this
 * frame (limit = 90th percentile of the matched magnitudes), or the pose clearly beat every competitor.
 */
export function gate(r: CalibrationResult, fr: Frame, site: Site, cat: Catalog, margin: number): [boolean, string] {
  const d = r.inlierResiduals();
  const n = r.nInliers;
  const med = median(d);
  const mags = r.pairs.mag.filter((_, i) => r.inliers[i]);
  const mLim = n ? percentile(mags, 90) : 0.0;
  const nExp = expectedStars(r.model, fr, site, cat, mLim);
  const need = Math.max(30, Math.trunc(0.15 * nExp));
  const maxMed = margin >= 3.0 && n >= 100 ? 2.0 : 1.2;
  const ok = med <= maxMed && n >= 30 && (n >= need || margin >= 2.0);
  return [
    ok,
    `${n} pairs (need ${need} of ${nExp} expected to m<=${pyFixed(mLim, 1)}; pose margin x${pyFixed(margin, 1)}), median ${pyFixed(med, 2)} px`,
  ];
}

/** True for a refinement rejected only for lack of pairs while its fit was tight (median <= 1 px). */
export function tightButShort(msg: string): boolean {
  const m = /(\d+) pairs, median ([\d.]+) px/.exec(msg);
  return Boolean(m) && Number.parseFloat((m as RegExpExecArray)[2]) <= 1.0;
}

export class TimeLimit extends CalibrationError {
  constructor(message: string) {
    super(message);
    this.name = "TimeLimit";
  }
}

const listRepr = (kp: readonly number[]) => `[${kp.map(pyRepr).join(", ")}]`;

export interface FastOptions {
  log?: Logger;
  catalog?: Catalog;
  /** absolute deadline on the performance.now() clock (ms) */
  deadline?: number | null;
}

/**
 * calibrate_fast: cascade calibration of one frame. Returns the result in the coordinates of the chosen parity and
 * the log of the cascade. TimeLimit is raised when the deadline is reached.
 */
export function calibrateFast(frame: Frame, site: Site, opts: FastOptions = {}): [CalibrationResult, Dict] {
  const tStart = performance.now();
  const cat = opts.catalog ?? loadCatalog();
  const say = (msg: string) => opts.log?.(msg);
  const deadline = opts.deadline ?? null;
  const log: Dict = { steps: [] };
  let frames: Record<string, Frame> = { direct: frame };
  const tried = new Set<string>();
  const state = { few_pairs: false, margins: [] as number[], level: 0 };
  const par = config.get("parity", "auto");
  const parities = par === "auto" ? ["direct", "mirror"] : [par as string];
  const elapsed = () => pyRound((performance.now() - tStart) / 1000, 1);

  const checkTime = (where: string) => {
    if (deadline !== null && performance.now() > deadline) {
      log.elapsed_s = elapsed();
      throw new TimeLimit(`time limit reached (${where}); raise --max-time to search further`);
    }
  };
  const frameFor = (parity: string): Frame => {
    if (!(parity in frames)) frames[parity] = mirrored(frame);
    return frames[parity];
  };
  const angDiff = (a: number, b: number) => Math.abs(pymod(a - b + 180, 360) - 180);

  type Scored = [number, string, CameraModel, number];
  const attempt = (
    discName: string,
    disc: readonly [number, number, number],
  ): [CalibrationResult, string, CameraModel] | null => {
    const t0 = performance.now();
    const scored: Scored[] = [];
    for (const parity of parities) {
      const fr = frameFor(parity);
      for (const [nCoarse, m] of rasterPose(fr, site, cat, disc, { top: 2 })) {
        const [n, mq] = quickPoseFit(m, fr, site, cat);
        scored.push([n, parity, mq, nCoarse]);
      }
    }
    scored.sort((a, b) => b[0] - a[0]);
    if (!scored.length) return null;
    const top0 = scored[0];
    const rival = scored
      .slice(1)
      .filter(
        (t) =>
          t[1] !== top0[1] || angDiff(t[2].psi, top0[2].psi) > 4 || Math.abs(t[2].f - top0[2].f) > 0.05 * top0[2].f,
      )
      .map((t) => t[0]);
    state.margins.push(top0[0] / Math.max(rival.length ? Math.max(...rival) : 1, 1));
    const step: Dict = {
      disc: discName,
      detection: state.level,
      pose_s: pyRound((performance.now() - t0) / 1000, 2),
      poses: scored.slice(0, 4).map(([n, p, m]) => [p, n, rint(m.f), pyRound(m.psi, 1)]),
    };
    log.steps.push(step);
    say(
      `  [${discName}] poses: ` +
        scored
          .slice(0, 4)
          .map(([n, p, m]) => `${p} n=${n} f=${pyFixed(m.f, 0)} psi=${pyFixed(m.psi, 0)}`)
          .join(", "),
    );
    for (const [n, parity, m] of scored.slice(0, 2)) {
      checkTime("refinement");
      if (n < 12) continue;
      const key = `${parity}|${rint(m.f / (0.03 * m.f))}|${rint(m.psi / 3.0)}`;
      if (tried.has(key)) continue;
      tried.add(key);
      const fr = frameFor(parity);
      const rivals = scored
        .filter(
          (t) => t[2] !== m && (t[1] !== parity || angDiff(t[2].psi, m.psi) > 4 || Math.abs(t[2].f - m.f) > 0.05 * m.f),
        )
        .map((t) => t[0]);
      const margin = n / Math.max(rivals.length ? Math.max(...rivals) : 1, 1);
      // radial prior: equisolid-like first; a clear pose that fails is retried with the other priors
      const priors = margin >= 1.5 ? RADIAL_PRIORS : RADIAL_PRIORS.slice(0, 1);
      let r: CalibrationResult | null = null;
      let ok = false;
      let why = "";
      let kpUsed = priors[0];
      for (const kp of priors) {
        kpUsed = kp;
        let rk: CalibrationResult;
        try {
          rk = refine(m.copy({ k: [...kp] }), [fr], site, cat);
        } catch (e) {
          if (!(e instanceof CalibrationError)) throw e;
          (step.rejected ??= []).push(`${parity} n=${n} prior ${listRepr(kp)}: ${e.message.slice(0, 80)}`);
          if (margin >= 2.0 && tightButShort(e.message)) state.few_pairs = true;
          continue;
        }
        const [okK, whyK] = gate(rk, fr, site, cat, margin);
        (step.refined ??= []).push(`${parity} n=${n} prior ${listRepr(kp)}: ${whyK} -> ${okK ? "ACCEPT" : "reject"}`);
        say(`    refine ${parity} prior ${listRepr(kp)}: ${whyK} -> ${okK ? "ACCEPT" : "reject"}`);
        r = rk;
        ok = okK;
        why = whyK;
        if (ok) break;
        checkTime("radial priors");
      }
      if (r === null) continue;
      if (ok) {
        step.accepted = true;
        log.accepted = {
          disc: discName,
          detection: state.level,
          parity,
          margin: pyRound(margin, 2),
          pose_score: n,
          gate: why,
          first_prior: [...kpUsed],
        };
        return [r, parity, m];
      }
      if (margin >= 2.0 && r.nInliers < 30 && median(r.inlierResiduals()) <= 1.0) state.few_pairs = true;
    }
    return null;
  };

  let found: [CalibrationResult, string, CameraModel] | null = null;
  const fOrig = Number(frame.info.fwhm ?? 4.0);
  const fixedDisc = config.get("disc");
  // the Hough candidates are computed only if the cascade reaches them (same list, PLAN §4.4: faster, same results);
  // the image does not change between detection levels, so they are computed at most once
  const lazy = fixedDisc ? null : discHypothesesLazy(frame.width, frame.height, frame.disc, frame.gray);
  const hyp = (k: number): [string, [number, number, number]] | null =>
    fixedDisc
      ? k === 0
        ? ["given", [Number(fixedDisc[0]), Number(fixedDisc[1]), Number(fixedDisc[2])]]
        : null
      : lazy!.get(k);
  for (let kTry = 0; kTry < 3; kTry++) {
    state.level = kTry;
    state.margins = [];
    for (let kDisc = 0; hyp(kDisc); kDisc++) {
      const [name, disc] = hyp(kDisc) as [string, [number, number, number]];
      checkTime(`disc hypothesis ${name}`);
      found = attempt(name, disc);
      if (found || state.few_pairs) break;
      // no clear pose on the two most informative discs: the detections are the problem, not the disc
      if (kDisc === 1 && Math.max(...state.margins) < 1.5 && frame.gray !== null && kTry < 2) {
        say("  no clear pose on the first two discs: skip to a new detection");
        log.early_skips = (log.early_skips ?? 0) + 1;
        break;
      }
    }
    if (found || frame.gray === null || kTry === 2) break;
    checkTime("before a new detection");
    // wider detection kernel (1.5x, then 2x the automatic one)
    const fNew = pyRound([1.5, 2.0][kTry] * fOrig, 2);
    say(`  no hypothesis passed; detecting again with kernel ${pyRepr(fNew)} px`);
    redetect(frame, fNew);
    frames = { direct: frame };
    tried.clear();
    state.few_pairs = false;
    (log.redetect ??= []).push(fNew);
  }
  if (!found) {
    log.elapsed_s = elapsed();
    throw new CalibrationError(
      "no hypothesis passed the quality gate: too few stars (clouds, Moon, dew), not a fisheye all-sky image, or wrong site/time",
    );
  }
  const [r0, parity, pose] = found;
  // the accepted pose: try the other radial priors (cheap) and keep the best
  const t0 = performance.now();
  const score = (r: CalibrationResult) => r.nInliers / Math.sqrt(Math.max(median(r.inlierResiduals()), 0.1));
  let best: [number, CalibrationResult, readonly [number, number]] = [score(r0), r0, RADIAL_PRIORS[0]];
  for (const kp of RADIAL_PRIORS.slice(1)) {
    if (deadline !== null && performance.now() > deadline) break;
    let r2: CalibrationResult;
    try {
      r2 = refine(pose.copy({ k: [...kp] }), [frameFor(parity)], site, cat);
    } catch (e) {
      if (e instanceof CalibrationError) continue;
      throw e;
    }
    const sc = score(r2);
    if (sc > best[0]) best = [sc, r2, kp];
  }
  const [, r, kp] = best;
  Object.assign(log, {
    parity,
    radial_prior: [...kp],
    priors_s: pyRound((performance.now() - t0) / 1000, 2),
    presmooth_sigma: frame.info.presmooth_sigma ?? null,
    elapsed_s: elapsed(),
  });
  return [r, log];
}
