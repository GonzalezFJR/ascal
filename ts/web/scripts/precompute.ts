/**
 * The "try an example" frames of the web app.
 *
 *   node web/scripts/precompute.ts [--sources DIR ...] [--ids zro,dfn,...] [--out DIR]
 *
 * For each example id (default: the four with permissive licences, ZRO (MIT), DFN, FRIPON Cardiff and Honiton
 * (CC BY 4.0)) whose image is found in examples/web/ or a --sources directory, the frame is copied to OUT/<id>/
 * (the page downloads it and calibrates it in the browser) and calibrated once here with the same code, to check it
 * and to make thumb.jpg. Camera raw frames are converted to a JPEG of their linear green plane (square-root stretch,
 * quality 90) to keep the download under 15 MB. OUT/examples.json lists the entries with the frame file name.
 * OUT defaults to web/public/examples (gitignored: deploy the frames with the build, with their credits).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { decodePixels, encodeJpeg } from "@ascal/io";
import { decodeRaw } from "@ascal/io/raw";
import { kindOf } from "@ascal/io/time";
import { runJob } from "../src/job.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const EX = join(ROOT, "examples", "web");

const { values } = parseArgs({
  options: {
    sources: { type: "string", multiple: true, default: [] },
    ids: { type: "string", default: "zro,dfn,fripon-cardiff,fripon-honiton" },
    out: { type: "string", default: join(HERE, "..", "public", "examples") },
  },
});

/** Square crop around the optical centre (horizon radius), black outside the frame, 360 px, JPEG quality 86. */
async function thumbnail(dir: string, size = 360): Promise<void> {
  const res = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
  const k = res.display_scale;
  const [cx, cy] = res.markers.centre.map((v: number) => v * k);
  const r = res.model.derived.horizon_radius_px * k;
  const px = await decodePixels(new Uint8Array(readFileSync(join(dir, "display.jpg"))));
  if (!px) return;
  const half = Math.min(r, Math.max(px.width, px.height) / 2);
  const ch = px.channels;
  const out = new Uint8Array(size * size * ch);
  // area average of the crop into size x size
  for (let Y = 0; Y < size; Y++) {
    for (let X = 0; X < size; X++) {
      const xa = cx - half + (X * 2 * half) / size;
      const xb = cx - half + ((X + 1) * 2 * half) / size;
      const ya = cy - half + (Y * 2 * half) / size;
      const yb = cy - half + ((Y + 1) * 2 * half) / size;
      const acc = new Float64Array(ch);
      let n = 0;
      for (let y = Math.floor(ya); y < Math.max(Math.floor(ya) + 1, Math.ceil(yb)); y++) {
        for (let x = Math.floor(xa); x < Math.max(Math.floor(xa) + 1, Math.ceil(xb)); x++) {
          n++;
          if (x < 0 || y < 0 || x >= px.width || y >= px.height) continue;
          for (let c = 0; c < ch; c++) acc[c] += px.data[(y * px.width + x) * ch + c];
        }
      }
      for (let c = 0; c < ch; c++) out[(Y * size + X) * ch + c] = Math.round(acc[c] / Math.max(n, 1));
    }
  }
  writeFileSync(join(dir, "thumb.jpg"), await encodeJpeg(out, size, size, ch === 3 ? 3 : 1, 86));
}

/** A camera raw frame as an 8-bit JPEG: green plane, black at the 0.5 percentile, white at the maximum, sqrt. */
async function rawToJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  const r = await decodeRaw(bytes);
  const sorted = Uint16Array.from(r.data).sort();
  const lo = sorted[Math.floor(0.005 * (sorted.length - 1))];
  const hi = sorted[sorted.length - 1];
  const out = new Uint8Array(r.data.length);
  for (let i = 0; i < out.length; i++) {
    const x = Math.min(Math.max((r.data[i] - lo) / Math.max(hi - lo, 1), 0), 1);
    out[i] = Math.round(Math.sqrt(x) * 255);
  }
  return encodeJpeg(out, r.width, r.height, 1, 90);
}

const ids = values.ids.split(",").filter(Boolean);
const entries = JSON.parse(readFileSync(join(EX, "examples.json"), "utf8")).filter((e: { id: string }) =>
  ids.includes(e.id),
);
const done: Record<string, unknown>[] = [];
rmSync(values.out, { recursive: true, force: true });
mkdirSync(values.out, { recursive: true });
for (const e of entries) {
  const outDir = join(values.out, e.id);
  // the test-set copies carry a "<case>__" prefix
  const findIn = (dir: string) => {
    if (existsSync(join(dir, e.file))) return join(dir, e.file);
    const f = existsSync(dir)
      ? readdirSync(dir).find((n) => n.includes("__") && e.file.endsWith(n.split("__").pop() as string))
      : undefined;
    return f ? join(dir, f) : undefined;
  };
  const src = [EX, ...values.sources].map(findIn).find(Boolean);
  if (!src) {
    console.log(`${e.id}: image ${e.file} not found, skipped`);
    continue;
  }
  let name = basename(e.file);
  let bytes: Uint8Array = new Uint8Array(readFileSync(src));
  let convertedFrom: string | undefined;
  if (kindOf(name) === "raw") {
    convertedFrom = name.split(".").pop()?.toUpperCase();
    bytes = await rawToJpeg(bytes);
    name = name.replace(/\.[^.]+$/, ".jpg");
  }
  if (bytes.length > 15e6) console.log(`${e.id}: warning, ${(bytes.length / 1e6).toFixed(1)} MB`);
  const lines: string[] = [];
  try {
    const out = await runJob(
      name,
      bytes.slice(),
      {
        lat: e.lat,
        lon: e.lon,
        elev: e.elev ?? 0,
        utc: e.utc,
        exposure: e.exposure ?? null,
        max_time: 90,
        parity: "auto",
        fwhm: "auto",
      },
      (l) => lines.push(l),
      { displayPx: 1024 },
    );
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "result.json"), JSON.stringify(out.result));
    writeFileSync(join(outDir, "display.jpg"), out.display);
    await thumbnail(outDir);
    rmSync(join(outDir, "result.json"));
    rmSync(join(outDir, "display.jpg"));
    writeFileSync(join(outDir, name), bytes);
    const s = out.result.summary as { n_pairs: number; median_px: number };
    done.push({
      ...e,
      file: undefined,
      frame: name,
      converted_from: convertedFrom,
      bytes: bytes.length,
      check: { n_pairs: s.n_pairs, median_px: s.median_px },
    });
    console.log(
      `${e.id}: ${name}, ${(bytes.length / 1e6).toFixed(1)} MB, ${s.n_pairs} stars, median ${s.median_px.toFixed(2)} px`,
    );
  } catch (err) {
    console.log(`${e.id}: FAILED: ${(err as Error).message}\n${lines.slice(-5).join("\n")}`);
  }
}
writeFileSync(join(values.out, "examples.json"), JSON.stringify(done, null, 1));
