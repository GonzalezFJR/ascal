/**
 * Run-time options of the calibration (port of ascal/config.py).
 *
 * As in Python they are a module-level dictionary changed for a block of code with `options(changes, fn)`. The
 * pipeline runs one calibration at a time per worker, so a global is safe; `options` restores the previous values
 * when `fn` returns or its promise settles.
 */
import { clip } from "./numeric/pymath.ts";

export const REF_F = 1005.0; // px/rad of the reference camera (ZRO)

export interface Options {
  max_time: number;
  refraction: boolean;
  scale_radii: boolean;
  presmooth: "auto" | number | null;
  noise: "mad" | "rms";
  box_scale: boolean;
  tiles: "auto" | number;
  workers: number | null;
  min_pairs: number;
  stage_repeats: number;
  parity: "auto" | "direct" | "mirror";
  disc: [number, number, number] | null;
  // extra names accepted by Python's options()
  elev?: number;
  max_median_px?: number;
  focal_scales?: unknown;
  psi_step?: unknown;
  min_pose_pairs?: unknown;
  k_priors?: unknown;
}

export const DEFAULTS: Readonly<Options> = Object.freeze({
  max_time: 40.0,
  refraction: true,
  scale_radii: true,
  presmooth: "auto",
  noise: "mad",
  box_scale: true,
  tiles: "auto",
  workers: null,
  min_pairs: 30,
  stage_repeats: 2,
  parity: "auto",
  disc: null,
});

const EXTRA = new Set(["focal_scales", "psi_step", "min_pose_pairs", "k_priors", "elev"]);

export const CFG: Options = { ...DEFAULTS };

export function get<K extends keyof Options>(key: K, dflt?: Options[K]): Options[K] {
  const v = CFG[key];
  return v === undefined ? (dflt as Options[K]) : v;
}

/** Run `fn` with some options changed (unknown names throw, as Python's KeyError). */
export function options<T>(changes: Partial<Options>, fn: () => T): T {
  const unknown = Object.keys(changes).filter((k) => !(k in DEFAULTS) && !EXTRA.has(k));
  if (unknown.length) throw new Error(`unknown ascal options: ${unknown.sort().join(", ")}`);
  const saved = { ...CFG };
  const restore = () => {
    for (const k of Object.keys(CFG)) delete (CFG as unknown as Record<string, unknown>)[k];
    Object.assign(CFG, saved);
  };
  Object.assign(CFG, changes);
  let out: T;
  try {
    out = fn();
  } catch (e) {
    restore();
    throw e;
  }
  if (out instanceof Promise) return out.finally(restore) as T;
  restore();
  return out;
}

/** Factor applied to the pixel radii of the 0.3.0 procedure for a camera of focal length f (px/rad). */
export function radiusScale(f: number): number {
  return CFG.scale_radii ? clip(f / REF_F, 0.25, 4.0) : 1.0;
}

/** Atmospheric refraction (deg) for a true altitude, Saemundsson (1986), scaled to the pressure at elev_m. */
export function refractionDeg(h: number, elevM = 0.0): number {
  const p = 1010.0 * Math.exp(-(elevM || 0.0) / 8400.0);
  const rArcmin = (1.02 / Math.tan((h + 10.3 / (h + 5.11)) * (Math.PI / 180))) * (p / 1010.0);
  return h > -1.0 ? rArcmin / 60.0 : 0.0;
}
