/**
 * Detection of one tile of a large frame (Python runs the tiles in a process pool). Message in: {sub, width,
 * height, opts, cfg}; out: the detections, or {error}.
 */
import * as config from "@ascal/core/config";
import { type DetectOptions, detectStars } from "@ascal/core/detect/stars";

interface TileScope {
  onmessage:
    | ((ev: {
        data: { sub: Float32Array; width: number; height: number; opts: DetectOptions; cfg: config.Options };
      }) => void)
    | null;
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
}
declare const self: TileScope;

self.onmessage = (ev) => {
  const { sub, width, height, opts, cfg } = ev.data;
  try {
    // the options of the job (the detection reads noise, for example)
    const d = config.options(cfg, () => detectStars(sub, width, height, opts));
    self.postMessage(d, [d.x.buffer, d.y.buffer, d.flux.buffer, d.peak.buffer] as ArrayBuffer[]);
  } catch (e) {
    self.postMessage({ error: String((e as Error)?.message ?? e) });
  }
};
