/**
 * Browser smoke test of the static web app (PLAN Phase 8): serves web/dist under a sub-path, uploads frames through
 * the form in headless Chrome (system browser, playwright-core) and checks the result against Python's.
 *
 *   npm run web:build && node bench/smoke.ts [--browser chrome|firefox] [--bench] [--only ID,ID] [--file ID=PATH]
 *
 * --file uploads another file for a case (for example a .fz copy of a FITS frame) and expects the same result: use it
 * only for files that decode to the same plane.
 *
 * Cases: the 3 committed examples (parity/cases/examples.json) and, with --bench, the test set
 * ($ASCAL_BENCH_DIR, parity/cases/bench.local.json). Expected values come from the reference dumps.
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { chromium, firefox } from "playwright-core";

// code run in the page
declare const document: {
  getElementById(id: string): { textContent: string | null; hidden: boolean } | null;
  querySelector(s: string): unknown;
};

const TS = resolve(fileURLToPath(import.meta.url), "..", "..");
const DIST = join(TS, "web", "dist");
const PREFIX = "/ascal/";
const { values } = parseArgs({
  options: {
    browser: { type: "string", default: "chrome" },
    bench: { type: "boolean", default: false },
    only: { type: "string", default: "" },
    file: { type: "string", multiple: true, default: [] },
  },
});

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".jpg": "image/jpeg",
  ".txt": "text/plain",
  ".csv": "text/csv",
};
const server = createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (!u.startsWith(PREFIX)) {
    res.statusCode = 404;
    return res.end();
  }
  let f = join(DIST, u.slice(PREFIX.length) || "index.html");
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
  if (!f.startsWith(DIST) || !existsSync(f)) {
    res.statusCode = 404;
    return res.end();
  }
  res.setHeader("content-type", TYPES[extname(f)] ?? "application/octet-stream");
  createReadStream(f).pipe(res);
});
await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as { port: number }).port;

interface Case {
  id: string;
  file: string;
  lat: number;
  lon: number;
  elev?: number;
  utc?: string;
  exposure?: number;
}
const cases: (Case & { path: string; golden: string })[] = [];
const ex = JSON.parse(readFileSync(join(TS, "parity", "cases", "examples.json"), "utf8")) as Case[];
for (const c of ex)
  cases.push({ ...c, path: resolve(join(TS, "parity", "cases"), c.file), golden: join(TS, "parity", "golden", c.id) });
if (values.bench) {
  const dir = process.env.ASCAL_BENCH_DIR;
  if (!dir) throw new Error("--bench needs ASCAL_BENCH_DIR");
  const bench = JSON.parse(readFileSync(join(TS, "parity", "cases", "bench.local.json"), "utf8")) as Case[];
  for (const c of bench)
    cases.push({ ...c, path: join(dir, c.file), golden: join(TS, "parity", "golden-local", c.id) });
}
for (const spec of values.file) {
  const [id, path] = [spec.slice(0, spec.indexOf("=")), spec.slice(spec.indexOf("=") + 1)];
  const c = cases.find((x) => x.id === id);
  if (!c || !path) throw new Error(`--file ${spec}: no case ${id}`);
  c.path = resolve(path);
}
const only = new Set(values.only.split(",").filter(Boolean));

const browser =
  values.browser === "firefox"
    ? await firefox.launch({ executablePath: process.env.FIREFOX_PATH })
    : await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
let bad = 0;
for (const c of cases) {
  if (only.size && !only.has(c.id)) continue;
  const input = JSON.parse(gunzipSync(readFileSync(join(c.golden, "input.json.gz"))).toString("utf8"));
  const py = input.outcome;
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${port}${PREFIX}?confirm#/app`);
  await page.setInputFiles("#file", c.path);
  // ?confirm: the form opens prefilled with what the file holds; use the reference time and site
  await page.waitForSelector("#needs:not([hidden])", { timeout: 60_000 });
  await page.click("details.advanced summary");
  await page.fill("#max-time", "180");
  if (c.utc) await page.fill("#utc", c.utc.replace("T", " "));
  await page.selectOption("#tz", "0");
  await page.fill("#lat", String(c.lat));
  await page.fill("#lon", String(c.lon));
  await page.fill("#elev", String(c.elev ?? 0));
  if (c.exposure !== undefined && c.exposure !== null) await page.fill("#exposure", String(c.exposure));
  const t0 = performance.now();
  await page.click("#submit");
  await page.waitForFunction(
    () =>
      !!document.querySelector(".qi.st-done #result-sub, .qi.st-failed") ||
      (!!document.querySelector(".qi.st-done") && !document.getElementById("results")?.hidden),
    undefined,
    { timeout: 600_000 },
  );
  const s = (performance.now() - t0) / 1000;
  const sub = (await page.textContent("#result-sub")) ?? "";
  const err = (await page.$(".qi .error-box")) ? await page.textContent(".qi .error-box") : null;
  let ok: boolean;
  let msg: string;
  if (py.outcome === "calibrated") {
    const m = /(\d+) stars, median ([\d.]+) px/.exec(sub);
    const n = m ? Number(m[1]) : -1;
    const med = m ? Number(m[2]) : Number.NaN;
    ok =
      !err &&
      Math.abs(n - py.summary.n_pairs) <= Math.max(3, 0.01 * py.summary.n_pairs) &&
      Math.abs(med - py.summary.median_px) <= 0.02;
    msg = err
      ? `error: ${err.slice(0, 80)}`
      : `${n} vs ${py.summary.n_pairs} stars, median ${med} vs ${py.summary.median_px.toFixed(3)}`;
  } else {
    ok = !!err && err.includes(py.message.slice(0, 40));
    msg = err ? `error as Python: ${err.slice(0, 60)}` : `calibrated where Python failed: ${sub}`;
  }
  if (errors.length) {
    ok = false;
    msg += `; page errors: ${errors.join(" | ").slice(0, 200)}`;
  }
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"} ${values.browser} ${c.id.padEnd(30)} ${msg}; ${s.toFixed(1)} s`);
  await page.close();
}
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
