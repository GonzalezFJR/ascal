/**
 * Types shared by the calibration modules (ascal/bootstrap.py: Site, CalibrationResult, CalibrationError).
 */
import { bandStatistics } from "./fit.ts";
import type { Pairs } from "./match.ts";
import type { CameraModel } from "./model.ts";
import { median, percentile } from "./numeric/pymath.ts";

/** JSON-like dictionaries of the Python code (info, cascade log). */
// biome-ignore lint/suspicious/noExplicitAny: free-form JSON, as Python's dicts
export type Dict = Record<string, any>;

export interface Site {
  /** degrees north */
  lat: number;
  /** degrees east */
  lon: number;
  /** metres */
  elev: number;
}

export class CalibrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalibrationError";
  }
}

export class CalibrationResult {
  model: CameraModel;
  pairs: Pairs;
  inliers: Uint8Array;
  info: Dict;

  constructor(model: CameraModel, pairs: Pairs, inliers: Uint8Array, info: Dict = {}) {
    this.model = model;
    this.pairs = pairs;
    this.inliers = inliers;
    this.info = info;
  }

  get residualPx(): Float64Array {
    return this.pairs.residuals(this.model);
  }

  /** residuals of the inliers */
  inlierResiduals(): Float64Array {
    const d = this.residualPx;
    return Float64Array.from(d.filter((_, i) => this.inliers[i]));
  }

  get nInliers(): number {
    return this.inliers.reduce((s, v) => s + v, 0);
  }

  summary(): Dict {
    const d = this.inlierResiduals();
    const alt = this.pairs.alt.filter((_, i) => this.inliers[i]);
    return {
      n_pairs: this.nInliers,
      median_px: median(d),
      rms_px: Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length),
      p90_px: percentile(d, 90),
      within_1px: d.filter((v) => v < 1.0).length / d.length,
      bands: bandStatistics(alt, d),
      ...this.info,
    };
  }
}

/** Progress messages (Python prints them when verbose). */
export type Logger = ((msg: string) => void) | null;
