/**
 * cv2.HoughCircles(image, HOUGH_GRADIENT, dp, minDist, param1, param2, minRadius, maxRadius) on uint8, ported
 * from OpenCV 5.0 (hough.cpp HoughCirclesGradient, canny.cpp, Sobel 3x3). hough.cpp is compiled for the SSE3
 * baseline (no FMA), so its float arithmetic is plain float32. The threads only split integer accumulations and
 * every sort has a total order, so the serial port gives the same circles (checked against Python with 1 and 8
 * threads, IPP on and off).
 */
import { cvRound } from "./gauss.ts";

const f32 = Math.fround;

/** Sobel 3x3, CV_16S, BORDER_REPLICATE: [dx, dy]. */
export function sobel3(src: Uint8Array, w: number, h: number): [Int16Array, Int16Array] {
  const dx = new Int16Array(w * h);
  const dy = new Int16Array(w * h);
  const at = (x: number, y: number) => src[(y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const a = at(x - 1, y - 1);
      const b = at(x, y - 1);
      const c = at(x + 1, y - 1);
      const d = at(x - 1, y);
      const f = at(x + 1, y);
      const g = at(x - 1, y + 1);
      const i = at(x, y + 1);
      const j = at(x + 1, y + 1);
      dx[y * w + x] = c - a + 2 * (f - d) + (j - g);
      dy[y * w + x] = g - a + 2 * (i - b) + (j - c);
    }
  }
  return [dx, dy];
}

/** cv2.Canny(dx, dy, low, high, L2gradient=False): 255 on edges. */
export function cannyDeriv(
  dx: Int16Array,
  dy: Int16Array,
  w: number,
  h: number,
  lowT: number,
  highT: number,
): Uint8Array {
  if (lowT > highT) [lowT, highT] = [highT, lowT];
  const low = Math.floor(lowT);
  const high = Math.floor(highT);
  // map: (h + 2) x (w + 2); 1 = not an edge, 0 = weak candidate, 2 = edge
  const ms = w + 2;
  const map = new Uint8Array((h + 2) * ms).fill(1);
  const mag = (y: number) => {
    const m = new Int32Array(w + 2); // m[x + 1]; columns -1 and w are 0
    if (y < 0 || y >= h) return m;
    for (let x = 0; x < w; x++) m[x + 1] = Math.abs(dx[y * w + x]) + Math.abs(dy[y * w + x]);
    return m;
  };
  const stack: number[] = [];
  let prev = mag(-1);
  let cur = mag(0);
  const TG22 = 13573;
  for (let y = 0; y < h; y++) {
    const next = mag(y + 1);
    const prow = (y + 1) * ms + 1;
    for (let x = 0; x < w; x++) {
      const m = cur[x + 1];
      let v = 1;
      if (m > low) {
        const xs = dx[y * w + x];
        const ys = dy[y * w + x];
        const ax = Math.abs(xs);
        const ay = Math.abs(ys) << 15;
        const tg22x = ax * TG22;
        let peak: boolean;
        if (ay < tg22x) peak = m > cur[x] && m >= cur[x + 2];
        else {
          const tg67x = tg22x + (ax << 16);
          if (ay > tg67x) peak = m > prev[x + 1] && m >= next[x + 1];
          else {
            const s = (xs ^ ys) < 0 ? -1 : 1;
            peak = m > prev[x + 1 - s] && m > next[x + 1 + s];
          }
        }
        if (peak) {
          if (m > high) {
            v = 2;
            stack.push(prow + x);
          } else v = 0;
        }
      }
      map[prow + x] = v;
    }
    prev = cur;
    cur = next;
  }
  // hysteresis: weak candidates connected to an edge become edges
  while (stack.length) {
    const p = stack.pop() as number;
    for (const o of [-ms - 1, -ms, -ms + 1, -1, 1, ms - 1, ms, ms + 1]) {
      if (map[p + o] === 0) {
        map[p + o] = 2;
        stack.push(p + o);
      }
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = map[(y + 1) * ms + 1 + x] === 2 ? 255 : 0;
  return out;
}

export interface HoughParams {
  dp: number;
  minDist: number;
  param1: number;
  param2: number;
  minRadius: number;
  maxRadius: number;
}

/** HOUGH_GRADIENT circles [x, y, r] (float32 values) in OpenCV's order, or [] (Python: None). */
export function houghCircles(img: Uint8Array, w: number, h: number, p: HoughParams): [number, number, number][] {
  const dp = Math.max(f32(p.dp), 1);
  const idp = f32(1 / dp);
  const minDist = f32(p.minDist);
  const cannyT = cvRound(p.param1);
  const accT = cvRound(p.param2);
  let minR = Math.max(0, p.minRadius);
  let maxR = p.maxRadius;
  if (maxR <= 0) maxR = Math.max(w, h);
  else if (maxR <= minR) maxR = minR + 2;
  minR = Math.trunc(minR);
  const [dx, dy] = sobel3(img, w, h);
  const edges = cannyDeriv(dx, dy, w, h, Math.max(1, Math.trunc(cannyT / 2)), cannyT);
  const acols = Math.ceil(f32(w * idp));
  const arows = Math.ceil(f32(h * idp));
  const astep = acols + 2;
  const accum = new Int32Array((arows + 2) * astep);
  const nz = new Uint8Array(w * h);
  let nzSz = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!edges[y * w + x]) continue;
      const vx = dx[y * w + x];
      const vy = dy[y * w + x];
      if (vx === 0 && vy === 0) continue;
      const mag = f32(Math.sqrt(vx * vx + vy * vy)); // exact sum below 2^24
      if (mag < 1) continue;
      nz[y * w + x] = 1;
      nzSz++;
      let sx = cvRound(f32(f32(f32(vx * idp) * 1024) / mag));
      let sy = cvRound(f32(f32(f32(vy * idp) * 1024) / mag));
      const x0 = cvRound(f32(f32(x * idp) * 1024));
      const y0 = cvRound(f32(f32(y * idp) * 1024));
      for (let k1 = 0; k1 < 2; k1++) {
        let x1 = x0 + minR * sx;
        let y1 = y0 + minR * sy;
        for (let r = minR; r <= maxR; x1 += sx, y1 += sy, r++) {
          const x2 = x1 >> 10;
          const y2 = y1 >> 10;
          if (x2 < 0 || x2 >= acols || y2 < 0 || y2 >= arows) break;
          accum[y2 * astep + x2]++;
        }
        sx = -sx;
        sy = -sy;
      }
    }
  }
  if (nzSz === 0) return [];
  // centres: local maxima above the threshold, sorted by (count desc, index asc)
  const ac = astep;
  const centers: number[] = [];
  for (let y = 1; y < arows + 1; y++) {
    for (let x = 1; x < ac - 1; x++) {
      const b = y * ac + x;
      const v = accum[b];
      if (v > accT && v > accum[b - 1] && v >= accum[b + 1] && v > accum[b - ac] && v >= accum[b + ac]) centers.push(b);
    }
  }
  if (!centers.length) return [];
  centers.sort((l1, l2) => accum[l2] - accum[l1] || l1 - l2);
  // points in row-major order (both of OpenCV's variants give the same distances)
  const px = new Int32Array(nzSz);
  const py = new Int32Array(nzSz);
  for (let y = 0, k = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (nz[y * w + x]) {
        px[k] = x;
        py[k++] = y;
      }
    }
  }
  const minR2 = f32(minR * minR);
  const maxR2 = f32(maxR * maxR);
  const nBinsPerDr = 10;
  const nBins = cvRound(f32(f32((maxR - minR) / dp) * nBinsPerDr));
  const bins = new Int32Array(nBins);
  const est: { c: [number, number, number]; accum: number }[] = [];
  // f32(dx * dx) depends on the column only and f32(dy * dy) on the row only
  const X2 = new Float64Array(w);
  const Y2 = new Float64Array(h);
  for (const ofs of centers) {
    const y = Math.trunc(ofs / ac);
    const x = ofs - y * ac;
    const cx = f32((x + 0.5) * dp);
    const cy = f32((y + 0.5) * dp);
    for (let i = 0; i < w; i++) {
      const d = f32(cx - i);
      X2[i] = f32(d * d);
    }
    for (let i = 0; i < h; i++) {
      const d = f32(cy - i);
      Y2[i] = f32(d * d);
    }
    bins.fill(0);
    let nzCount = 0;
    for (let k = 0; k < nzSz; k++) {
      const r2 = f32(X2[px[k]] + Y2[py[k]]);
      if (minR2 <= r2 && r2 <= maxR2) {
        nzCount++;
        const d = f32(Math.sqrt(r2));
        const bin = cvRound(f32(f32(f32(d - minR) / dp) * nBinsPerDr));
        bins[bin < 0 ? 0 : bin > nBins - 1 ? nBins - 1 : bin]++;
      }
    }
    let maxCount = 0;
    let rBest = 0;
    if (nzCount) {
      for (let j = nBins - 1; j > 0; j--) {
        if (bins[j]) {
          const upbin = j;
          let curCount = 0;
          for (; j > upbin - nBinsPerDr && j >= 0; j--) curCount += bins[j];
          const rCur = f32(f32(f32(f32((upbin + j) / 2) / nBinsPerDr) * dp) + minR);
          if (
            f32(curCount * rBest) >= f32(maxCount * rCur) ||
            (rBest < 1.1920928955078125e-7 && curCount >= maxCount)
          ) {
            rBest = rCur;
            maxCount = curCount;
          }
        }
      }
    }
    if (maxCount > accT) est.push({ c: [cx, cy, rBest], accum: maxCount });
  }
  est.sort((l, r) => r.accum - l.accum || r.c[2] - l.c[2] || l.c[0] - r.c[0] || l.c[1] - r.c[1]);
  // RemoveOverlaps
  const minDist2 = f32(minDist * minDist);
  const out: [number, number, number][] = [];
  for (const e of est) {
    let good = true;
    for (const q of out) {
      const ddx = f32(e.c[0] - q[0]);
      const ddy = f32(e.c[1] - q[1]);
      if (f32(f32(ddx * ddx) + f32(ddy * ddy)) < minDist2) {
        good = false;
        break;
      }
    }
    if (good || out.length === 0) out.push(e.c);
  }
  return out;
}
