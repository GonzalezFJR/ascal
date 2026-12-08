/**
 * What replaces the server of the Python web app: the time stamp of a file (api/exif), the calibration job in a
 * worker (api/jobs), a memory estimate from the image header, and the PNG export of the summary panel.
 */

import { isoformat } from "@ascal/core/time";
import { readExif, readFits } from "@ascal/io";
import { FILENAME_TIME, kindOf } from "@ascal/io/time";
import type { JobOutput, JobParams } from "./job.ts";

export interface Timestamp {
  datetime: string | null;
  exposure_s: number | null;
  source: string | null;
}

/** api/exif: DATE-OBS of a FITS header (UTC), EXIF DateTimeOriginal (camera clock), or the time in the file name. */
export async function readTimestamp(name: string, bytes: Uint8Array): Promise<Timestamp> {
  const out: Timestamp = { datetime: null, exposure_s: null, source: null };
  try {
    if (kindOf(name) === "fits") {
      const f = await readFits(bytes);
      if (f.time.datetime !== undefined) {
        out.datetime = isoformat(f.time.datetime);
        out.source = "FITS header (UTC)";
      }
      out.exposure_s = f.time.exposure_s ?? null;
    } else {
      const e = readExif(bytes);
      if (e.datetime !== undefined) {
        out.datetime = isoformat(e.datetime);
        out.source = "EXIF (camera clock, often local time)";
      }
      out.exposure_s = e.exposure_s ?? null;
    }
  } catch {
    return { datetime: null, exposure_s: null, source: null };
  }
  const m = FILENAME_TIME.exec(name);
  if (m && !out.datetime) {
    out.datetime = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
    out.source = "file name (time zone unknown)";
  }
  return out;
}

/** Pixel count from the header of a JPEG, PNG, TIFF or FITS file; null when unknown (raw files, other formats). */
export function headerPixels(bytes: Uint8Array): number | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let p = 2;
    while (p + 9 < bytes.length && bytes[p] === 0xff) {
      const m = bytes[p + 1];
      const len = v.getUint16(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
        return v.getUint16(p + 5) * v.getUint16(p + 7);
      p += 2 + len;
    }
    return null;
  }
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return v.getUint32(16) * v.getUint32(20);
  const tiff = (bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d);
  if (tiff && bytes.length > 8) {
    const le = bytes[0] === 0x49;
    const off = v.getUint32(4, le);
    if (off + 2 > bytes.length) return null;
    let w = 0;
    let h = 0;
    for (let k = 0; k < v.getUint16(off, le); k++) {
      const e = off + 2 + 12 * k;
      if (e + 12 > bytes.length) break;
      const tag = v.getUint16(e, le);
      const val = v.getUint16(e + 2, le) === 3 ? v.getUint16(e + 8, le) : v.getUint32(e + 8, le);
      if (tag === 256) w = val;
      if (tag === 257) h = val;
    }
    return w && h ? w * h : null;
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2880 * 4));
  if (head.startsWith("SIMPLE")) {
    // tile-compressed (.fz): the image axes are ZNAXISn; NAXISn describe the table
    const z = head.includes("ZIMAGE  =") ? "Z" : "";
    const n = (k: string) => Number(new RegExp(`(?<![A-Z])${z}${k}\\s*=\\s*(\\d+)`).exec(head)?.[1] ?? 0);
    return n("NAXIS1") * n("NAXIS2") || null;
  }
  return null;
}

/** The first `n` bytes of a gzipped file (enough for a FITS header). */
async function gunzipHead(bytes: Uint8Array, n: number): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const out = new Uint8Array(n);
  let got = 0;
  while (got < n) {
    const { value, done } = await reader.read();
    if (done || !value) break;
    out.set(value.subarray(0, n - got), got);
    got += Math.min(value.length, n - got);
  }
  await reader.cancel().catch(() => undefined);
  return out.subarray(0, got);
}

/**
 * Peak memory of a calibration, estimated from the pixel count (header of the file, decompressed for .gz) or, for
 * raw files, from the file size: the float32 plane, the detection copies and the background maps take about 28 bytes
 * per pixel.
 */
export async function estimateBytes(bytes: Uint8Array, name: string): Promise<number> {
  let px: number | null = null;
  // raw files are TIFF-like, but their first IFD describes a thumbnail: use the file size
  if (kindOf(name) === "raw") px = null;
  else if (name.toLowerCase().endsWith(".gz"))
    px = headerPixels(await gunzipHead(bytes, 2880 * 4).catch(() => new Uint8Array(0)));
  else px = headerPixels(bytes);
  if (px) return px * 28;
  // raw files: about 1.5 bytes per pixel
  return (bytes.length / 1.5) * 28;
}

export interface JobHandlers {
  log(line: string): void;
  done(out: JobOutput): void;
  error(kind: string, message: string): void;
}

/** api/jobs: run the job in a worker. Returns a function that cancels it (terminates the worker). */
export function startJob(name: string, bytes: Uint8Array, params: JobParams, h: JobHandlers): () => void {
  return launch({ name, bytes, params }, [bytes.buffer as ArrayBuffer], h);
}

/** Frames of one camera and site calibrated together; `done` receives one output per frame. */
export function startJointJob(
  items: { name: string; bytes: Uint8Array; params: JobParams }[],
  h: Omit<JobHandlers, "done"> & { done: (outs: JobOutput[]) => void },
): () => void {
  return launch(
    { items },
    items.map((it) => it.bytes.buffer as ArrayBuffer),
    { ...h, done: h.done as unknown as JobHandlers["done"] },
    true,
  );
}

function launch(message: unknown, transfer: ArrayBuffer[], h: JobHandlers, joint = false): () => void {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  let finished = false;
  worker.onmessage = (ev: MessageEvent) => {
    const m = ev.data;
    if (m.type === "log") h.log(m.line);
    else if (m.type === "done") {
      finished = true;
      worker.terminate();
      h.done(joint ? m.outputs : m.output);
    } else if (m.type === "error") {
      finished = true;
      worker.terminate();
      h.error(m.kind, m.message);
    }
  };
  worker.onerror = (ev) => {
    if (finished) return;
    finished = true;
    worker.terminate();
    h.error("internal", ev.message || "the calibration worker stopped (out of memory?)");
  };
  worker.postMessage(message, transfer);
  return () => {
    if (!finished) worker.terminate();
    finished = true;
  };
}

/** Rasterise the summary panel (SVG text) to a PNG blob through a canvas. */
export async function svgToPng(svg: string, scale = 1): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("cannot draw the summary panel"));
      img.src = url;
    });
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const ctx = c.getContext("2d") as CanvasRenderingContext2D;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG export failed"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
