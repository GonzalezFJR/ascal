/**
 * The four-panel summary of a calibration (ascal.plots.calibration_panel) as an SVG document: (a) the frame as
 * recorded; (b) matched stars with the altitude circles (0, 30, 60 deg), the N-S and E-W lines and the constellation
 * figures; (c) altitude in the camera frame against distance to the optical centre (model, equidistant projection
 * of the same focal length, matched stars); (d) residual against altitude. Same layout and content as the
 * matplotlib figure, not pixel-identical. The frame is embedded as an image URL (a PNG data URL of displayImage).
 */
import type { CalibrationResult, Site } from "./calibration.ts";
import { median, percentile } from "./numeric/pymath.ts";
import { percentileF32 } from "./numeric/stats.ts";
import { constellationLines, radecPolylineAltaz } from "./result.ts";

const BLUE = "#0072B2";

/**
 * plots._display_image: every step-th pixel (step so that the long side is at most maxSide), stretched between the
 * 1st and 99.7th percentiles with a 0.6 gamma; 8-bit grey.
 */
export function displayImage(
  gray: Float32Array,
  width: number,
  height: number,
  maxSide = 1600,
): { data: Uint8Array; width: number; height: number } {
  const step = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const w = Math.ceil(width / step);
  const h = Math.ceil(height / step);
  const small = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) small[y * w + x] = gray[y * step * width + x * step];
  const [lo, hi] = percentileF32(small, [1.0, 99.7]);
  const den = Math.max(hi - lo, 1e-6);
  const data = new Uint8Array(w * h);
  for (let i = 0; i < small.length; i++) {
    const v = Math.min(1, Math.max(0, (small[i] - lo) / den));
    data[i] = Math.round(255 * v ** 0.6);
  }
  return { data, width: w, height: h };
}

export interface PanelFrame {
  utc: number;
  width: number;
  height: number;
}

export interface PanelOptions {
  /** URL of the frame image (for example a PNG data URL of displayImage) */
  imageHref?: string | null;
  title?: string | null;
  frameIndex?: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** Ticks at 1, 2, 5 x 10^k covering [lo, hi] (about n of them). */
function ticks(lo: number, hi: number, n = 5): number[] {
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * step; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** calibration_panel(frame, result, site) as an SVG string (1480 x 1480 px, the 7.4 in figure at 200 dpi). */
export function calibrationPanelSvg(
  frame: PanelFrame,
  result: CalibrationResult,
  site: Site,
  opts: PanelOptions = {},
): string {
  const model = result.model;
  const W = model.width;
  const H = model.height;
  const fi = opts.frameIndex ?? 0;
  const p = result.pairs;
  const allRes = result.residualPx;
  const sel = Array.from({ length: p.length }, (_, i) => i).filter((i) => p.frame[i] === fi && result.inliers[i]);
  const alt = sel.map((i) => p.alt[i]);
  const az = sel.map((i) => p.az[i]);
  const x = sel.map((i) => p.x[i]);
  const y = sel.map((i) => p.y[i]);
  const res = sel.map((i) => allRes[i]);

  const FIG = 1480;
  const S = 590; // side of each square panel
  const top = opts.title ? 120 : 75;
  const cols = [120, 120 + S + 130];
  const rows = [top, top + S + 120];
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${FIG}" height="${FIG}" viewBox="0 0 ${FIG} ${FIG}" font-family="DejaVu Sans, Arial, sans-serif">`,
    `<rect width="${FIG}" height="${FIG}" fill="white"/>`,
  );
  if (opts.title)
    parts.push(`<text x="${FIG / 2}" y="55" font-size="26" text-anchor="middle">${esc(opts.title)}</text>`);

  // image panels: square view centred on the sensor, y down
  const half = Math.max(W, H) / 2;
  const imgPanel = (
    ox: number,
    oy: number,
    label: string,
    overlay: (sx: (v: number) => number, sy: (v: number) => number) => string,
  ) => {
    const sx = (v: number) => ox + ((v - (W / 2 - half)) / (2 * half)) * S;
    const sy = (v: number) => oy + ((v - (H / 2 - half)) / (2 * half)) * S;
    const clip = `clip${ox}_${oy}`;
    let out = `<defs><clipPath id="${clip}"><rect x="${ox}" y="${oy}" width="${S}" height="${S}"/></clipPath></defs>`;
    out += `<rect x="${ox}" y="${oy}" width="${S}" height="${S}" fill="black"/>`;
    out += `<g clip-path="url(#${clip})">`;
    if (opts.imageHref)
      out += `<image x="${n2(sx(0))}" y="${n2(sy(0))}" width="${n2(sx(W) - sx(0))}" height="${n2(sy(H) - sy(0))}" preserveAspectRatio="none" href="${opts.imageHref}" xlink:href="${opts.imageHref}"/>`;
    out += overlay(sx, sy);
    out += `</g><rect x="${ox}" y="${oy}" width="${S}" height="${S}" fill="none" stroke="black"/>`;
    out += `<text x="${ox + S / 2}" y="${oy - 14}" font-size="22" text-anchor="middle">${esc(label)}</text>`;
    return out;
  };
  /** polyline paths of projected sky coordinates, broken outside the sensor or where alt is NaN */
  const path = (la: ArrayLike<number>, lz: ArrayLike<number>, sx: (v: number) => number, sy: (v: number) => number) => {
    const [px, py] = model.project(la, lz);
    let d = "";
    let pen = false;
    for (let i = 0; i < px.length; i++) {
      const ok = Number.isFinite(px[i]) && Number.isFinite(py[i]) && px[i] >= 0 && px[i] < W && py[i] >= 0 && py[i] < H;
      if (!ok) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${n2(sx(px[i]))} ${n2(sy(py[i]))}`;
      pen = true;
    }
    return d;
  };
  parts.push(imgPanel(cols[0], rows[0], "(a) frame as recorded", () => ""));
  parts.push(
    imgPanel(cols[1], rows[0], "(b) matched stars and calibration", (sx, sy) => {
      let o = "";
      const guide = `fill="none" stroke="#d8d8d8" stroke-width="1.2" stroke-opacity="0.75"`;
      const azg = Array.from({ length: 721 }, (_, i) => i * 0.5);
      for (const a0 of [0, 30, 60]) {
        const d = path(
          azg.map(() => a0 + (a0 === 0 ? 0.2 : 0)),
          azg,
          sx,
          sy,
        );
        if (d) o += `<path d="${d}" ${guide}${a0 === 0 ? ' stroke-dasharray="6 4"' : ""}/>`;
      }
      const altg = Array.from({ length: 120 }, (_, i) => 0.2 + (i * (90 - 0.2)) / 119);
      for (const z0 of [0, 90, 180, 270]) {
        const d = path(
          altg,
          altg.map(() => z0),
          sx,
          sy,
        );
        if (d) o += `<path d="${d}" ${guide}/>`;
      }
      for (const polylines of Object.values(constellationLines())) {
        for (const pl of polylines) {
          const [la, lz] = radecPolylineAltaz(
            pl.map((q) => q[0]),
            pl.map((q) => q[1]),
            site.lat,
            site.lon,
            frame.utc,
          );
          if (la.every((v) => v < 0.5)) continue;
          const d = path(
            la.map((v) => (v > 0.5 ? v : Number.NaN)),
            lz,
            sx,
            sy,
          );
          if (d) o += `<path d="${d}" fill="none" stroke="#ff9f1c" stroke-width="1.2" stroke-opacity="0.5"/>`;
        }
      }
      for (const [z0, name] of [
        [0, "N"],
        [90, "E"],
        [180, "S"],
        [270, "W"],
      ] as const) {
        const [px, py] = model.project([6.0], [z0]);
        if (Number.isFinite(px[0]) && px[0] >= 0 && px[0] < W && py[0] >= 0 && py[0] < H)
          o += `<text x="${n2(sx(px[0]))}" y="${n2(sy(py[0]))}" font-size="16" font-weight="bold" fill="white" text-anchor="middle" dominant-baseline="central">${name}</text>`;
      }
      const rr = 3.5;
      for (let i = 0; i < x.length; i++)
        o += `<circle cx="${n2(sx(x[i]))}" cy="${n2(sy(y[i]))}" r="${rr}" fill="none" stroke="#4da3ff" stroke-width="1.2" stroke-opacity="0.7"/>`;
      return o;
    }),
  );
  // legend of (b)
  parts.push(
    `<rect x="${cols[1] + 8}" y="${rows[0] + S - 34}" width="230" height="26" fill="black" fill-opacity="0.55"/>`,
    `<circle cx="${cols[1] + 22}" cy="${rows[0] + S - 21}" r="5" fill="none" stroke="#4da3ff" stroke-width="1.5"/>`,
    `<text x="${cols[1] + 34}" y="${rows[0] + S - 15}" font-size="15" fill="white">matched stars (${sel.length})</text>`,
  );

  // chart panels
  const chart = (
    ox: number,
    oy: number,
    label: string,
    xr: [number, number],
    yr: [number, number],
    xlabel: string,
    ylabel: string,
    body: (sx: (v: number) => number, sy: (v: number) => number) => string,
  ) => {
    const sx = (v: number) => ox + ((v - xr[0]) / (xr[1] - xr[0])) * S;
    const sy = (v: number) => oy + S - ((v - yr[0]) / (yr[1] - yr[0])) * S;
    const clip = `clip${ox}_${oy}`;
    let o = `<defs><clipPath id="${clip}"><rect x="${ox}" y="${oy}" width="${S}" height="${S}"/></clipPath></defs>`;
    for (const t of ticks(xr[0], xr[1]))
      o += `<line x1="${n2(sx(t))}" y1="${oy}" x2="${n2(sx(t))}" y2="${oy + S}" stroke="#b0b0b0" stroke-opacity="0.3"/><text x="${n2(sx(t))}" y="${oy + S + 24}" font-size="17" text-anchor="middle">${t}</text>`;
    for (const t of ticks(yr[0], yr[1]))
      o += `<line x1="${ox}" y1="${n2(sy(t))}" x2="${ox + S}" y2="${n2(sy(t))}" stroke="#b0b0b0" stroke-opacity="0.3"/><text x="${ox - 8}" y="${n2(sy(t) + 6)}" font-size="17" text-anchor="end">${t}</text>`;
    o += `<g clip-path="url(#${clip})">${body(sx, sy)}</g>`;
    o += `<rect x="${ox}" y="${oy}" width="${S}" height="${S}" fill="none" stroke="black"/>`;
    o += `<text x="${ox + S / 2}" y="${oy - 14}" font-size="22" text-anchor="middle">${esc(label)}</text>`;
    o += `<text x="${ox + S / 2}" y="${oy + S + 54}" font-size="18" text-anchor="middle">${esc(xlabel)}</text>`;
    o += `<text transform="translate(${ox - 62} ${oy + S / 2}) rotate(-90)" font-size="18" text-anchor="middle">${esc(ylabel)}</text>`;
    return o;
  };
  const legend = (ox: number, oy: number, items: [string, string][]) => {
    let o = `<rect x="${ox}" y="${oy}" width="300" height="${items.length * 24 + 10}" fill="white" fill-opacity="0.9" stroke="#cccccc"/>`;
    items.forEach(([sym, text], k) => {
      o += `<g transform="translate(${ox + 10} ${oy + 18 + k * 24})">${sym}<text x="34" y="5" font-size="15">${esc(text)}</text></g>`;
    });
    return o;
  };

  // (c) projection
  const xu = x.map((v) => (model.mirror ? W - 1 - v : v));
  const rDet = xu.map((v, i) => Math.hypot(v - model.cx, y[i] - model.cy));
  const [altC] = model.skyToCamera(alt, az);
  const th = Array.from({ length: 181 }, (_, i) => (i * 0.5 * Math.PI) / 180);
  const rad = model.radius(th);
  parts.push(
    chart(
      cols[0],
      rows[1],
      "(c) projection: altitude vs radius",
      [0, model.horizonRadius * 1.03],
      [0, 90],
      "distance to the optical centre (px)",
      "altitude in the camera frame (°)",
      (sx, sy) => {
        let o = "";
        o += `<path d="${th.map((t, i) => `${i ? "L" : "M"}${n2(sx(model.f * t))} ${n2(sy(90 - (t * 180) / Math.PI))}`).join("")}" fill="none" stroke="#737373" stroke-width="1.6" stroke-dasharray="6 4"/>`;
        for (let i = 0; i < rDet.length; i++)
          o += `<circle cx="${n2(sx(rDet[i]))}" cy="${n2(sy(altC[i]))}" r="2.6" fill="${BLUE}" fill-opacity="0.55"/>`;
        o += `<path d="${th.map((t, i) => `${i ? "L" : "M"}${n2(sx(rad[i]))} ${n2(sy(90 - (t * 180) / Math.PI))}`).join("")}" fill="none" stroke="#c0392b" stroke-width="1.8"/>`;
        return o;
      },
    ),
    legend(cols[0] + S - 310, rows[1] + 10, [
      [`<circle cx="12" cy="0" r="4" fill="${BLUE}" fill-opacity="0.6"/>`, "matched stars"],
      [`<line x1="0" y1="0" x2="24" y2="0" stroke="#c0392b" stroke-width="2"/>`, "model"],
      [
        `<line x1="0" y1="0" x2="24" y2="0" stroke="#737373" stroke-width="2" stroke-dasharray="6 4"/>`,
        "equidistant, same f",
      ],
    ]),
  );

  // (d) residual vs altitude
  const topY = res.length ? Math.max(2.5, 1.25 * percentile(res, 98)) : 2.5;
  const mid: number[] = [];
  const med: number[] = [];
  for (let lo = 0; lo < 90; lo += 10) {
    const s = res.filter((_, i) => alt[i] >= lo && alt[i] < lo + 10);
    if (s.length >= 5) {
      mid.push(lo + 5);
      med.push(median(s));
    }
  }
  const overall = res.length ? median(res) : Number.NaN;
  parts.push(
    chart(
      cols[1],
      rows[1],
      "(d) residual vs altitude",
      [0, 90],
      [0, topY * 1.3],
      "altitude (°)",
      "residual (px)",
      (sx, sy) => {
        let o = "";
        for (let i = 0; i < res.length; i++)
          o += `<circle cx="${n2(sx(alt[i]))}" cy="${n2(sy(res[i]))}" r="2" fill="${BLUE}" fill-opacity="0.7"/>`;
        if (mid.length) {
          o += `<path d="${mid.map((m, i) => `${i ? "L" : "M"}${n2(sx(m))} ${n2(sy(med[i]))}`).join("")}" fill="none" stroke="black" stroke-width="2.2"/>`;
          for (let i = 0; i < mid.length; i++)
            o += `<circle cx="${n2(sx(mid[i]))}" cy="${n2(sy(med[i]))}" r="4" fill="black"/>`;
        }
        if (Number.isFinite(overall))
          o += `<line x1="${sx(0)}" y1="${n2(sy(overall))}" x2="${sx(90)}" y2="${n2(sy(overall))}" stroke="#808080" stroke-width="1.6" stroke-dasharray="6 4"/>`;
        return o;
      },
    ),
    legend(cols[1] + S / 2 - 150, rows[1] + 10, [
      [`<circle cx="12" cy="0" r="3" fill="${BLUE}"/>`, "matched"],
      [`<line x1="0" y1="0" x2="24" y2="0" stroke="black" stroke-width="2.2"/>`, "median per 10°"],
      [
        `<line x1="0" y1="0" x2="24" y2="0" stroke="#808080" stroke-width="1.6" stroke-dasharray="6 4"/>`,
        `overall median ${Number.isFinite(overall) ? overall.toFixed(2) : "nan"} px`,
      ],
    ]),
  );
  parts.push("</svg>");
  return parts.join("\n");
}
