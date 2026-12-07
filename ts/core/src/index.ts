/** @ascal/core: the ascal calibration pipeline in pure TypeScript (PLAN.md §2). */
export const VERSION = "1.0.0";

export { calibrate, evaluate, refine } from "./calibrate.ts";
export { CalibrationError, CalibrationResult, type Site } from "./calibration.ts";
export { calibrateFast, TimeLimit } from "./cascade.ts";
export { loadCatalog, skyStars } from "./catalog.ts";
export * as config from "./config.ts";
export { detectFrame, type Frame, redetect } from "./detect/frame.ts";
export { CameraModel } from "./model.ts";
export { calibrationPanelSvg, displayImage } from "./panel.ts";
export { buildResult, calibrationJson, pairsCsv } from "./result.ts";
