/**
 * Precompute the examples of the web app with the TS pipeline (port of deploy/precompute_examples.py).
 *
 *   node web/scripts/precompute.ts [--sources DIR ...] [--only ID,ID] [--out DIR] [--display-px 3072]
 *
 * For every entry of examples/web/examples.json whose image is found (next to examples.json, then in each --sources
 * directory), the job runs exactly as in the browser and writes result.json, display.jpg, thumb.jpg,
 * calibration.json, pairs.csv, panel.svg and log.txt to OUT/<id>/, plus OUT/examples.json with the entries that
 * were computed. OUT defaults to web/public/examples (gitignored: the frames of other networks have their own
 * licences; deploy them with the build).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { decodePixels, encodeJpeg } from "@ascal/io";
import { runJob } from "../src/job.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..", "..");
const EX = join(ROOT, "examples", "web");

const { values } = parseArgs({
  options: {
    sources: { type: "string", multiple: true, default: [] },
    only: { type: "string", default: "" },
    out: { type: "string", default: join(HERE, "..", "public", "examples") },
    "display-px": { type: "string", default: "3072" },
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

const only = new Set(values.only.split(",").filter(Boolean));
const entries = JSON.parse(readFileSync(join(EX, "examples.json"), "utf8"));
const done: Record<string, unknown>[] = [];
mkdirSync(values.out, { recursive: true });
for (const e of entries) {
  const outDir = join(values.out, e.id);
  if (only.size && !only.has(e.id)) {
    if (existsSync(join(outDir, "result.json"))) done.push(e);
    continue;
  }
  const src = [join(EX, e.file), ...values.sources.map((s) => join(s, e.file))].find((p) => existsSync(p));
  if (!src) {
    console.log(`${e.id}: image ${e.file} not found, skipped`);
    continue;
  }
  const lines: string[] = [];
  const log = (l: string) => {
    lines.push(l);
  };
  try {
    const out = await runJob(
      basename(src),
      new Uint8Array(readFileSync(src)),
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
      log,
      { displayPx: Number(values["display-px"]) },
    );
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "result.json"), JSON.stringify(out.result));
    writeFileSync(join(outDir, "display.jpg"), out.display);
    writeFileSync(join(outDir, "calibration.json"), out.calibration);
    writeFileSync(join(outDir, "pairs.csv"), out.pairs);
    writeFileSync(join(outDir, "panel.svg"), out.panel);
    writeFileSync(join(outDir, "log.txt"), `${lines.join("\n")}\n`);
    await thumbnail(outDir);
    done.push(e);
    const s = out.result.summary as { n_pairs: number; median_px: number };
    console.log(`${e.id}: ${s.n_pairs} stars, median ${s.median_px.toFixed(2)} px`);
  } catch (err) {
    console.log(`${e.id}: FAILED: ${(err as Error).message}\n${lines.slice(-5).join("\n")}`);
  }
}
// the list the page reads: entries without the source file name
writeFileSync(
  join(values.out, "examples.json"),
  JSON.stringify(
    done.map(({ file: _f, ...rest }) => rest),
    null,
    1,
  ),
);
console.log(`${done.length} examples in ${values.out}`);
