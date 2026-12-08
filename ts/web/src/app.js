/* ascal web app, static version (TS port, page design of 2026-12-08).
 *
 * Three views selected by the URL hash: landing (#/), calibration (#/app) and About (#/about), in English or Spanish
 * (i18n.js). Frames dropped on the calibration view go to a queue: their time and site are read from the file
 * (readMeta: FITS header, EXIF, GPS); a frame with both starts at once, otherwise the page asks for them. Frames are
 * calibrated one at a time in a worker (local.ts, job.ts), or together in one job. Examples are real frames
 * downloaded from examples/<id>/ and calibrated live. All URLs are relative, so the page works under any prefix.
 *
 * CameraModel replicates ascal/model.py (rigid rotation + Kannala-Brandt + image rotation + optional decentering +
 * mirror) to read (alt, az) under the cursor. Keep it in sync with model.py.
 */
import { VERSION } from "@ascal/core";
import { readMeta } from "@ascal/io";
import { PAPER, initialLang, lang, setLang, t } from "./i18n.js";
import { estimateBytes, headerPixels, startJob, startJointJob, svgToPng } from "./local.ts";
import { formatOf, reportUsage } from "./usage.ts";

const CONFIG = { version: VERSION, max_mb: 2000, max_time: 180, default_time: 40, elev_range: [-450, 6000], fwhm_range: [1.5, 15] };

(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const DEG = Math.PI / 180;
  const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(+v) ? "—" : Number(v).toFixed(d));
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const CONST_NAMES = {And:"Andromeda",Ant:"Antlia",Aps:"Apus",Aqr:"Aquarius",Aql:"Aquila",Ara:"Ara",Ari:"Aries",Aur:"Auriga",Boo:"Boötes",
    Cae:"Caelum",Cam:"Camelopardalis",Cnc:"Cancer",CVn:"Canes Venatici",CMa:"Canis Major",CMi:"Canis Minor",Cap:"Capricornus",Car:"Carina",
    Cas:"Cassiopeia",Cen:"Centaurus",Cep:"Cepheus",Cet:"Cetus",Cha:"Chamaeleon",Cir:"Circinus",Col:"Columba",Com:"Coma Berenices",
    CrA:"Corona Australis",CrB:"Corona Borealis",Crv:"Corvus",Crt:"Crater",Cru:"Crux",Cyg:"Cygnus",Del:"Delphinus",Dor:"Dorado",Dra:"Draco",
    Equ:"Equuleus",Eri:"Eridanus",For:"Fornax",Gem:"Gemini",Gru:"Grus",Her:"Hercules",Hor:"Horologium",Hya:"Hydra",Hyi:"Hydrus",Ind:"Indus",
    Lac:"Lacerta",Leo:"Leo",LMi:"Leo Minor",Lep:"Lepus",Lib:"Libra",Lup:"Lupus",Lyn:"Lynx",Lyr:"Lyra",Men:"Mensa",Mic:"Microscopium",
    Mon:"Monoceros",Mus:"Musca",Nor:"Norma",Oct:"Octans",Oph:"Ophiuchus",Ori:"Orion",Pav:"Pavo",Peg:"Pegasus",Per:"Perseus",Phe:"Phoenix",
    Pic:"Pictor",Psc:"Pisces",PsA:"Piscis Austrinus",Pup:"Puppis",Pyx:"Pyxis",Ret:"Reticulum",Sge:"Sagitta",Sgr:"Sagittarius",Sco:"Scorpius",
    Scl:"Sculptor",Sct:"Scutum",Ser:"Serpens",Ser1:"Serpens",Ser2:"Serpens",Sex:"Sextans",Tau:"Taurus",Tel:"Telescopium",Tri:"Triangulum",
    TrA:"Triangulum Australe",Tuc:"Tucana",UMa:"Ursa Major",UMi:"Ursa Minor",Vel:"Vela",Vir:"Virgo",Vol:"Volans",Vul:"Vulpecula"};

  // ---------------------------------------------------------------- camera model (mirror of ascal/model.py)
  class CameraModel {
    constructor(c) {
      Object.assign(this, { cx: c.cx, cy: c.cy, f: c.f, psi: c.psi, width: c.width, height: c.height });
      this.k = (c.k || []).slice();
      this.p = c.p && c.p.length === 2 ? c.p.slice() : null;
      this.mirror = !!c.mirror;
      const ax = (c.tau_x || 0) * DEG, ay = (c.tau_y || 0) * DEG;
      const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
      this.R = [[cy, -sy * sx, sy * cx], [0, cx, sx], [-sy, -cy * sx, cy * cx]];
    }
    static vec(alt, az) { const a = alt * DEG, z = az * DEG; return [Math.cos(a) * Math.sin(z), Math.cos(a) * Math.cos(z), Math.sin(a)]; }
    static altaz(v) { let az = Math.atan2(v[0], v[1]) / DEG; if (az < 0) az += 360; return [Math.asin(Math.max(-1, Math.min(1, v[2]))) / DEG, az]; }
    toCam(alt, az) { const v = CameraModel.vec(alt, az), R = this.R; return CameraModel.altaz([0, 1, 2].map((i) => R[i][0] * v[0] + R[i][1] * v[1] + R[i][2] * v[2])); }
    toSky(alt, az) { const v = CameraModel.vec(alt, az), R = this.R; return CameraModel.altaz([0, 1, 2].map((i) => R[0][i] * v[0] + R[1][i] * v[1] + R[2][i] * v[2])); }
    radius(th) { let o = th; this.k.forEach((k, i) => { o += k * Math.pow(th, 2 * i + 3); }); return this.f * o; }
    dradius(th) { let o = 1; this.k.forEach((k, i) => { o += (2 * i + 3) * k * Math.pow(th, 2 * i + 2); }); return this.f * o; }
    theta(r) {
      let th = Math.max(0, Math.min(Math.PI, r / this.f));
      for (let i = 0; i < 30; i++) { const d = this.dradius(th); th = Math.max(0, Math.min(Math.PI, th - (this.radius(th) - r) / (Math.abs(d) > 1e-9 ? d : 1e-9))); }
      return th;
    }
    dec(u, v) {
      const [p1, p2] = this.p, un = u / this.f, vn = v / this.f, r2 = un * un + vn * vn;
      return [(p1 * (r2 + 2 * un * un) + 2 * p2 * un * vn) * this.f, (2 * p1 * un * vn + p2 * (r2 + 2 * vn * vn)) * this.f];
    }
    unproject(x, y) {
      if (this.mirror) x = this.width - 1 - x;
      let u = x - this.cx, v = y - this.cy;
      if (this.p) { const u0 = u, v0 = v; for (let i = 0; i < 10; i++) { const [du, dv] = this.dec(u, v); u = u0 - du; v = v0 - dv; } }
      const altC = 90 - this.theta(Math.hypot(u, v)) / DEG;
      let azC = (this.psi - Math.atan2(u, -v) / DEG) % 360; if (azC < 0) azC += 360;
      return [this.toSky(altC, azC), 90 - altC];
    }
  }

  // ---------------------------------------------------------------- state
  const S = { cfg: { ...CONFIG, examples: [] }, R: null, model: null, img: null, view: null, blobs: [],
              W: 0, H: 0, scale: 1, ox: 0, oy: 0, fit: 1, focus: null, charts: [], pointers: new Map(), pinch: null };
  const LAYERS = [
    { id: "image", color: "#666", on: true },
    { id: "pairs", color: "#4da3ff", on: true },
    { id: "vectors", color: "#ff6bd6", on: false },
    { id: "detections", color: "#22d3ee", on: false },
    { id: "catalog", color: "#4ade80", on: false },
    { id: "names", color: "#ffe08a", on: true },
    { id: "grid", color: "#9fb4c8", on: true },
    { id: "cardinal", color: "#f4a948", on: true },
    { id: "constellations", color: "#ff9f1c", on: true },
    { id: "constnames", color: "#ffc477", on: false },
    { id: "markers", color: "#ff5c5c", on: false },
  ];
  const ON = Object.fromEntries(LAYERS.map((l) => [l.id, l.on]));

  /** Queue of frames. item: {id, kind: "file"|"group", name, file, size, meta, params, src, state, out, outs, err,
   *  log, t0, example, members, show}. params: {utc, lat, lon, elev, exposure}; src: {time, site} sources. */
  // ?confirm in the URL: never start from the file's metadata alone (every frame goes through the form; used by
  // bench/smoke.ts to calibrate with the reference time and site)
  const Q = { items: [], seq: 0, running: null, cancel: null, editing: null, site: null, shown: null, auto: true,
              confirm: /[?&]confirm\b/.test(location.search) };
  const status = (msg, err) => { const el = $("status"); el.textContent = msg || ""; el.className = "status" + (err ? " error" : ""); };

  // ---------------------------------------------------------------- routes and language
  function route() {
    const h = location.hash;
    const page = h.startsWith("#/app") || h.startsWith("#example=") ? "app" : h.startsWith("#/about") ? "about" : "landing";
    for (const p of ["landing", "app", "about"]) $(`page-${p}`).hidden = p !== page;
    document.querySelectorAll("[data-route]").forEach((a) => a.classList.toggle("active", a.dataset.route === page));
    const x = h.match(/example=([A-Za-z0-9_-]+)/);
    if (x) { history.replaceState(null, "", "#/app"); const e = S.cfg.examples.find((q) => q.id === x[1]); if (e) runExample(e); }
    if (page === "app" && S.img) requestAnimationFrame(() => { resize(); fitView(); S.charts.forEach((c) => c.resize()); });
    window.scrollTo({ top: 0 });
  }
  window.addEventListener("hashchange", route);

  function relang(l) {
    setLang(l);
    $("lang").value = lang();
    $("cite").innerHTML = `${esc(PAPER.authors)}, <i>${esc(PAPER.title)}</i>, ${esc(PAPER.journal)}. doi:10.33232/001c.173392 · arXiv:2609.15724`;
    $("readout").textContent = t("v.move");
    buildExamples(S.cfg.examples);
    fillTz();
    if (Q.editing) openNeeds(Q.editing, true);
    renderQueue();
    if (S.R) { showHeader(); buildLayers(); renderTables(); renderCharts(); }
  }
  $("lang").addEventListener("change", () => relang($("lang").value));

  async function init() {
    $("version").textContent = "v" + S.cfg.version;
    $("max-time").max = S.cfg.max_time;
    $("elev").min = S.cfg.elev_range[0]; $("elev").max = S.cfg.elev_range[1];
    $("paper-doi").href = PAPER.doi; $("paper-arxiv").href = PAPER.arxiv;
    try { S.cfg.examples = await (await fetch("examples/examples.json")).json(); } catch (_) { /* no examples deployed */ }
    relang(initialLang());
    route();
  }

  // ---------------------------------------------------------------- examples (live)
  function buildExamples(list) {
    $("examples").hidden = !list.length;
    $("example-cards").innerHTML = list.map((e) => `<button type="button" class="ex-card" data-id="${esc(e.id)}">
        <img src="examples/${encodeURIComponent(e.id)}/thumb.jpg" alt="" loading="lazy" width="360" height="360">
        <span class="ex-body"><strong>${esc(e.title)}</strong><span>${esc(e.place)}</span>
        <span>${esc(e.camera.replace(/,?\s*raw \w+$/i, ""))} · ${esc(e.frame.split(".").pop().toUpperCase())}${e.converted_from ? ` (${esc(t("examples.from", { f: e.converted_from }))})` : ""}, ${fmt(e.bytes / 1e6, 1)} MB</span>
        <span class="ex-credit">${esc(t("examples.credit"))}: ${esc(e.credit)}</span></span></button>`).join("");
    $("example-cards").querySelectorAll(".ex-card").forEach((b) => b.addEventListener("click", () => runExample(list.find((e) => e.id === b.dataset.id))));
  }

  async function runExample(e) {
    const it = addItem({ name: e.frame, size: e.bytes, example: e, state: "reading" });
    renderQueue(); $("queue").scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const r = await fetch(`examples/${encodeURIComponent(e.id)}/${encodeURIComponent(e.frame)}`);
      if (!r.ok) throw new Error(String(r.status));
      it.file = new File([await r.blob()], e.frame);
    } catch (_) { it.state = "failed"; it.err = { kind: "input", message: t("err.example") }; renderQueue(); return; }
    it.params = { utc: e.utc, lat: e.lat, lon: e.lon, elev: e.elev ?? 0, exposure: e.exposure ?? null };
    it.src = { time: "example", site: "example" };
    it.state = "queued"; Q.auto = true;
    renderQueue(); schedule();
  }

  // ---------------------------------------------------------------- adding frames
  function addItem(fields) {
    const it = { id: ++Q.seq, kind: "file", log: [], params: {}, src: {}, meta: {}, ...fields };
    Q.items.push(it); $("queue").hidden = false;
    return it;
  }

  const SRC = (s) => (s ? s.split(":")[0] : "");
  async function addFiles(files) {
    status("");
    const added = [...files].map((f) => addItem({ name: f.name, file: f, size: f.size, state: "reading" }));
    renderQueue();
    $("queue").scrollIntoView({ behavior: "smooth", block: "start" });
    for (const it of added) {
      let meta = {};
      try { meta = await readMeta(it.name, new Uint8Array(await it.file.arrayBuffer())); } catch (_) { /* no metadata */ }
      it.meta = meta;
      if (meta.time) { it.params.utc = meta.time.iso; it.src.time = meta.time.utc ? SRC(meta.time.source) : null; }
      if (meta.exposure_s) it.params.exposure = meta.exposure_s;
      if (meta.location) Object.assign(it.params, { lat: meta.location.lat, lon: meta.location.lon, elev: meta.location.elev ?? 0 }), (it.src.site = SRC(meta.location.source));
      else if (Q.site) Object.assign(it.params, Q.site), (it.src.site = "user");
      it.state = complete(it) && !Q.confirm ? "queued" : "needs";
      renderQueue();
    }
    Q.auto = true;
    schedule();
    const first = Q.items.find((x) => x.state === "needs");
    if (first && !Q.editing) openNeeds(first);
  }
  /** Time trusted as UTC and site known. */
  const complete = (it) => !!(it.src.time && it.src.site && it.params.utc && Number.isFinite(it.params.lat) && Number.isFinite(it.params.lon));

  const drop = $("drop"), fileIn = $("file");
  drop.addEventListener("click", () => fileIn.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileIn.click(); } });
  fileIn.addEventListener("change", () => { if (fileIn.files.length) addFiles(fileIn.files); fileIn.value = ""; });
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("over")));
  drop.addEventListener("drop", (e) => { e.preventDefault(); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

  // ---------------------------------------------------------------- queue view
  const srcLabel = (s) => (s ? t(`src.${s}`) : "");
  function metaLine(it) {
    if (it.kind === "group") return esc(it.members.map((m) => m.name).join(", "));
    const p = it.params;
    const time = p.utc ? `${p.utc.replace("T", " ").slice(0, 19)} ${it.src.time ? "UTC" : ""} <small>(${it.src.time ? srcLabel(it.src.time) : t("meta.local")})</small>`
      : `<span class="miss">${t("meta.missing")}</span>`;
    const site = Number.isFinite(p.lat) ? `${fmt(p.lat, 4)}°, ${fmt(p.lon, 4)}° <small>(${srcLabel(it.src.site)})</small>` : `<span class="miss">${t("meta.missing")}</span>`;
    return `${t("meta.time")}: ${time} · ${t("meta.site")}: ${site}`;
  }
  function stateLabel(it) {
    switch (it.state) {
      case "running": return t("st.running", { s: fmt((performance.now() - it.t0) / 1000, 0) });
      case "done": if (it.kind === "group") return t("st.groupDone", { n: it.outs[0].result.joint.n_pairs });
        return t("st.done", { n: it.out.result.summary.n_pairs, m: fmt(it.out.result.summary.median_px) });
      default: return t(`st.${it.state}`);
    }
  }
  function renderQueue() {
    const list = $("queue-list");
    if (!Q.items.length) { $("queue").hidden = true; return; }
    $("queue").hidden = false;
    list.innerHTML = Q.items.map((it) => {
      const title = it.kind === "group" ? t("queue.group", { n: it.members.length }) : it.name;
      const acts = [];
      if (it.state === "done") acts.push(`<button type="button" data-a="view">${t("act.view")}</button>`);
      if (it.kind === "file" && ["needs", "queued", "failed", "done", "cancelled"].includes(it.state)) acts.push(`<button type="button" class="ghost" data-a="edit">${t("act.edit")}</button>`);
      if (["failed", "cancelled"].includes(it.state) && (it.kind === "group" || complete(it))) acts.push(`<button type="button" class="ghost" data-a="retry">${t("act.retry")}</button>`);
      if (it.state === "running" || it.state === "queued") acts.push(`<button type="button" class="ghost" data-a="cancel">${t("act.cancel")}</button>`);
      if (it.log.length) acts.push(`<button type="button" class="ghost" data-a="log">${t("act.log")}</button>`);
      if (it.state !== "running") acts.push(`<button type="button" class="ghost icon" data-a="remove" title="${t("act.remove")}" aria-label="${t("act.remove")}">×</button>`);
      const err = it.err ? `<div class="error-box"><b>${esc(t(`fail.${it.err.kind}`) || "")}</b>: ${esc(it.err.message)}${it.err.kind === "calibration" ? `<ul>${t("fail.tips")}</ul>` : ""}</div>` : "";
      return `<li class="qi st-${it.state}${Q.shown === it ? " shown" : ""}" data-id="${it.id}">
        <span class="dot" aria-hidden="true"></span>
        <div class="qi-main"><div class="qi-name">${esc(title)}${it.example ? ` <small class="tag">${t("src.example")}</small>` : ""}</div>
          <div class="qi-meta">${metaLine(it)}</div>${err}
          <pre class="log" ${it.showLog ? "" : "hidden"}>${esc(it.log.join("\n"))}</pre></div>
        <span class="qi-state">${esc(stateLabel(it))}</span>
        <div class="qi-acts">${acts.join("")}</div></li>`;
    }).join("");
    const cand = togetherCandidates();
    $("together").hidden = cand.length < 2;
  }
  $("queue-list").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-a]"); if (!b) return;
    const it = Q.items.find((x) => x.id === +b.closest(".qi").dataset.id); if (!it) return;
    const a = b.dataset.a;
    if (a === "view") show(it);
    else if (a === "edit") openNeeds(it);
    else if (a === "retry") { it.err = null; it.state = "queued"; renderQueue(); schedule(); }
    else if (a === "cancel") cancelItem(it);
    else if (a === "log") { it.showLog = !it.showLog; renderQueue(); }
    else if (a === "remove") { Q.items = Q.items.filter((x) => x !== it); if (Q.editing === it) closeNeeds(); if (Q.shown === it) hideResult(); renderQueue(); }
  });
  setInterval(() => { if (Q.running) { const el = document.querySelector(`.qi[data-id="${Q.running.id}"] .qi-state`); if (el) el.textContent = stateLabel(Q.running); } }, 500);
  $("clear").addEventListener("click", () => {
    if (Q.running) cancelItem(Q.running);
    Q.items = []; closeNeeds(); hideResult(); renderQueue(); status("");
  });

  // ---------------------------------------------------------------- calibration jobs
  function options() {
    const kw = ($("fwhm").value || "auto").trim().toLowerCase(), [k0, k1] = S.cfg.fwhm_range;
    if (kw !== "auto" && !(+kw >= k0 && +kw <= k1)) throw new Error(t("err.kernel", { a: k0, b: k1 }));
    const mt = +($("max-time").value || 40), mtx = S.cfg.max_time;
    if (!(mt >= 10 && mt <= mtx)) throw new Error(t("err.maxtime", { b: mtx }));
    return { max_time: mt, parity: $("parity").value, fwhm: kw === "auto" ? "auto" : +kw };
  }
  const jobParams = (it, o) => ({ utc: it.params.utc, lat: +it.params.lat, lon: +it.params.lon, elev: +(it.params.elev || 0),
                                  exposure: it.params.exposure ? +it.params.exposure : null, ...o });

  async function memoryOk(files) {
    let need = 0;
    for (const f of files) need += await estimateBytes(new Uint8Array(await f.arrayBuffer()), f.name);
    const dev = navigator.deviceMemory;
    if (need > 3.5e9) throw new Error(t("err.memory", { g: fmt(need / 1e9, 1) }));
    if (dev && need > dev * 1e9 * 0.5 && !confirm(t("err.memoryAsk", { g: fmt(need / 1e9, 1), d: dev }))) return false;
    return true;
  }

  // anonymous usage record of a finished job (usage.ts; nothing is sent from builds without an endpoint)
  function usage(it, outcome, extra = {}) {
    const files = it.kind === "group" ? it.members : [it];
    const fmts = [...new Set(files.map((m) => formatOf(m.name || "")))];
    const r2 = (v) => (Number.isFinite(+v) && v !== null ? Math.round(+v * 1000) / 1000 : null);
    let res = {};
    if (outcome === "success" && it.kind !== "group" && it.out) {
      const R = it.out.result, s = R.summary || {}, f = R.frame || {}, tm = R.timings || {};
      res = { mpx: r2((f.width * f.height) / 1e6), n_detections: f.n_detections ?? null, n_pairs: s.n_pairs ?? null,
              median_px: r2(s.median_px), rms_px: r2(s.rms_px), within_1px: r2(s.within_1px),
              detection_s: r2(tm.detection_s), calibration_s: r2(tm.calibration_s), total_s: r2(tm.total_s) };
    } else if (outcome === "success" && it.outs && it.outs.length) {
      const R0 = it.outs[0].result, tm = R0.timings || {}, f = R0.frame || {};
      const meds = it.outs.map((o) => o.result.summary?.median_px).filter(Number.isFinite).sort((a, b) => a - b);
      res = { mpx: r2((f.width * f.height) / 1e6), n_pairs: R0.joint?.n_pairs ?? null,
              median_px: meds.length ? r2(meds[Math.floor(meds.length / 2)]) : null,
              detection_s: r2(tm.detection_s), calibration_s: r2(tm.calibration_s), total_s: r2(tm.total_s) };
    } else if (it.mpx) res = { mpx: r2(it.mpx) };
    reportUsage({ mode: it.kind === "group" ? "joint" : "single", outcome, example: !!it.example, n_frames: files.length,
                  format: fmts.length === 1 ? fmts[0] : "mixed", wall_s: it.t0 ? r2((performance.now() - it.t0) / 1000) : null,
                  ...res, ...extra }, VERSION);
  }

  function schedule() {
    if (Q.running) return;
    const it = Q.items.find((x) => x.state === "queued");
    if (it) run(it);
  }

  async function run(it) {
    Q.running = it; it.err = null; it.log = []; it.t0 = performance.now(); it.state = "running";
    renderQueue();
    const finish = () => { Q.running = null; Q.cancel = null; renderQueue(); schedule(); };
    const fail = (kind, message) => {
      it.state = kind === "cancelled" ? "cancelled" : "failed"; if (kind !== "cancelled") it.err = { kind, message };
      usage(it, kind === "cancelled" ? "cancelled" : "error", kind === "cancelled" ? {} : { error_kind: kind });
      finish();
    };
    try {
      const o = options();
      const files = it.kind === "group" ? it.members.map((m) => m.file) : [it.file];
      for (const f of files) if (f.size > S.cfg.max_mb * 1e6) throw new Error(t("err.size", { b: S.cfg.max_mb }));
      if (!(await memoryOk(files))) return fail("cancelled", "");
      const log = (line) => { it.log.push(line); const pre = document.querySelector(`.qi[data-id="${it.id}"] pre.log`); if (pre) { pre.textContent = it.log.join("\n"); pre.scrollTop = 1e9; } };
      if (it.kind === "group") {
        const items = [];
        for (const m of it.members) items.push({ name: m.name, bytes: new Uint8Array(await m.file.arrayBuffer()), params: jobParams(m, o) });
        Q.cancel = startJointJob(items, { log, done: (outs) => { it.outs = outs; it.state = "done"; usage(it, "success"); finish(); autoShow(it); }, error: fail });
      } else {
        const bytes = new Uint8Array(await it.file.arrayBuffer());
        try { const px = headerPixels(bytes); it.mpx = px ? px / 1e6 : null; } catch (_) { it.mpx = null; }
        Q.cancel = startJob(it.name, bytes, jobParams(it, o), { log, done: (out) => { it.out = out; it.state = "done"; usage(it, "success"); finish(); autoShow(it); }, error: fail });
      }
    } catch (e) { fail("input", e.message); }
  }

  function cancelItem(it) {
    if (Q.running === it && Q.cancel) { Q.cancel(); Q.running = null; Q.cancel = null; it.state = "cancelled"; usage(it, "cancelled"); renderQueue(); schedule(); }
    else if (it.state === "queued") { it.state = "cancelled"; renderQueue(); }
  }

  function togetherCandidates() {
    const c = Q.items.filter((x) => x.kind === "file" && x.state !== "running" && x.state !== "reading" && complete(x));
    if (c.length < 2) return [];
    const near = (a, b) => Math.hypot((a.params.lat - b.params.lat) * 111, (a.params.lon - b.params.lon) * 111 * Math.cos(a.params.lat * DEG)) < 1;
    return c.filter((x) => near(x, c[0]));
  }
  $("together").addEventListener("click", () => {
    const c = togetherCandidates();
    if (c.length < 2) return status(t("err.together"), true);
    status("");
    const g = addItem({ kind: "group", name: "", members: c, state: "queued" });
    Q.items = Q.items.filter((x) => x !== g); Q.items.unshift(g);
    Q.auto = true; renderQueue(); schedule();
  });

  // ---------------------------------------------------------------- time and site form
  function fillTz() {
    const sel = $("tz"), v = sel.value;
    const opts = [];
    for (let h = -12; h <= 14; h += 0.5) {
      const s = h < 0 ? "−" : "+", a = Math.abs(h), lab = h === 0 ? "UTC" : `UTC${s}${String(Math.floor(a)).padStart(2, "0")}:${a % 1 ? "30" : "00"}`;
      opts.push(`<option value="${h}">${lab}</option>`);
    }
    sel.innerHTML = opts.join("");
    sel.value = v || "0";
  }
  const browserOffset = (iso) => { const d = new Date(iso.replace(" ", "T")); return Number.isNaN(+d) ? 0 : -d.getTimezoneOffset() / 60; };

  function openNeeds(it, keep) {
    Q.editing = it;
    const f = $("needs"); f.hidden = false;
    $("needs-title").textContent = t("needs.title", { name: it.name });
    const p = it.params;
    const local = p.utc && !it.src.time && it.meta.time && !it.meta.time.utc;
    $("needs-lead").textContent = local ? t("needs.found", { t: p.utc.replace("T", " ").slice(0, 19), src: srcLabel(SRC(it.meta.time.source)) }) : t("needs.lead");
    if (keep) return;
    $("utc").value = p.utc ? p.utc.replace("T", " ").slice(0, 19) : "";
    $("tz").value = local ? String(Math.round(browserOffset(p.utc) * 2) / 2) : "0";
    const site = Number.isFinite(p.lat) ? p : Q.site || {};
    $("lat").value = site.lat ?? ""; $("lon").value = site.lon ?? ""; $("elev").value = site.elev ?? 0;
    $("exposure").value = p.exposure ?? "";
    status("");
    f.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  function closeNeeds() { Q.editing = null; $("needs").hidden = true; closeDtp(); }
  $("needs-later").addEventListener("click", () => { closeNeeds(); const next = Q.items.find((x) => x.state === "needs" && x !== Q.editing); if (next) openNeeds(next); });

  $("needs").addEventListener("submit", (e) => {
    e.preventDefault();
    const it = Q.editing; if (!it) return;
    for (const id of ["utc", "lat", "lon"]) if (!$(id).value) { $(id).focus(); return status(t("err.fill"), true); }
    const tm = $("utc").value.trim().replace("Z", "").match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2}(\.\d+)?)?$/);
    if (!tm || Number.isNaN(Date.parse(`${tm[1]}T${tm[2]}Z`))) { $("utc").focus(); return status(t("err.time"), true); }
    const el = +($("elev").value || 0), [e0, e1] = S.cfg.elev_range;
    if (!(el >= e0 && el <= e1)) { $("elev").focus(); return status(t("err.elev", { a: e0, b: e1 }), true); }
    const lat = +$("lat").value, lon = +$("lon").value;
    if (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 360)) return status(t("err.latlon"), true);
    // local clock -> UTC
    const off = +$("tz").value;
    const ms = Date.parse(`${tm[1]}T${tm[2]}${tm[3] || ":00"}Z`) - off * 3600e3;
    const frac = tm[4] || "";
    const utc = new Date(ms).toISOString().slice(0, 19) + frac;
    it.params = { ...it.params, utc, lat, lon, elev: el, exposure: $("exposure").value ? +$("exposure").value : null };
    it.src = { time: "user", site: "user" };
    if ($("apply-all").checked) {
      Q.site = { lat, lon, elev: el };
      const wasLocal = it.meta.time && !it.meta.time.utc;
      for (const x of Q.items) {
        if (x === it || x.kind !== "file" || x.state === "running" || x.state === "done") continue;
        if (!Number.isFinite(x.params.lat)) { Object.assign(x.params, Q.site); x.src.site = "user"; }
        // camera-clock times of the other frames: same time zone
        if (wasLocal && !x.src.time && x.meta.time && !x.meta.time.utc) {
          const m = x.meta.time.iso.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?/);
          if (m) { x.params.utc = new Date(Date.parse(`${m[1]}Z`) - off * 3600e3).toISOString().slice(0, 19) + (m[2] || ""); x.src.time = "user"; }
        }
        if (x.state === "needs" && complete(x)) x.state = "queued";
      }
    }
    it.err = null; it.state = "queued";
    status(""); closeNeeds(); renderQueue(); Q.auto = true; schedule();
    const next = Q.items.find((x) => x.state === "needs");
    if (next) openNeeds(next);
  });

  $("geo").addEventListener("click", () => {
    if (!navigator.geolocation) return status(t("err.nogeo"), true);
    navigator.geolocation.getCurrentPosition((p) => {
      $("lat").value = p.coords.latitude.toFixed(5); $("lon").value = p.coords.longitude.toFixed(5);
      if (p.coords.altitude) $("elev").value = Math.round(p.coords.altitude);
    }, () => status(t("err.geo"), true));
  });

  // ---------------------------------------------------------------- showing a result
  /** blob URLs for the files of a job computed in this tab */
  function localSource(out) {
    S.blobs.forEach((u) => URL.revokeObjectURL(u)); S.blobs = [];
    const mk = (data, type) => { const u = URL.createObjectURL(new Blob([data], { type })); S.blobs.push(u); return u; };
    const urls = { "display.jpg": mk(out.display, "image/jpeg"), "calibration.json": mk(out.calibration, "application/json"),
                   "pairs.csv": mk(out.pairs, "text/csv") };
    return { result: async () => out.result, url: (name) => urls[name], panel: async () => out.panel, local: true };
  }
  /** Show a finished item unless the user is looking at another result. */
  function autoShow(it) { if (Q.auto || !Q.shown) { show(it); Q.auto = false; } }
  function show(it, k = 0) {
    Q.shown = it; renderQueue();
    const out = it.kind === "group" ? it.outs[k] : it.out;
    S.view = { it, k };
    const tabs = $("frame-tabs");
    tabs.hidden = it.kind !== "group";
    if (it.kind === "group") {
      tabs.innerHTML = it.outs.map((o, i) => `<button type="button" class="${i === k ? "sel" : ""}" data-k="${i}">${esc(o.result.original_name)}</button>`).join("");
    }
    loadResult(localSource(out), { log: it.log, example: it.example });
  }
  $("frame-tabs").addEventListener("click", (e) => { const b = e.target.closest("button[data-k]"); if (b && S.view) show(S.view.it, +b.dataset.k); });
  function hideResult() {
    Q.shown = null; S.R = null; S.img = null; S.view = null;
    $("viewer-wrap").hidden = true; $("results").hidden = true;
    S.charts.forEach((c) => c.dispose()); S.charts = [];
  }

  function showHeader() {
    const R = S.R, sm = R.summary, e = S.example;
    $("result-title").textContent = e ? `${e.title} — ${e.place}` : R.original_name;
    $("result-sub").textContent = t("res.sub", { t: R.frame.utc_mid.replace("T", " ").slice(0, 19), lat: fmt(R.site.lat, 4), lon: fmt(R.site.lon, 4), n: sm.n_pairs, m: fmt(sm.median_px) });
    $("ex-meta").hidden = !e;
    if (e) $("ex-meta").innerHTML = `<b>${esc(e.operator)}</b> · ${esc(e.site)} · ${esc(e.camera)}, ${esc(e.lens)} · ${esc(e.description)} `
      + `${esc(t("examples.credit"))}: <a href="${esc(e.link)}" target="_blank" rel="noopener">${esc(e.source)}</a> (${esc(e.credit)}).`;
    const j = R.joint;
    $("expiry-note").hidden = false;
    $("expiry-note").textContent = (j ? t("res.joint", { n: j.n_frames, p: j.n_pairs }) + " " : "") + t("res.local");
  }

  async function loadResult(src, s) {
    const R = await src.result();
    S.R = R; S.model = new CameraModel(R.model); S.W = R.frame.width; S.H = R.frame.height; S.example = s.example;
    const img = new Image();
    img.onload = () => {
      S.img = img;
      $("viewer-wrap").hidden = false; $("results").hidden = false;
      showHeader();
      $("log-final").textContent = (s.log || []).join("\n");
      const stem = (R.original_name || "frame").replace(/\.[^.]+(\.gz|\.fz)?$/, "");
      $("exp-cal").href = src.url("calibration.json"); $("exp-cal").download = `${stem}_calibration.json`;
      $("exp-csv").href = src.url("pairs.csv"); $("exp-csv").download = `${stem}_pairs.csv`;
      S.panel = { src, stem };
      buildLayers(); resize(); fitView(); renderTables(); renderCharts();
      $("viewer-wrap").scrollIntoView({ behavior: "smooth", block: "start" });
    };
    img.src = src.url("display.jpg");
  }

  // ---------------------------------------------------------------- viewer
  const canvas = $("canvas"), stage = $("stage");
  let raf = 0;
  const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };

  function buildLayers() {
    const n = { pairs: S.R.layers.pairs.filter((p) => p.inlier).length, detections: S.R.frame.n_detections, catalog: S.R.layers.catalog.length,
                constellations: S.R.layers.constellations.length };
    $("layer-list").innerHTML = LAYERS.map((l) => `<label class="layer"><input type="checkbox" data-l="${l.id}" ${ON[l.id] ? "checked" : ""}>`
      + `<span class="sw" style="background:${l.color}"></span>${t("L." + l.id)}${n[l.id] !== undefined ? `<small>${n[l.id]}</small>` : ""}</label>`).join("");
    $("layer-list").querySelectorAll("input").forEach((el) => el.addEventListener("change", () => { ON[el.dataset.l] = el.checked; redraw(); }));
  }
  ["bright", "contrast"].forEach((id) => $(id).addEventListener("input", redraw));
  $("vec").addEventListener("input", () => { $("vec-k").textContent = $("vec").value; if (!ON.vectors) { ON.vectors = true; $("layer-list").querySelector('[data-l="vectors"]').checked = true; } redraw(); });

  function resize() {
    const r = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
    redraw();
  }
  window.addEventListener("resize", () => { if (S.img) { resize(); } });

  function fitView() {
    const r = stage.getBoundingClientRect();
    S.fit = Math.min(r.width / S.W, r.height / S.H) * 0.98;
    S.scale = S.fit; S.ox = (r.width - S.W * S.scale) / 2; S.oy = (r.height - S.H * S.scale) / 2; redraw();
  }
  function zoomAt(f, sx, sy) {
    const r = stage.getBoundingClientRect();
    if (sx === undefined) { sx = r.width / 2; sy = r.height / 2; }
    const ns = Math.min(Math.max(S.scale * f, S.fit * 0.5), 16);
    S.ox = sx - (sx - S.ox) * (ns / S.scale); S.oy = sy - (sy - S.oy) * (ns / S.scale); S.scale = ns; redraw();
  }
  function centreOn(x, y, scale) {
    const r = stage.getBoundingClientRect();
    S.scale = Math.max(scale || S.scale, S.fit); S.ox = r.width / 2 - x * S.scale; S.oy = r.height / 2 - y * S.scale; redraw();
  }
  $("zin").addEventListener("click", () => zoomAt(1.6)); $("zout").addEventListener("click", () => zoomAt(1 / 1.6));
  $("zfit").addEventListener("click", fitView);
  $("z1").addEventListener("click", () => { const r = stage.getBoundingClientRect(); zoomAt(1 / S.scale, r.width / 2, r.height / 2); });

  /** Draw everything on ctx with the transform image px -> (x * sc + ox, y * sc + oy); u = size unit (CSS px). */
  function paint(ctx, sc, ox, oy, u, viewW, viewH, forExport) {
    const R = S.R, L = R.layers;
    const T = (x, y) => [x * sc + ox, y * sc + oy];
    const vis = (x, y, m = 40) => { const [a, b] = T(x, y); return a > -m && b > -m && a < viewW + m && b < viewH + m; };
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, viewW, viewH);
    if (ON.image) {
      ctx.save();
      const b = +$("bright").value, c = +$("contrast").value;
      if (b !== 1 || c !== 1) ctx.filter = `brightness(${b}) contrast(${c})`;
      ctx.imageSmoothingEnabled = sc * (S.W / S.img.naturalWidth) < 2.5;
      ctx.drawImage(S.img, ox, oy, S.W * sc, S.H * sc);
      ctx.restore();
    }
    const poly = (pts) => {
      let pen = false;
      for (const p of pts) {
        if (!p) { pen = false; continue; }
        const [a, b] = T(p[0], p[1]);
        if (pen) ctx.lineTo(a, b); else { ctx.moveTo(a, b); pen = true; }
      }
    };
    const text = (s, x, y, color, size, align = "center") => {
      ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.textAlign = align; ctx.textBaseline = "middle";
      ctx.lineWidth = 3 * u; ctx.strokeStyle = "rgba(0,0,0,0.75)"; ctx.strokeText(s, x, y); ctx.fillStyle = color; ctx.fillText(s, x, y);
    };
    if (ON.grid) {
      ctx.lineWidth = 1 * u;
      for (const g of L.grid.alt) {
        ctx.beginPath(); ctx.setLineDash(g.alt === 0 ? [6 * u, 4 * u] : []);
        ctx.strokeStyle = g.alt === 0 ? "rgba(244,169,72,0.8)" : g.alt % 30 === 0 ? "rgba(190,210,230,0.62)" : "rgba(160,180,200,0.32)";
        poly(g.line); ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const g of L.grid.az) {
        ctx.beginPath(); ctx.strokeStyle = g.az % 90 === 0 ? "rgba(190,210,230,0.62)" : "rgba(160,180,200,0.32)"; poly(g.line); ctx.stroke();
      }
      for (const l of L.grid.labels) { const [a, b] = T(l.x, l.y); text(l.text, a, b, "rgba(210,225,240,0.9)", 11 * u); }
    }
    if (ON.constellations) {
      ctx.strokeStyle = "rgba(255,159,28,0.55)"; ctx.lineWidth = 1.1 * u; ctx.beginPath();
      for (const c of L.constellations) for (const ln of c.lines) poly(ln);
      ctx.stroke();
    }
    if (ON.constnames) for (const c of L.constellations) if (c.label) { const [a, b] = T(c.label[0], c.label[1]); text(CONST_NAMES[c.abbr] || c.abbr, a, b, "rgba(255,196,119,0.95)", 12 * u); }
    if (ON.detections) {
      const d = L.detections; ctx.strokeStyle = "rgba(34,211,238,0.75)"; ctx.lineWidth = 1 * u; ctx.beginPath();
      const rr = Math.max(2.5 * u, 3 * sc);
      for (let i = 0; i < d.x.length; i++) { if (!vis(d.x[i], d.y[i])) continue; const [a, b] = T(d.x[i], d.y[i]); ctx.moveTo(a + rr, b); ctx.arc(a, b, rr, 0, 2 * Math.PI); }
      ctx.stroke();
    }
    if (ON.catalog) {
      ctx.strokeStyle = "rgba(74,222,128,0.85)"; ctx.lineWidth = 1.1 * u; ctx.beginPath();
      for (const s of L.catalog) {
        if (!vis(s.x, s.y)) continue;
        const [a, b] = T(s.x, s.y), h = Math.max(2.5, 7 - s.mag) * u;
        ctx.moveTo(a - h, b); ctx.lineTo(a - h * 0.35, b); ctx.moveTo(a + h * 0.35, b); ctx.lineTo(a + h, b);
        ctx.moveTo(a, b - h); ctx.lineTo(a, b - h * 0.35); ctx.moveTo(a, b + h * 0.35); ctx.lineTo(a, b + h);
      }
      ctx.stroke();
    }
    if (ON.pairs) {
      ctx.strokeStyle = "rgba(77,163,255,0.85)"; ctx.lineWidth = 1.3 * u; ctx.beginPath();
      const rr = Math.max((viewW < 700 ? 2.5 : 5) * u, 4 * sc);
      for (const p of L.pairs) { if (!p.inlier || !vis(p.x, p.y)) continue; const [a, b] = T(p.x, p.y); ctx.moveTo(a + rr, b); ctx.arc(a, b, rr, 0, 2 * Math.PI); }
      ctx.stroke();
    }
    if (ON.vectors) {
      const k = +$("vec").value; ctx.strokeStyle = "rgba(255,107,214,0.9)"; ctx.lineWidth = 1.2 * u; ctx.beginPath();
      for (const p of L.pairs) {
        if (!p.inlier || !vis(p.xp, p.yp)) continue;
        const [a, b] = T(p.xp, p.yp), ex = a + p.dx * k * sc, ey = b + p.dy * k * sc;
        ctx.moveTo(a, b); ctx.lineTo(ex, ey);
        const ang = Math.atan2(ey - b, ex - a), h = 4 * u;
        if (Math.hypot(ex - a, ey - b) > 2 * h) { ctx.moveTo(ex, ey); ctx.lineTo(ex - h * Math.cos(ang - 0.5), ey - h * Math.sin(ang - 0.5)); ctx.moveTo(ex, ey); ctx.lineTo(ex - h * Math.cos(ang + 0.5), ey - h * Math.sin(ang + 0.5)); }
      }
      ctx.stroke();
    }
    if (ON.names) {
      const lim = sc > S.fit * 2.5 ? 3.5 : sc > S.fit * 1.4 ? 2.5 : 1.8;
      for (const s of L.catalog) {
        if (!s.name || s.mag > lim || !vis(s.x, s.y)) continue;
        const [a, b] = T(s.x, s.y); text(s.name, a + 7 * u, b - 7 * u, "rgba(255,224,138,0.95)", 11 * u, "left");
      }
    }
    if (ON.cardinal) for (const c of L.cardinal) {
      const [a, b] = T(c.x, c.y); text(lang() === "es" ? c.text.replace("W", "O") : c.text, a, b, c.text.length === 1 ? "#f4a948" : "rgba(244,169,72,0.7)", (c.text.length === 1 ? 16 : 11) * u);
    }
    if (ON.markers) {
      const [zx, zy] = T(...R.markers.zenith), [cx, cy] = T(...R.markers.centre);
      ctx.strokeStyle = "#ff5c5c"; ctx.lineWidth = 1.6 * u; ctx.beginPath();
      ctx.moveTo(zx - 8 * u, zy); ctx.lineTo(zx + 8 * u, zy); ctx.moveTo(zx, zy - 8 * u); ctx.lineTo(zx, zy + 8 * u); ctx.stroke();
      text(t("v.zenith"), zx + 10 * u, zy - 10 * u, "#ff8a8a", 11 * u, "left");
      ctx.beginPath(); ctx.arc(cx, cy, 6 * u, 0, 2 * Math.PI); ctx.stroke();
      text(t("v.centre"), cx + 10 * u, cy + 12 * u, "#ff8a8a", 11 * u, "left");
    }
    if (S.focus && !forExport) {
      const [a, b] = T(S.focus[0], S.focus[1]);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.arc(a, b, 14 * u, 0, 2 * Math.PI); ctx.stroke();
    }
  }

  function draw() {
    if (!S.img) return;
    const dpr = window.devicePixelRatio || 1, ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, S.scale, S.ox, S.oy, 1, canvas.width / dpr, canvas.height / dpr, false);
  }

  // pointer interaction: pan, pinch, hover
  const toImg = (e) => { const r = canvas.getBoundingClientRect(); const sx = e.clientX - r.left, sy = e.clientY - r.top; return [sx, sy, (sx - S.ox) / S.scale, (sy - S.oy) / S.scale]; };
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const [sx, sy] = toImg(e); zoomAt(Math.exp(-e.deltaY * 0.0015), sx, sy); }, { passive: false });
  canvas.addEventListener("dblclick", (e) => { const [sx, sy] = toImg(e); zoomAt(2, sx, sy); });
  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId); S.pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (S.pointers.size === 2) { const [p, q] = [...S.pointers.values()]; S.pinch = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), s: S.scale }; }
    canvas.classList.add("dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    const prev = S.pointers.get(e.pointerId);
    if (prev) {
      if (S.pointers.size === 2 && S.pinch) {
        S.pointers.set(e.pointerId, [e.clientX, e.clientY]);
        const [p, q] = [...S.pointers.values()], r = canvas.getBoundingClientRect();
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        zoomAt((S.pinch.s * d / S.pinch.d) / S.scale, (p[0] + q[0]) / 2 - r.left, (p[1] + q[1]) / 2 - r.top);
      } else { S.ox += e.clientX - prev[0]; S.oy += e.clientY - prev[1]; S.pointers.set(e.pointerId, [e.clientX, e.clientY]); redraw(); }
    }
    hover(e);
  });
  const up = (e) => { S.pointers.delete(e.pointerId); if (S.pointers.size < 2) S.pinch = null; if (!S.pointers.size) canvas.classList.remove("dragging"); };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("pointerleave", () => { $("tip").hidden = true; });

  function hover(e) {
    if (!S.R) return;
    const [sx, sy, x, y] = toImg(e);
    if (x < 0 || y < 0 || x >= S.W || y >= S.H) { $("readout").textContent = t("v.outside"); $("tip").hidden = true; return; }
    const [[alt, az], zd] = S.model.unproject(x, y);
    $("readout").textContent = `x ${x.toFixed(1)}  y ${y.toFixed(1)}   alt ${alt.toFixed(2)}°  az ${az.toFixed(2)}°`;
    let best = null, bd = 12;
    for (const p of S.R.layers.pairs) { const d = Math.hypot(p.x * S.scale + S.ox - sx, p.y * S.scale + S.oy - sy); if (d < bd) { bd = d; best = { pair: p }; } }
    if (!best) for (const s of S.R.layers.catalog) { const d = Math.hypot(s.x * S.scale + S.ox - sx, s.y * S.scale + S.oy - sy); if (d < bd) { bd = d; best = { star: s }; } }
    const tip = $("tip");
    if (!best) { tip.hidden = true; return; }
    if (best.pair) {
      const p = best.pair;
      tip.innerHTML = `<b>${esc(p.name || "HIP " + p.hip)}</b>${p.name ? ` · HIP ${p.hip}` : ""}<br>mag ${fmt(p.mag, 2)} · alt ${fmt(p.alt)}° · az ${fmt(p.az)}°<br>`
        + `${t("v.residual")} ${fmt(p.res)} px (Δx ${fmt(p.dx)}, Δy ${fmt(p.dy)})${p.inlier ? "" : `<br><i>${t("v.rejected")}</i>`}`;
    } else {
      const s = best.star;
      tip.innerHTML = `<b>${esc(s.name || "HIP " + s.hip)}</b>${s.name ? ` · HIP ${s.hip}` : ""}<br>mag ${fmt(s.mag, 2)} · alt ${fmt(s.alt)}° · az ${fmt(s.az)}°<br><i>${t("v.notmatched")}</i>`;
    }
    tip.hidden = false;
    const r = stage.getBoundingClientRect();
    tip.style.left = Math.min(sx + 14, r.width - 270) + "px"; tip.style.top = Math.min(sy + 14, r.height - 90) + "px";
  }

  // exports
  $("exp-png").addEventListener("click", () => {
    const k = S.img.naturalWidth / S.W, w = S.img.naturalWidth, h = S.img.naturalHeight;
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    paint(c.getContext("2d"), k, 0, 0, Math.max(1, w / 1400), w, h, true);
    c.toBlob((b) => download(b, stem() + "_layers.png"), "image/png");
  });
  $("exp-panel").addEventListener("click", async (ev) => {
    ev.preventDefault();
    if (!S.panel) return;
    const label = $("exp-panel").textContent;
    $("exp-panel").textContent = t("v.drawing");
    try { download(await svgToPng(await S.panel.src.panel()), `${S.panel.stem}_panel.png`); }
    catch (err) { status(err.message, true); }
    finally { $("exp-panel").textContent = label; }
  });

  $("exp-all").addEventListener("click", () => {
    const out = { ...S.R }; delete out.layers;
    out.pairs = S.R.layers.pairs; out.software = "ascal " + S.cfg.version;
    download(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }), stem() + "_results.json");
  });
  const stem = () => (S.R.original_name || "frame").replace(/\.[^.]+$/, "");
  function download(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }

  // ---------------------------------------------------------------- tables
  function renderTables() {
    const R = S.R, sm = R.summary, m = R.model, d = m.derived || {}, c = R.cascade || {}, a = c.accepted || {}, fr = R.frame;
    const scale = d.plate_scale_axis_arcmin_per_px;
    $("kpis").innerHTML = [
      [sm.n_pairs, t("k.stars")], [fmt(sm.median_px) + " px", t("k.median", { a: fmt(sm.median_px * scale, 1) })],
      [fmt(sm.rms_px) + " px", t("k.rms")], [Math.round(100 * sm.within_1px) + " %", t("k.within")],
      [fmt(d.total_tilt_deg, 2) + "°", t("k.tilt")], [fmt(R.timings.total_s, 1) + " s", t("k.time")],
    ].map(([v, l]) => `<div class="kpi"><b>${v}</b><span>${l}</span></div>`).join("");

    const row = (k, v, note) => `<tr><th>${k}</th><td class="num">${v}</td><td><small>${note || ""}</small></td></tr>`;
    const prior = { "-0.03,0": t("prior.equisolid"), "0.04,0": t("prior.stereographic"), "0,0": t("prior.equidistant") }[(a.first_prior || []).join(",")] || (a.first_prior || []).join(", ");
    const disc = a.disc ? t(`disc.${String(a.disc).replace(/\d+$/, "")}`) : "—";
    const par = a.parity ? t(`par.${a.parity}`) : "";
    const tables = [
      [t("t.model"), [
        row(t("r.centre"), `${fmt(m.cx, 2)}, ${fmt(m.cy, 2)}`, m.mirror ? t("r.centreMirror") : t("r.centreNote")),
        row(t("r.f"), fmt(m.f, 2), t("r.fNote", { a: fmt(d.focal_length_px_per_deg, 3) })),
        row("k₃", m.k && m.k.length ? m.k[0].toFixed(5) : "—", "r = f (θ + k₃θ³ + k₅θ⁵)"),
        row("k₅", m.k && m.k.length > 1 ? m.k[1].toFixed(5) : "—", ""),
        row(t("r.psi"), fmt(m.psi, 3), t("r.psiNote")),
        row(t("r.tau"), `${fmt(m.tau_x, 3)}, ${fmt(m.tau_y, 3)}`, "°"),
        row(t("r.tilt"), fmt(d.total_tilt_deg, 3), t("r.tiltNote")),
        row(t("r.dec"), m.p ? `${m.p[0].toExponential(2)}, ${m.p[1].toExponential(2)}` : "—", m.p ? "" : t("r.notFitted")),
        row(t("r.mirror"), m.mirror ? t("r.yes") : t("r.no"), ""),
        row(t("r.zenith"), d.zenith_pixel ? `${fmt(d.zenith_pixel[0], 1)}, ${fmt(d.zenith_pixel[1], 1)}` : "—", ""),
        row(t("r.horizon"), fmt(d.horizon_radius_px, 1), t("r.horizonNote")),
        row(t("r.scale"), `${fmt(scale, 3)} / ${fmt(d.plate_scale_horizon_arcmin_per_px, 3)}`, t("r.scaleNote")),
      ]],
      [t("t.quality"), [
        row(t("r.matched"), sm.n_pairs, t("r.matchedNote", { a: sm.n_candidates ?? "—", b: fr.n_detections })),
        row(t("r.median"), fmt(sm.median_px, 3), t("r.medianNote", { a: fmt(sm.median_px * scale * 60, 0) })),
        row(t("r.rms"), fmt(sm.rms_px, 3), "px"),
        row(t("r.p90"), fmt(sm.p90_px, 3), "px"),
        row(t("r.within"), Math.round(100 * sm.within_1px) + " %", ""),
        ...(sm.bands || []).filter((b) => b.n && b.band !== "all").map((b) =>
          row(t("r.band", { a: b.band }), `${fmt(b.median, 2)} px`, t("r.bandNote", { a: b.n, b: fmt(b.p90, 2) }))),
      ]],
      [t("t.frame"), [
        row(t("r.image"), `${fr.width} × ${fr.height}`, "px"),
        row(t("r.mid"), fr.utc_mid.replace("T", " ").replace("Z", "").slice(0, 19), t("r.midNote", { a: fmt(fr.exposure_s, 1) })),
        row(t("r.site"), `${fmt(R.site.lat, 5)}, ${fmt(R.site.lon, 5)}`, `° N, ° E · ${fmt(R.site.elev, 0)} m`),
        ...(R.joint ? [row(t("r.frames"), R.joint.n_frames, esc(R.joint.frames.join(", ")))] : []),
        row(t("r.detections"), fr.n_detections, t("r.detNote", { a: fmt(fr.fwhm_measured, 2), b: fmt(fr.fwhm_kernel, 1) })),
        row(t("r.disc"), fr.disc ? `${fr.disc[0]}, ${fr.disc[1]}; r ${fr.disc[2]}` : "—", "px"),
        row(t("r.hyp"), esc(disc), t("r.hypNote", { a: par, b: prior, c: a.detection ? t("r.hypDet", { a: ["", "1.5", "2"][a.detection] }) : "" })),
        row(t("r.margin"), a.margin ? "×" + fmt(a.margin, 1) : "—", t("r.marginNote")),
        row(t("r.smooth"), fr.presmooth_sigma ? `σ ${fmt(fr.presmooth_sigma, 2)} px` : t("r.no"), t("r.smoothNote")),
        row(t("r.tiles"), fr.tiles && fr.tiles > 1 ? `${fr.tiles} × ${fr.tiles}` : t("r.no"), t("r.tilesNote")),
        row(t("r.time"), `${fmt(R.timings.total_s, 1)} s`, t("r.timeNote", { a: fmt(R.timings.detection_s, 1), b: fmt(R.timings.calibration_s, 1) })),
        row(t("r.refraction"), t("r.applied"), t("r.refractionNote")),
      ]],
    ];
    $("tables").innerHTML = tables.map(([h, rows]) => `<div class="table-card"><h3>${h}</h3><table>${rows.join("")}</table></div>`).join("");
  }

  // ---------------------------------------------------------------- charts
  const AX = { axisLine: { lineStyle: { color: "#555c66" } }, splitLine: { lineStyle: { color: "rgba(255,255,255,0.07)" } },
               axisLabel: { color: "#aab0ba" }, nameTextStyle: { color: "#aab0ba" }, nameLocation: "middle" };
  const BASE = () => ({ backgroundColor: "transparent", textStyle: { color: "#d6d9de", fontFamily: "system-ui, sans-serif" },
                 grid: { left: 62, right: 22, top: 48, bottom: 52 },
                 legend: { type: "scroll", top: 2, left: 4, right: 118, itemGap: 12, textStyle: { color: "#c6cad1", fontSize: 11 },
                           pageIconColor: "#f4a948", pageTextStyle: { color: "#aab0ba" } },
                 toolbox: { right: 4, top: 0, itemSize: 14, itemGap: 8, feature: { dataZoom: { title: { zoom: "zoom", back: "reset" } }, restore: { title: "restore" }, saveAsImage: { title: "save", backgroundColor: "#161b22" } }, iconStyle: { borderColor: "#8b8d97" } },
                 dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none" }, { type: "inside", yAxisIndex: 0, filterMode: "none" }],
                 animation: false });
  const starTip = (p) => `<b>${esc(p.name || "HIP " + p.hip)}</b><br>mag ${fmt(p.mag)} · alt ${fmt(p.alt)}° · az ${fmt(p.az)}°<br>${t("v.residual")} ${fmt(p.res)} px`;

  function chart(title, note, option, onClick) {
    const card = document.createElement("div"); card.className = "chart-card";
    card.innerHTML = `<h3>${title}</h3><p>${note}</p><div class="chart"></div>`;
    $("charts").appendChild(card);
    const ch = echarts.init(card.querySelector(".chart"), null, { renderer: "canvas" });
    ch.setOption(Object.assign(BASE(), option));
    if (onClick) ch.on("click", onClick);
    S.charts.push(ch);
    if (window.ResizeObserver) new ResizeObserver(() => ch.resize()).observe(card.querySelector(".chart"));
  }
  const focusPair = (p) => { if (!p) return; S.focus = [p.x, p.y]; centreOn(p.x, p.y, Math.max(S.fit * 6, 1)); $("viewer-wrap").scrollIntoView({ behavior: "smooth" }); };
  const clickPair = (e) => focusPair(e.data && e.data.p);

  function renderCharts() {
    if (!window.echarts) { $("charts").innerHTML = `<p class="muted">${t("c.nolib")}</p>`; return; }
    $("charts").innerHTML = ""; S.charts.forEach((c) => c.dispose()); S.charts = [];
    const R = S.R, P = R.layers.pairs, inl = P.filter((p) => p.inlier), out = P.filter((p) => !p.inlier), C = R.curves, m = R.model;
    const pt = (p, x, y) => ({ value: [x, y], p });
    const tipItem = { trigger: "item", formatter: (e) => (e.data && e.data.p ? starTip(e.data.p) : `${e.seriesName}: ${e.value.map((v) => fmt(v, 2)).join(", ")}`) };
    const curve = (name, ys, color, dash, main) => ({ name, type: "line", showSymbol: false, data: C.theta_deg.map((th, i) => (ys[i] == null ? null : [ys[i], 90 - th])).filter(Boolean),
      lineStyle: { color, width: main ? 2 : 1.2, type: dash ? "dashed" : "solid" }, itemStyle: { color }, z: main ? 5 : 2, tooltip: { show: false } });
    const rmax = m.derived.horizon_radius_px * 1.08;

    chart(t("c.proj"), t("c.projNote"), {
      tooltip: tipItem,
      xAxis: { ...AX, type: "value", name: t("c.projX"), nameGap: 30, min: 0, max: Math.ceil(rmax / 100) * 100 },
      yAxis: { ...AX, type: "value", name: t("c.projY"), nameGap: 40, min: 0, max: 90 },
      series: [
        { name: t("s.matched"), type: "scatter", symbolSize: 4, data: inl.map((p) => pt(p, p.r, p.alt_cam)), itemStyle: { color: "#4da3ff", opacity: 0.6 }, z: 3 },
        curve(t("s.model"), C.model, "#ff6b4a", false, true), curve(t("prior.equidistant"), C.equidistant, "#9aa3ad", true), curve("equisolid", C.equisolid, "#6ee7b7", true),
        curve("stereographic", C.stereographic, "#c4b5fd", true),
      ] }, clickPair);

    const bands = (R.summary.bands || []).filter((b) => b.n && b.band !== "all");
    const bandMid = bands.map((b) => { const [lo, hi] = b.band.split("-").map(Number); return [(lo + hi) / 2, b.median]; });
    const top = Math.max(2.5, percentile(inl.map((p) => p.res), 98) * 1.25);
    chart(t("c.resAlt"), t("c.resAltNote"), {
      tooltip: tipItem,
      xAxis: { ...AX, type: "value", name: t("c.alt"), nameGap: 30, min: 0, max: 90 },
      yAxis: { ...AX, type: "value", name: t("c.res"), nameGap: 40, min: 0, max: +top.toFixed(1) },
      series: [
        { name: t("s.matched2"), type: "scatter", symbolSize: 4, data: inl.map((p) => pt(p, p.alt, p.res)), itemStyle: { color: "#4da3ff", opacity: 0.65 } },
        { name: t("s.rejected"), type: "scatter", symbol: "diamond", symbolSize: 6, data: out.map((p) => pt(p, p.alt, Math.min(p.res, top))), itemStyle: { color: "#f87171", opacity: 0.8 } },
        { name: t("s.bandMedian"), type: "line", data: bandMid, lineStyle: { color: "#f4a948", width: 2 }, itemStyle: { color: "#f4a948" }, symbolSize: 7,
          tooltip: { formatter: (e) => `${fmt(e.value[1])} px @ ${e.value[0]}°` } },
      ] }, clickPair);

    const k = 100;
    chart(t("c.vec"), t("c.vecNote", { k }), {
      tooltip: tipItem, grid: { left: 62, right: 70, top: 48, bottom: 52 },
      xAxis: { ...AX, type: "value", name: "x (px)", nameGap: 30, min: 0, max: R.frame.width },
      yAxis: { ...AX, type: "value", name: "y (px)", nameGap: 44, min: 0, max: R.frame.height, inverse: true },
      visualMap: { type: "continuous", min: 0, max: +top.toFixed(1), dimension: 2, seriesIndex: [1], right: 4, top: 50, itemHeight: 140, calculable: false,
                   inRange: { color: RAMP }, textStyle: { color: "#aab0ba" }, text: ["px", ""] },
      series: [
        { name: t("v.residual"), type: "lines", coordinateSystem: "cartesian2d", polyline: false, silent: true, symbol: ["none", "arrow"], symbolSize: 6,
          data: inl.map((p) => ({ coords: [[p.xp, p.yp], [p.xp + p.dx * k, p.yp + p.dy * k]], lineStyle: { color: ramp(p.res / top) } })), lineStyle: { width: 1.3, opacity: 0.95 } },
        { name: t("c.stars"), type: "scatter", symbolSize: 3, data: inl.map((p) => ({ value: [p.xp, p.yp, p.res], p })) },
      ] }, clickPair);

    const bins = []; const bw = 0.1, nb = Math.ceil(top / bw);
    for (let i = 0; i < nb; i++) bins.push([+(i * bw + bw / 2).toFixed(2), 0]);
    inl.forEach((p) => { const i = Math.min(nb - 1, Math.floor(p.res / bw)); bins[i][1]++; });
    chart(t("c.hist"), t("c.histNote", { a: bw }), {
      tooltip: { trigger: "axis", formatter: (e) => `${fmt(e[0].value[0] - bw / 2, 1)}–${fmt(e[0].value[0] + bw / 2, 1)} px: ${e[0].value[1]} ${t("c.stars")}` },
      xAxis: { ...AX, type: "value", name: t("c.res"), nameGap: 30, min: 0, max: +top.toFixed(1) },
      yAxis: { ...AX, type: "value", name: t("c.stars"), nameGap: 40 },
      series: [{ name: t("c.stars"), type: "bar", data: bins, barWidth: "90%", itemStyle: { color: "#4da3ff" },
                 markLine: { silent: true, symbol: "none", lineStyle: { color: "#f4a948", type: "dashed" }, label: { color: "#f4a948", formatter: `${fmt(R.summary.median_px)} px` },
                             data: [{ xAxis: R.summary.median_px }] } }] });

    chart(t("c.comp"), t("c.compNote"), {
      tooltip: tipItem,
      xAxis: { ...AX, type: "value", name: "Δx (px)", nameGap: 30, min: -2.5, max: 2.5 },
      yAxis: { ...AX, type: "value", name: "Δy (px)", nameGap: 40, min: -2.5, max: 2.5 },
      series: [
        { name: t("s.matched2"), type: "scatter", symbolSize: 4, data: inl.map((p) => pt(p, p.dx, p.dy)), itemStyle: { color: "#4da3ff", opacity: 0.6 } },
        { name: "1 px", type: "line", showSymbol: false, silent: true, data: Array.from({ length: 73 }, (_, i) => [Math.cos(i * 5 * DEG), Math.sin(i * 5 * DEG)]), lineStyle: { color: "#f4a948", type: "dashed" }, tooltip: { show: false } },
      ] }, clickPair);

    chart(t("c.mag"), t("c.magNote"), {
      tooltip: tipItem,
      xAxis: { ...AX, type: "value", name: t("c.magX"), nameGap: 30, scale: true },
      yAxis: { ...AX, type: "value", name: t("c.res"), nameGap: 40, min: 0, max: +top.toFixed(1) },
      series: [{ name: t("s.matched2"), type: "scatter", symbolSize: 4, data: inl.map((p) => pt(p, p.mag, p.res)), itemStyle: { color: "#4da3ff", opacity: 0.65 } }] }, clickPair);

    chart(t("c.scale"), t("c.scaleNote"), {
      tooltip: { trigger: "axis", valueFormatter: (v) => fmt(v, 3) + "′/px" },
      xAxis: { ...AX, type: "value", name: t("c.scaleX"), nameGap: 30, min: 0, max: 95 },
      yAxis: { ...AX, type: "value", name: t("c.scaleY"), nameGap: 40, scale: true },
      series: [
        { name: t("s.radial"), type: "line", showSymbol: false, data: C.theta_deg.map((th, i) => [th, C.scale_radial[i]]), lineStyle: { color: "#ff6b4a", width: 2 }, itemStyle: { color: "#ff6b4a" } },
        { name: t("s.tangential"), type: "line", showSymbol: false, data: C.theta_deg.map((th, i) => [th, C.scale_tangential[i]]), lineStyle: { color: "#4da3ff", width: 2 }, itemStyle: { color: "#4da3ff" } },
      ] });

    chart(t("c.bands"), t("c.bandsNote"), {
      tooltip: { trigger: "axis", formatter: (e) => { const b = bands[e[0].dataIndex]; return `${b.band}°: ${b.n} ${t("c.stars")}<br>median ${fmt(b.median)} px · p90 ${fmt(b.p90)} px · ${Math.round(100 * b.within_1px)} % < 1 px`; } },
      xAxis: { ...AX, type: "category", name: t("c.bandsX"), nameGap: 30, data: bands.map((b) => b.band) },
      yAxis: { ...AX, type: "value", name: t("c.res"), nameGap: 40 },
      dataZoom: [],
      series: [
        { name: "median", type: "bar", data: bands.map((b) => b.median), itemStyle: { color: "#4da3ff" } },
        { name: "p90", type: "bar", data: bands.map((b) => b.p90), itemStyle: { color: "#f4a948" } },
      ] });
    requestAnimationFrame(() => S.charts.forEach((c) => c.resize()));
  }

  const RAMP = ["#2563eb", "#22d3ee", "#facc15", "#f43f5e"];
  function ramp(x) {
    x = Math.max(0, Math.min(1, x)) * (RAMP.length - 1);
    const i = Math.min(RAMP.length - 2, Math.floor(x)), f = x - i;
    const c = (h) => [1, 3, 5].map((j) => parseInt(h.slice(j, j + 2), 16));
    const a = c(RAMP[i]), b = c(RAMP[i + 1]);
    return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * f)).join(",")})`;
  }

  function percentile(a, q) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))]; }

  // ---------------------------------------------------------------- date-time picker
  const DTP = { open: false, y: 0, m: 0, sel: null, hh: 0, mm: 0, ss: 0 };
  const pad = (n) => String(n).padStart(2, "0");
  const monthNames = () => Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(lang(), { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, i, 1))));
  const dayNames = () => Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(lang(), { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 1 + i))).slice(0, 2));

  function readField() {
    const m = $("utc").value.trim().replace("Z", "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3], hh: +(m[4] || 0), mm: +(m[5] || 0), ss: +(m[6] || 0) };
    const n = new Date();
    return { y: n.getUTCFullYear(), m: n.getUTCMonth(), d: n.getUTCDate(), hh: 0, mm: 0, ss: 0, empty: true };
  }
  function writeField() {
    if (!DTP.sel) return;
    const keep = $("utc").value.match(/(:\d{2})(\.\d+)/);       // keep fractional seconds typed by hand
    $("utc").value = `${DTP.sel.y}-${pad(DTP.sel.m + 1)}-${pad(DTP.sel.d)} ${pad(DTP.hh)}:${pad(DTP.mm)}:${pad(DTP.ss)}`
      + (keep && +keep[1].slice(1) === DTP.ss ? keep[2] : "");
  }
  function dial(id, label, max) {
    return `<div class="dial"><button type="button" data-d="${id}" data-s="1" aria-label="${label} +">▲</button>`
      + `<input type="text" inputmode="numeric" maxlength="2" id="dtp-${id}" aria-label="${label}" value="${pad(DTP[id])}" data-max="${max}">`
      + `<button type="button" data-d="${id}" data-s="-1" aria-label="${label} −">▼</button><small>${label}</small></div>`;
  }
  function renderDtp() {
    const el = $("dtp"), first = new Date(Date.UTC(DTP.y, DTP.m, 1)), start = (first.getUTCDay() + 6) % 7;
    const today = new Date(), cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(Date.UTC(DTP.y, DTP.m, 1 - start + i));
      const cls = [d.getUTCMonth() !== DTP.m ? "other" : "",
        DTP.sel && d.getUTCFullYear() === DTP.sel.y && d.getUTCMonth() === DTP.sel.m && d.getUTCDate() === DTP.sel.d ? "sel" : "",
        d.toISOString().slice(0, 10) === today.toISOString().slice(0, 10) ? "today" : ""].join(" ");
      cells.push(`<button type="button" class="${cls}" data-ymd="${d.toISOString().slice(0, 10)}">${d.getUTCDate()}</button>`);
    }
    el.innerHTML = `<div class="dtp-head"><button type="button" data-nav="-1">‹</button>
        <select id="dtp-month">${monthNames().map((n, i) => `<option value="${i}" ${i === DTP.m ? "selected" : ""}>${n}</option>`).join("")}</select>
        <input type="number" id="dtp-year" min="1990" max="2100" value="${DTP.y}">
        <button type="button" data-nav="1">›</button></div>
      <div class="dtp-grid">${dayNames().map((d) => `<span class="dow">${d}</span>`).join("")}${cells.join("")}</div>
      <div class="dtp-time">${dial("hh", "h", 23)}<span class="sep">:</span>${dial("mm", "min", 59)}<span class="sep">:</span>${dial("ss", "s", 59)}</div>
      <div class="dtp-foot"><button type="button" id="dtp-now">${t("dtp.now")}</button><button type="button" id="dtp-done" class="primary">${t("dtp.done")}</button></div>`;
  }
  function openDtp() {
    const f = readField();
    Object.assign(DTP, { open: true, y: f.y, m: f.m, hh: f.hh, mm: f.mm, ss: f.ss, sel: f.empty ? null : { y: f.y, m: f.m, d: f.d } });
    renderDtp(); $("dtp").hidden = false;
  }
  function closeDtp() { DTP.open = false; $("dtp").hidden = true; }
  function setDial(id, v) {
    const max = id === "hh" ? 23 : 59;
    DTP[id] = ((Math.round(v) % (max + 1)) + max + 1) % (max + 1);
    const inp = $("dtp-" + id); if (inp) inp.value = pad(DTP[id]);
    if (!DTP.sel) DTP.sel = { y: DTP.y, m: DTP.m, d: 1 };
    writeField();
  }
  $("dt-open").addEventListener("click", () => (DTP.open ? closeDtp() : openDtp()));
  $("dtp").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.nav) { DTP.m += +b.dataset.nav; if (DTP.m < 0) { DTP.m = 11; DTP.y--; } if (DTP.m > 11) { DTP.m = 0; DTP.y++; } renderDtp(); }
    else if (b.dataset.ymd) { const [y, m, d] = b.dataset.ymd.split("-").map(Number); DTP.sel = { y, m: m - 1, d }; DTP.y = y; DTP.m = m - 1; writeField(); renderDtp(); }
    else if (b.dataset.d) setDial(b.dataset.d, DTP[b.dataset.d] + +b.dataset.s);
    else if (b.id === "dtp-now") { const n = new Date(); DTP.sel = { y: n.getUTCFullYear(), m: n.getUTCMonth(), d: n.getUTCDate() }; DTP.y = DTP.sel.y; DTP.m = DTP.sel.m; DTP.hh = n.getUTCHours(); DTP.mm = n.getUTCMinutes(); DTP.ss = n.getUTCSeconds(); $("tz").value = "0"; writeField(); renderDtp(); }
    else if (b.id === "dtp-done") closeDtp();
  });
  $("dtp").addEventListener("change", (e) => {
    if (e.target.id === "dtp-month") { DTP.m = +e.target.value; renderDtp(); }
    if (e.target.id === "dtp-year") { DTP.y = Math.max(1990, Math.min(2100, +e.target.value || DTP.y)); renderDtp(); }
  });
  $("dtp").addEventListener("input", (e) => {
    const id = e.target.id && e.target.id.startsWith("dtp-") ? e.target.id.slice(4) : null;
    if (["hh", "mm", "ss"].includes(id) && /^\d{1,2}$/.test(e.target.value)) {
      const v = +e.target.value, max = +e.target.dataset.max;
      if (v <= max) { DTP[id] = v; if (!DTP.sel) DTP.sel = { y: DTP.y, m: DTP.m, d: 1 }; writeField(); }
    }
  });
  $("dtp").addEventListener("wheel", (e) => {
    const inp = e.target.closest(".dial")?.querySelector("input"); if (!inp) return;
    e.preventDefault(); setDial(inp.id.slice(4), DTP[inp.id.slice(4)] + (e.deltaY < 0 ? 1 : -1));
  }, { passive: false });
  $("dtp").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeDtp(); $("dt-open").focus(); }
    const id = e.target.id && e.target.id.slice(4);
    if (["hh", "mm", "ss"].includes(id) && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); setDial(id, DTP[id] + (e.key === "ArrowUp" ? 1 : -1)); }
  });
  document.addEventListener("pointerdown", (e) => { if (DTP.open && !e.target.closest(".dt-field")) closeDtp(); });
  $("utc").addEventListener("input", () => { if (DTP.open) openDtp(); });

  init();
})();
