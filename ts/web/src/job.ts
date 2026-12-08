/**
 * One calibration job of the web app (port of ascal/web/worker.py main and _display_image): read the file, detect,
 * calibrate, and produce result.json, the display image, calibration.json, pairs.csv and the summary panel. Runs in
 * the browser's worker (worker.ts) and in Node (scripts/precompute.ts) with the same code.
 */

import { VERSION } from "@ascal/core";
import { CalibrationError, CalibrationResult, calibrate } from "@ascal/core/calibrate";
import * as config from "@ascal/core/config";
import { detectFrame, detectFrameAsync, type Frame } from "@ascal/core/detect/frame";
import type { Detections, DetectOptions, TileJob } from "@ascal/core/detect/stars";
import { calibrationPanelSvg, displayImage } from "@ascal/core/panel";
import { buildResult, calibrationJson, pairsCsv } from "@ascal/core/result";
import { isoformat, parseIso } from "@ascal/core/time";
import { decodeImage, decodePixels, encodeJpeg, frameTime } from "@ascal/io";

export interface JobParams {
  lat: number;
  lon: number;
  elev: number;
  /** exposure start, UTC, "YYYY-MM-DDThh:mm:ss[.f]"; empty: from the file */
  utc?: string | null;
  exposure?: number | null;
  max_time: number;
  parity: "auto" | "direct" | "mirror";
  fwhm: "auto" | number;
}

export interface JobOutput {
  result: Record<string, unknown>;
  /** display.jpg */
  display: Uint8Array;
  calibration: string;
  pairs: string;
  /** panel.svg (the frame embedded as a JPEG data URL) */
  panel: string;
}

export class JobError extends Error {
  kind: "calibration" | "input" | "internal";
  constructor(kind: "calibration" | "input" | "internal", message: string) {
    super(message);
    this.kind = kind;
  }
}

const RASTER = [".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"];
const round2 = (v: number) => Math.round(v * 100) / 100;

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Percentiles of a sample (sorted copy, linear interpolation): only for display stretches. */
function percentiles(values: ArrayLike<number>, qs: number[]): number[] {
  const s = Float64Array.from(values).sort();
  return qs.map((q) => {
    const v = (s.length - 1) * (q / 100);
    const i = Math.floor(v);
    return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (v - i) : s[i];
  });
}

/** Box (area) reduction of an 8-bit image by a factor k < 1. */
function shrink(px: Uint8Array, w: number, h: number, ch: number, k: number) {
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const out = new Uint8Array(W * H * ch);
  const sum = new Float64Array(W * ch);
  const cnt = new Float64Array(W);
  for (let Y = 0; Y < H; Y++) {
    sum.fill(0);
    cnt.fill(0);
    const y0 = Math.floor((Y * h) / H);
    const y1 = Math.max(y0 + 1, Math.floor(((Y + 1) * h) / H));
    for (let y = y0; y < y1; y++) {
      for (let X = 0; X < W; X++) {
        const x0 = Math.floor((X * w) / W);
        const x1 = Math.max(x0 + 1, Math.floor(((X + 1) * w) / W));
        for (let x = x0; x < x1; x++) {
          for (let c = 0; c < ch; c++) sum[X * ch + c] += px[(y * w + x) * ch + c];
          cnt[X]++;
        }
      }
    }
    for (let X = 0; X < W; X++)
      for (let c = 0; c < ch; c++) out[(Y * W + X) * ch + c] = Math.round(sum[X * ch + c] / cnt[X]);
  }
  return { data: out, width: W, height: H };
}

/**
 * _display_image: colour JPEG/PNG/TIFF kept in colour (16-bit stretched), dark 8-bit frames gently stretched,
 * everything else (FITS, raw) a stretched grey plane; at most displayPx on the long side. Returns JPEG bytes and the
 * scale.
 */
export async function displayJpeg(
  name: string,
  bytes: Uint8Array,
  gray: Float32Array,
  w: number,
  h: number,
  displayPx: number,
): Promise<{ jpeg: Uint8Array; scale: number }> {
  let img: Uint8Array | null = null;
  let ch: 1 | 3 = 1;
  const lower = name.toLowerCase();
  if (RASTER.some((s) => lower.endsWith(s))) {
    const px = await decodePixels(bytes).catch(() => null);
    if (px && px.width === w && px.height === h) {
      const n = w * h;
      const c = px.channels;
      ch = c >= 3 ? 3 : 1;
      const take = (i: number, k: number) => px.data[i * c + (ch === 1 ? 0 : k)];
      if (px.data instanceof Uint8Array) {
        img = new Uint8Array(n * ch);
        for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) img[i * ch + k] = take(i, k);
      } else {
        // 16-bit or float: stretch between the 1st and 99.8th percentiles with a 0.7 gamma
        const sample: number[] = [];
        for (let y = 0; y < h; y += 4)
          for (let x = 0; x < w; x += 4) for (let k = 0; k < ch; k++) sample.push(take(y * w + x, k));
        const [lo, hi] = percentiles(sample, [1.0, 99.8]);
        const den = Math.max(hi - lo, 1e-6);
        img = new Uint8Array(n * ch);
        for (let i = 0; i < n; i++)
          for (let k = 0; k < ch; k++)
            img[i * ch + k] = Math.trunc(Math.min(1, Math.max(0, (take(i, k) - lo) / den)) ** 0.7 * 255);
      }
      // gentle common stretch of dark 8-bit frames (most all-sky JPEGs are dark); colours are kept
      const lum = new Float64Array(Math.ceil(h / 4) * Math.ceil(w / 4));
      for (let y = 0, q = 0; y < h; y += 4) {
        for (let x = 0; x < w; x += 4) {
          const i = y * w + x;
          let s = 0;
          for (let k = 0; k < ch; k++) s += img[i * ch + k];
          lum[q++] = s / ch;
        }
      }
      const [lo, hi] = percentiles(lum, [0.5, 99.8]);
      if (hi < 235 && hi - lo > 5) {
        // 8-bit input: a lookup table instead of a power per sample
        const lut = new Uint8Array(256);
        for (let v = 0; v < 256; v++) lut[v] = Math.trunc(Math.min(1, Math.max(0, (v - lo) / (hi - lo))) ** 0.8 * 255);
        for (let i = 0; i < img.length; i++) img[i] = lut[img[i]];
      }
    }
  }
  if (!img) {
    ch = 1;
    const sample: number[] = [];
    for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) sample.push(gray[y * w + x]);
    const [lo, hi] = percentiles(sample, [1.0, 99.7]);
    const den = Math.max(hi - lo, 1e-6);
    img = new Uint8Array(w * h);
    for (let i = 0; i < img.length; i++)
      img[i] = Math.trunc(Math.min(1, Math.max(0, (gray[i] - lo) / den)) ** 0.6 * 255);
  }
  const k = Math.min(1.0, displayPx / Math.max(w, h));
  let out = { data: img, width: w, height: h };
  if (k < 1.0) out = shrink(img, w, h, ch, k);
  return { jpeg: await encodeJpeg(out.data, out.width, out.height, ch, 90), scale: k };
}

/** The part of a Web Worker used here (the type differs between the DOM and Node typings). */
declare const Worker: new (url: URL, opts: { type: "module" }) => WorkerLike;
interface WorkerLike {
  onmessage: ((ev: { data: Detections & { error?: string } }) => void) | null;
  onerror: ((ev: { message: string }) => void) | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
}

/**
 * Workers for the tiles of large frames (at most 3 at a time: each holds a tile and its detection planes, about
 * 0.3 GB for the 77 Mpx frames), or null where workers are not available (Node, old browsers).
 */
function tilePool(): {
  run: (job: TileJob, opts: DetectOptions) => Promise<Detections>;
  size: number;
  close(): void;
} | null {
  const nav = (globalThis as { navigator?: { hardwareConcurrency?: number } }).navigator;
  if (typeof Worker === "undefined" || !nav) return null;
  const size = Math.max(1, Math.min(3, (nav.hardwareConcurrency || 2) - 1));
  const idle: WorkerLike[] = [];
  const all: WorkerLike[] = [];
  const get = () => {
    const w = idle.pop();
    if (w) return w;
    // the literal `new Worker(new URL(...))` form is what Vite recognises and bundles as a worker
    const n = new Worker(new URL("./tile-worker.ts", import.meta.url), { type: "module" });
    all.push(n);
    return n;
  };
  const run = (job: TileJob, opts: DetectOptions) =>
    new Promise<Detections>((resolve, reject) => {
      const w = get();
      w.onmessage = (ev) => {
        idle.push(w);
        if (ev.data?.error) reject(new Error(ev.data.error));
        else resolve(ev.data as Detections);
      };
      w.onerror = (ev) => reject(new Error(ev.message || "tile worker failed (out of memory?)"));
      const transfer = [job.sub.buffer, ...(opts.mask ? [opts.mask.buffer] : [])] as ArrayBuffer[];
      w.postMessage({ sub: job.sub, width: job.width, height: job.height, opts, cfg: { ...config.CFG } }, transfer);
    });
  return {
    run,
    size,
    close: () => {
      for (const w of all) w.terminate();
    },
  };
}

export interface JobOptions {
  /** long side of the display image (ASCAL_WEB_DISPLAY_PX, 4096) */
  displayPx?: number;
}

interface Prepared {
  frame: Frame;
  name: string;
  bytes: Uint8Array;
  tDet: number;
}

/** Read the file, take its time stamp and detect the stars. */
async function prepare(name: string, bytes: Uint8Array, params: JobParams): Promise<Prepared> {
  const t0 = performance.now();
  let img: Awaited<ReturnType<typeof decodeImage>>;
  try {
    img = await decodeImage(name, bytes);
  } catch (e) {
    throw new JobError("input", (e as Error).message);
  }
  const time = params.utc ? parseIso(`${params.utc}+00:00`) : undefined;
  let ft: ReturnType<typeof frameTime>;
  try {
    ft = frameTime(name, bytes, { time, exposure_s: params.exposure ?? undefined, fits: img.fits });
  } catch (e) {
    throw new JobError("input", (e as Error).message);
  }
  // detection (max_time and parity do not affect it); the tiles of large frames go to parallel workers when the
  // platform has them, as Python's process pool does
  const pool = tilePool();
  let det: Awaited<ReturnType<typeof detectFrameAsync>>;
  try {
    det = pool
      ? await detectFrameAsync(img.gray, img.width, img.height, { fwhm: params.fwhm }, pool.run, pool.size)
      : detectFrame(img.gray, img.width, img.height, { fwhm: params.fwhm });
  } finally {
    pool?.close();
  }
  const frame: Frame = { ...det, name, utc: ft.utc, exposure_s: ft.exposure_s };
  return { frame, name, bytes, tDet: (performance.now() - t0) / 1000 };
}

/** result.json, display image, calibration.json, pairs.csv and panel of one frame and its calibration. */
async function output(
  p: Prepared,
  result: CalibrationResult,
  site: { lat: number; lon: number; elev: number },
  timings: { detection_s: number; calibration_s: number; total_s: number },
  opts: JobOptions,
): Promise<JobOutput> {
  const { frame, name, bytes } = p;
  const disp = await displayJpeg(
    name,
    bytes,
    frame.gray as Float32Array,
    frame.width,
    frame.height,
    opts.displayPx ?? 4096,
  );
  const out = buildResult(frame, result, site, timings);
  out.display_scale = disp.scale;
  out.original_name = name;
  const di = displayImage(frame.gray as Float32Array, frame.width, frame.height);
  const thumbJpeg = await encodeJpeg(di.data, di.width, di.height, 1, 85);
  const panel = calibrationPanelSvg(frame, result, site, {
    imageHref: `data:image/jpeg;base64,${base64(thumbJpeg)}`,
    title: `${name}   ${isoformat(frame.utc).slice(0, 19).replace("T", " ")} UTC`,
  });
  return { result: out, display: disp.jpeg, calibration: calibrationJson(result.model), pairs: pairsCsv(out), panel };
}

const asJobError = (e: unknown): JobError => {
  if (e instanceof JobError) return e;
  if (e instanceof CalibrationError) return new JobError("calibration", e.message);
  return new JobError("internal", (e as Error)?.stack ?? String(e));
};

/** worker.main: the whole job. Progress lines go to `log`; errors are JobError with Python's kinds. */
export async function runJob(
  name: string,
  bytes: Uint8Array,
  params: JobParams,
  log: (line: string) => void,
  opts: JobOptions = {},
): Promise<JobOutput> {
  const t0 = performance.now();
  try {
    log(`ascal ${VERSION}: reading ${name} and detecting stars`);
    const p = await prepare(name, bytes, params);
    const site = { lat: params.lat, lon: params.lon, elev: params.elev ?? 0.0 };
    const opt = { max_time: params.max_time || 40.0, parity: params.parity || "auto" } as const;
    log(`searching the camera pose (${p.frame.detections.x.length} detections, ${p.tDet.toFixed(1)} s)`);
    // budget for the search, detection excluded
    const result = config.options(opt, () => calibrate([p.frame], site, { log, maxTime: opt.max_time }));
    const tCal = (performance.now() - t0) / 1000 - p.tDet;
    log("preparing the layers and figures");
    const timings = { detection_s: round2(p.tDet), calibration_s: round2(tCal), total_s: round2(p.tDet + tCal) };
    const out = await output(p, result, site, timings, opts);
    log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return out;
  } catch (e) {
    throw asJobError(e);
  }
}

/**
 * Several frames of one camera and site calibrated together (ascal.calibrate with a list of frames: the cascade on
 * the frame with most detections, then one refinement over all of them). Each frame gets its own outputs with the
 * common model and its own pairs. The site and the options are those of the first item.
 */
export async function runJointJob(
  items: { name: string; bytes: Uint8Array; params: JobParams }[],
  log: (line: string) => void,
  opts: JobOptions = {},
): Promise<JobOutput[]> {
  const t0 = performance.now();
  try {
    const params = items[0].params;
    const prepared: Prepared[] = [];
    for (const it of items) {
      log(`reading ${it.name} and detecting stars`);
      const p = await prepare(it.name, it.bytes, it.params);
      log(`  ${p.frame.detections.x.length} detections (${p.tDet.toFixed(1)} s)`);
      prepared.push(p);
    }
    const w = prepared[0].frame.width;
    const h = prepared[0].frame.height;
    if (prepared.some((p) => p.frame.width !== w || p.frame.height !== h))
      throw new JobError("input", "frames calibrated together must have the same size");
    const site = { lat: params.lat, lon: params.lon, elev: params.elev ?? 0.0 };
    const opt = { max_time: params.max_time || 40.0, parity: params.parity || "auto" } as const;
    const tDet = prepared.reduce((a, p) => a + p.tDet, 0);
    log(`searching the camera pose and fitting ${items.length} frames together`);
    const frames = prepared.map((p) => p.frame);
    const result = config.options(opt, () => calibrate(frames, site, { log, maxTime: opt.max_time }));
    const tCal = (performance.now() - t0) / 1000 - tDet;
    log("preparing the layers and figures");
    const timings = { detection_s: round2(tDet), calibration_s: round2(tCal), total_s: round2(tDet + tCal) };
    const outs: JobOutput[] = [];
    for (let i = 0; i < prepared.length; i++) {
      const idx: number[] = [];
      result.pairs.frame.forEach((f, k) => {
        if (f === i) idx.push(k);
      });
      const own = new CalibrationResult(
        result.model,
        result.pairs.subset(idx),
        Uint8Array.from(idx, (k) => result.inliers[k]),
        result.info,
      );
      const out = await output(prepared[i], own, site, timings, opts);
      out.result.joint = { n_frames: prepared.length, frames: prepared.map((p) => p.name), n_pairs: result.nInliers };
      outs.push(out);
    }
    log(`done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return outs;
  } catch (e) {
    throw asJobError(e);
  }
}
