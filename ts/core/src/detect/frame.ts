/**
 * The image part of ascal.detect.load_frame: sky disc, optional pre-smoothing, FWHM measurement, detection mask
 * and star detection on a decoded luminance plane. Reading the file and its time stay in @ascal/io.
 */
import * as config from "../config.ts";
import { gaussianBlurF32 } from "../cv/gauss.ts";
import { clip, pyRound, rint } from "../numeric/pymath.ts";
import type { Instant } from "../time.ts";
import { type Disc, discMask, skyDisc } from "./disc.ts";
import {
  type Detections,
  type DetectOptions,
  detectionFwhm,
  detectStars,
  detectTiledAsync,
  estimateFwhm,
  type TileJob,
} from "./stars.ts";

/** Above this many pixels, "auto" detection runs in 3 x 3 tiles. */
export const AUTO_TILES_PIXELS = 16e6;

export interface FrameInfo {
  fwhm_mode: "auto" | "fixed";
  presmooth_sigma?: number;
  fwhm_raw?: number | null;
  fwhm_measured?: number;
  fwhm_measured_n?: number;
  fwhm: number;
  detect_kwargs: DetectKwargs;
  n_detections: number;
}

/** The keyword arguments detect_stars receives (as Python records them). */
export type DetectKwargs = Omit<DetectOptions, "mask"> & { fwhm: number; tiles: number };

export interface DetectedFrame {
  width: number;
  height: number;
  disc: Disc;
  detections: Detections;
  /** the plane the detection ran on (pre-smoothed when presmooth applied); null without keep_image */
  gray: Float32Array | null;
  info: FrameInfo;
  /** custom detection mask, when one was given */
  mask: Uint8Array | null;
}

export interface FrameOptions {
  fwhm?: number | "auto";
  tiles?: number | "auto" | null;
  mask?: Uint8Array | null;
  /** other detect_stars arguments (threshold_sigma, roundness...) */
  detect?: Omit<DetectOptions, "mask" | "fwhm" | "tiles">;
}

interface Prepared {
  gray: Float32Array;
  disc: Disc;
  info: Partial<FrameInfo>;
  kw: DetectKwargs;
  mask: Uint8Array;
}

/** load_frame up to the star detection: sky disc, pre-smoothing, FWHM, mask and detection arguments. */
function prepareFrame(gray0: Float32Array, w: number, h: number, opts: FrameOptions): Prepared {
  let gray = gray0;
  const fwhmOpt = opts.fwhm ?? "auto";
  const disc = skyDisc(gray, w, h, config.get("disc"));
  const info: Partial<FrameInfo> = { fwhm_mode: fwhmOpt === "auto" ? "auto" : "fixed" };
  let measuredOn: { gray: Float32Array; m: [number, number] } | null = null;
  const ps = config.get("presmooth");
  if (ps) {
    // undersampled stars (FWHM < ~2.2 px) fail DAOStarFinder's shape cuts: smooth them to a resolvable width
    const m0 = estimateFwhm(gray, w, h, disc);
    measuredOn = { gray, m: m0 };
    const measured0 = m0[0];
    let sig: number;
    if (ps === "auto")
      sig =
        Number.isFinite(measured0) && measured0 < 2.2
          ? Math.sqrt(Math.max(0.0, (2.5 / 2.3548) ** 2 - (measured0 / 2.3548) ** 2))
          : 0.0;
    else sig = Number(ps);
    if (sig > 0.3) gray = gaussianBlurF32(gray, w, h, sig);
    info.presmooth_sigma = pyRound(sig, 2);
    info.fwhm_raw = Number.isFinite(measured0) ? pyRound(measured0, 2) : null;
  }
  let fwhm: number;
  if (fwhmOpt === "auto") {
    // the same plane gives the same measurement: reuse it
    const [measured, n] = measuredOn && measuredOn.gray === gray ? measuredOn.m : estimateFwhm(gray, w, h, disc);
    fwhm = detectionFwhm(measured);
    info.fwhm_measured = pyRound(measured, 2);
    info.fwhm_measured_n = n;
  } else fwhm = Number(fwhmOpt);
  const mask = opts.mask ?? discMask(w, h, disc[0], disc[1], disc[2], 0.02 * disc[2]);
  let tiles = opts.tiles ?? config.get("tiles", "auto");
  if (tiles === "auto") tiles = w * h > AUTO_TILES_PIXELS ? 3 : 1;
  const kw: DetectKwargs = { ...opts.detect, tiles: Math.trunc(tiles), fwhm };
  if (config.get("box_scale") && kw.boxSize === undefined)
    kw.boxSize = clip(rint((128 * ((2 * disc[2]) / Math.PI)) / config.REF_F), 24, 256);
  return { gray, disc, info, kw, mask };
}

function finishFrame(p: Prepared, w: number, h: number, detections: Detections, opts: FrameOptions): DetectedFrame {
  Object.assign(p.info, { fwhm: p.kw.fwhm, detect_kwargs: p.kw, n_detections: detections.x.length });
  return {
    width: w,
    height: h,
    disc: p.disc,
    detections,
    gray: p.gray,
    info: p.info as FrameInfo,
    mask: opts.mask ?? null,
  };
}

/** load_frame after read_image and frame_time. */
export function detectFrame(gray0: Float32Array, w: number, h: number, opts: FrameOptions = {}): DetectedFrame {
  const p = prepareFrame(gray0, w, h, opts);
  return finishFrame(p, w, h, detectStars(p.gray, w, h, { ...p.kw, mask: p.mask }), opts);
}

/**
 * detectFrame with the tiles of a large frame detected by `runTile` (parallel workers in the browser), at most
 * `concurrency` at a time: the same result as detectFrame.
 */
export async function detectFrameAsync(
  gray0: Float32Array,
  w: number,
  h: number,
  opts: FrameOptions,
  runTile: (job: TileJob, opts: DetectOptions) => Promise<Detections>,
  concurrency: number,
): Promise<DetectedFrame> {
  const p = prepareFrame(gray0, w, h, opts);
  const o = { ...p.kw, mask: p.mask };
  const det =
    p.kw.tiles > 1 ? await detectTiledAsync(p.gray, w, h, o, runTile, concurrency) : detectStars(p.gray, w, h, o);
  return finishFrame(p, w, h, det, opts);
}

/** Frame.redetect(fwhm): the detection again with another kernel FWHM, in place, on the plane load_frame used. */
export function redetect(f: DetectedFrame, fwhm: number): void {
  if (!f.gray) throw new Error("redetect needs the image (load the frame with keep_image=True)");
  const kw: DetectKwargs = { ...f.info.detect_kwargs, fwhm };
  const [cx, cy, r] = f.disc;
  const mask = f.mask ?? discMask(f.width, f.height, cx, cy, r, 0.02 * r);
  f.detections = detectStars(f.gray, f.width, f.height, { ...kw, mask });
  Object.assign(f.info, { fwhm, n_detections: f.detections.x.length, detect_kwargs: kw });
}

/** A frame ready for calibration (detect.Frame): detections, sky disc and mid-exposure instant (UTC). */
export interface Frame extends DetectedFrame {
  /** file name (Frame.path.name) */
  name: string;
  utc: Instant;
  exposure_s: number;
}
