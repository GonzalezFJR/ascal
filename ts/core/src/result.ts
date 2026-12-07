/**
 * The result of a web-app job (port of ascal/web/worker.py: build_result, pairs.csv, calibration.json): model,
 * statistics, cascade log, image layers and chart data, all in pixels of the original image. The viewer
 * (ascal/web/static/app.js) reads this object as result.json.
 */
import type { CalibrationResult, Dict, Site } from "./calibration.ts";
import { precessJ2000, radecToAltaz, siderealTimeDeg, skyStars } from "./catalog.ts";
import * as config from "./config.ts";
import consData from "./data/constellations.generated.json" with { type: "json" };
import type { Frame } from "./detect/frame.ts";
import { detectionOrder } from "./detect/stars.ts";
import type { CameraModel } from "./model.ts";
import { linspace, pyRound } from "./numeric/pymath.ts";
import { pyJsonDumps } from "./pyjson.ts";
import { isoformat } from "./time.ts";

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Round for JSON; NaN/inf -> null (worker._r). */
function r(v: number | null | undefined, d = 2): number | null {
  if (v === null || v === undefined) return null;
  return Number.isFinite(v) ? pyRound(v, d) : null;
}

type Point = [number, number] | null;

/** Polyline in pixels; null breaks the line (below the horizon or off the sensor). null when < 2 points. */
function line(
  m: CameraModel,
  alt: ArrayLike<number>,
  az: ArrayLike<number>,
  W: number,
  H: number,
  d = 1,
): Point[] | null {
  const [x, y] = m.project(alt, az);
  const out: Point[] = [];
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = y[i];
    const ok =
      Number.isFinite(xi) &&
      Number.isFinite(yi) &&
      -0.02 * W <= xi &&
      xi <= 1.02 * W &&
      -0.02 * H <= yi &&
      yi <= 1.02 * H &&
      alt[i] >= -0.01;
    out.push(ok ? [pyRound(xi, d), pyRound(yi, d)] : null);
  }
  while (out.length && out[0] === null) out.shift();
  while (out.length && out[out.length - 1] === null) out.pop();
  return out.filter((p) => p !== null).length >= 2 ? out : null;
}

/** Constellation figures as J2000 polylines {abbreviation: [[[ra, dec], ...], ...]} (d3-celestial, BSD 3-Clause). */
export function constellationLines(): Record<string, number[][][]> {
  return (consData as { lines: Record<string, number[][][]> }).lines;
}

/** Alt/az (apparent if refraction is on) of a J2000 polyline, densified along great circles (n points per side). */
export function radecPolylineAltaz(
  ra: ArrayLike<number>,
  dec: ArrayLike<number>,
  lat: number,
  lon: number,
  t: number,
  n = 16,
): [Float64Array, Float64Array] {
  const [raD, decD] = precessJ2000(Float64Array.from(ra), Float64Array.from(dec), t);
  const [alt, az] = radecToAltaz(raD, decD, lat, siderealTimeDeg(lon, t));
  const v = Array.from(alt, (a, i) => {
    const aa = a * D2R;
    const zz = az[i] * D2R;
    return [Math.cos(aa) * Math.sin(zz), Math.cos(aa) * Math.cos(zz), Math.sin(aa)];
  });
  const pts: number[][] = [v[0]];
  const s = linspace(0, 1, n).subarray(1);
  for (let k = 0; k + 1 < v.length; k++) {
    const [v0, v1] = [v[k], v[k + 1]];
    const dot = Math.min(1, Math.max(-1, v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2]));
    const w = Math.acos(dot);
    if (w < 1e-6) pts.push(v1);
    else
      for (const si of s) {
        const a = Math.sin((1 - si) * w);
        const b = Math.sin(si * w);
        const sw = Math.sin(w);
        pts.push([0, 1, 2].map((c) => (a * v0[c] + b * v1[c]) / sw));
      }
  }
  const outAlt = new Float64Array(pts.length);
  const outAz = new Float64Array(pts.length);
  pts.forEach((p, i) => {
    outAlt[i] = Math.asin(Math.min(1, Math.max(-1, p[2]))) * R2D;
    outAz[i] = (((Math.atan2(p[0], p[1]) * R2D) % 360) + 360) % 360;
  });
  if (config.get("refraction")) {
    const elev = config.CFG.elev ?? 0.0;
    for (let i = 0; i < outAlt.length; i++) outAlt[i] += config.refractionDeg(outAlt[i], elev);
  }
  return [outAlt, outAz];
}

export interface Timings {
  detection_s: number;
  calibration_s: number;
  total_s: number;
}

/** JSON-safe copy (typed arrays to lists), as json.dumps(default=tolist) does. */
function plain(v: unknown): unknown {
  return JSON.parse(
    JSON.stringify(v, (_k, x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : x)),
  );
}

/** build_result(frame, result, site, timings). */
export function buildResult(frame: Frame, result: CalibrationResult, site: Site, timings: Timings): Dict {
  const m = result.model;
  const W = m.width;
  const H = m.height;
  const p = result.pairs;
  const res = result.residualPx;
  const inl = result.inliers;
  const [predX, predY] = m.project(p.alt, p.az);
  const rDet = Float64Array.from(p.x, (x, i) => Math.hypot((m.mirror ? W - 1 - x : x) - m.cx, p.y[i] - m.cy));
  const [altC] = m.skyToCamera(p.alt, p.az);

  // worker.py calls build_result outside config.options(elev=...): refraction uses the configured elev (0 by default)
  {
    const stars = skyStars(site.lat, site.lon, frame.utc, { minAlt: 0.0, maxMag: 6.5, model: m });
    const names = new Map<number, string>();
    for (let i = 0; i < stars.hip.length; i++) names.set(stars.hip[i], stars.names[i]);
    const matched = new Set<number>();
    p.hip.forEach((h, i) => {
      if (inl[i]) matched.add(h);
    });
    const catalog: Dict[] = [];
    const sx = stars.x as Float64Array;
    const sy = stars.y as Float64Array;
    const inFrame = stars.inFrame ?? new Uint8Array(0);
    for (let i = 0; i < inFrame.length; i++) {
      if (!inFrame[i]) continue;
      catalog.push({
        hip: stars.hip[i],
        name: stars.names[i].startsWith("HIP ") ? null : stars.names[i],
        mag: r(stars.mag[i]),
        alt: r(stars.alt[i], 3),
        az: r(stars.az[i], 3),
        x: r(sx[i], 1),
        y: r(sy[i], 1),
        matched: matched.has(stars.hip[i]),
      });
    }

    const pairs: Dict[] = [];
    for (let i = 0; i < p.length; i++) {
      const nm = names.get(p.hip[i]) ?? "";
      pairs.push({
        hip: p.hip[i],
        name: !nm || nm.startsWith("HIP ") ? null : nm,
        mag: r(p.mag[i]),
        alt: r(p.alt[i], 3),
        az: r(p.az[i], 3),
        x: r(p.x[i]),
        y: r(p.y[i]),
        xp: r(predX[i]),
        yp: r(predY[i]),
        dx: r(p.x[i] - predX[i], 3),
        dy: r(p.y[i] - predY[i], 3),
        res: r(res[i], 3),
        inlier: Boolean(inl[i]),
        r: r(rDet[i], 1),
        alt_cam: r(altC[i], 3),
      });
    }

    const det = frame.detections;
    const order = detectionOrder(det).subarray(0, 50000);
    const detections = {
      x: Array.from(order, (i) => pyRound(det.x[i], 1)),
      y: Array.from(order, (i) => pyRound(det.y[i], 1)),
      flux: Array.from(order, (i) => pyRound(det.flux[i], 1)),
    };

    const azg = linspace(0, 360, 721);
    const grid: { alt: Dict[]; az: Dict[]; labels: Dict[] } = { alt: [], az: [], labels: [] };
    for (let a0 = 0; a0 < 90; a0 += 10) {
      const ln = line(m, new Float64Array(azg.length).fill(a0 + (a0 === 0 ? 0.05 : 0.0)), azg, W, H);
      if (ln) grid.alt.push({ alt: a0, line: ln });
    }
    const altg = linspace(0.05, 90, 180);
    for (let z0 = 0; z0 < 360; z0 += 30) {
      const ln = line(m, altg, new Float64Array(altg.length).fill(z0), W, H);
      if (ln) grid.az.push({ az: z0, line: ln });
    }
    const inSensor = (x: number, y: number) => Number.isFinite(x) && x >= 0 && x < W && y >= 0 && y < H;
    for (const a0 of [10, 30, 50, 70]) {
      const [x, y] = m.project([a0 + 1.0], [45.0]);
      if (inSensor(x[0], y[0])) grid.labels.push({ text: `${a0}°`, x: r(x[0], 1), y: r(y[0], 1) });
    }
    const cardinal: Dict[] = [];
    for (const [z0, name] of [
      [0, "N"],
      [45, "NE"],
      [90, "E"],
      [135, "SE"],
      [180, "S"],
      [225, "SW"],
      [270, "W"],
      [315, "NW"],
    ] as const) {
      const [x, y] = m.project([4.0], [z0]);
      if (inSensor(x[0], y[0])) cardinal.push({ text: name, x: r(x[0], 1), y: r(y[0], 1) });
    }

    const constellations: Dict[] = [];
    for (const [abbr, polylines] of Object.entries(constellationLines())) {
      const lines: Point[][] = [];
      const pts: [number, number][] = [];
      for (const pl of polylines) {
        const [la, lz] = radecPolylineAltaz(
          pl.map((q) => q[0]),
          pl.map((q) => q[1]),
          site.lat,
          site.lon,
          frame.utc,
          12,
        );
        if (la.every((v) => v < 0)) continue;
        const la2 = la.map((v) => (v >= 0 ? v : -1.0));
        const ln = line(m, la2, lz, W, H);
        if (ln) {
          lines.push(ln);
          for (const q of ln) if (q) pts.push(q);
        }
      }
      if (lines.length) {
        let label: [number, number] | null = null;
        if (pts.length) {
          let mx = 0;
          let my = 0;
          for (const [x, y] of pts) {
            mx += x;
            my += y;
          }
          label = [pyRound(mx / pts.length, 1), pyRound(my / pts.length, 1)];
        }
        constellations.push({ abbr, lines, label });
      }
    }

    const thDeg = linspace(0, 95, 191);
    const th = thDeg.map((v) => v * D2R);
    const f = m.f;
    const rad = m.radius(th);
    const drad = m.dradius(th);
    const curves = {
      theta_deg: Array.from(th, (t) => pyRound(t * R2D, 2)),
      model: Array.from(rad, (v) => r(v, 2)),
      equidistant: Array.from(th, (t) => r(f * t, 2)),
      equisolid: Array.from(th, (t) => r(2 * f * Math.sin(t / 2), 2)),
      stereographic: Array.from(th, (t) => r(2 * f * Math.tan(t / 2), 2)),
      orthographic: Array.from(th, (t) => (t <= Math.PI / 2 ? r(f * Math.sin(t), 2) : null)),
      // plate scales in arcmin per pixel: radial 1/(dr/dθ), tangential sinθ/r (θ in degrees)
      scale_radial: Array.from(drad, (v) => r(60.0 / ((v * Math.PI) / 180), 3)),
      scale_tangential: Array.from(th, (t, i) =>
        t > 1e-3 ? r((60.0 * Math.sin(t)) / ((rad[i] * Math.PI) / 180), 3) : r(60.0 / ((f * Math.PI) / 180), 3),
      ),
    };

    const summary = result.summary();
    const cas = summary.cascade ?? result.info.cascade ?? {};
    delete summary.cascade;
    const [zx, zy] = m.zenithPixel;
    const centreX = m.mirror ? W - 1 - m.cx : m.cx;
    return {
      model: m.toDict(),
      summary: plain(summary),
      cascade: plain(cas),
      frame: {
        name: frame.name,
        width: W,
        height: H,
        utc_mid: `${isoformat(frame.utc)}Z`,
        exposure_s: frame.exposure_s,
        n_detections: det.x.length,
        fwhm_kernel: frame.info.fwhm ?? null,
        fwhm_measured: frame.info.fwhm_measured ?? null,
        presmooth_sigma: frame.info.presmooth_sigma ?? null,
        tiles: frame.info.detect_kwargs?.tiles ?? null,
        disc: frame.disc.map((v) => r(v, 1)),
      },
      site: { lat: site.lat, lon: site.lon, elev: site.elev },
      timings,
      markers: { zenith: [r(zx, 1), r(zy, 1)], centre: [r(centreX, 1), r(m.cy, 1)] },
      layers: { detections, pairs, catalog, grid, cardinal, constellations },
      curves,
    };
  }
}

/** pairs.csv of the web app, from the pairs layer of a result. */
export function pairsCsv(result: Dict): string {
  const fmt = (v: unknown) => (v === null || v === undefined ? "None" : typeof v === "number" ? pyNum(v) : String(v));
  let out = "hip,name,mag,alt,az,x,y,x_pred,y_pred,residual_px,inlier\n";
  for (const q of result.layers.pairs as Dict[])
    out += `${q.hip},${q.name ?? ""},${fmt(q.mag)},${fmt(q.alt)},${fmt(q.az)},${fmt(q.x)},${fmt(q.y)},${fmt(q.xp)},${fmt(q.yp)},${fmt(q.res)},${q.inlier ? 1 : 0}\n`;
  return out;
}

/** str(float) of Python for the rounded values of the result (always with a decimal point). */
function pyNum(v: number): string {
  if (Object.is(v, -0)) return "-0.0";
  return Number.isInteger(v) ? `${v}.0` : String(v);
}

/** calibration.json: json.dumps(model.to_dict(), indent=1), byte for byte. */
export function calibrationJson(model: CameraModel): string {
  return pyJsonDumps(model.toDict(), { indent: 1 });
}
