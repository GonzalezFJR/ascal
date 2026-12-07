/**
 * cv2.findContours(mask, RETR_EXTERNAL, CHAIN_APPROX_SIMPLE), cv2.contourArea and cv2.minEnclosingCircle on integer
 * points (OpenCV 5.0 contours_new.cpp, geometry.cpp and shapedescr.cpp), with OpenCV's output order: the contours
 * come out in the reverse order of discovery, each starting at its first pixel in raster order.
 */

/** Chain-code directions (dx, dy): 0 = right, then counter-clockwise in image coordinates (y down). */
const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];

export type Contour = Int32Array; // x0, y0, x1, y1, ...

/** External contours of the non-zero pixels of `img` (width x height), CHAIN_APPROX_SIMPLE. */
export function findExternalContours(img: ArrayLike<number>, width: number, height: number): Contour[] {
  // copyMakeBorder by 1 with zeros, threshold(> 0 -> 1); int8 values as OpenCV's schar image
  const W = width + 2;
  const H = height + 2;
  const im = new Int8Array(W * H);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) if (img[y * width + x] !== 0) im[(y + 1) * W + x + 1] = 1;
  const delta = DX.map((dx, s) => dx + DY[s] * W);
  const found: Contour[] = [];
  let lnbdX = 0;
  let lnbdY = 1;
  let x = 1;
  let y = 1;
  let prev = im[y * W + x - 1];
  // ContourScanner_::findNext, called until it returns false
  for (;;) {
    let lastX = lnbdX;
    let lastY = lnbdY;
    let hit = false;
    for (; y < H - 1; y++) {
      let p = 0;
      for (; x < W - 1; x++) {
        while (x < W - 1 && (p = im[y * W + x]) === prev) x++;
        if (x >= W - 1) break;
        // contourScan (simple mode, RETR_EXTERNAL)
        let isHole = false;
        let skip = false;
        if (!(prev === 0 && p === 1)) {
          if (p !== 0 || prev < 1) skip = true;
          else {
            if ((prev & -2) !== 0) lastX = x - 1;
            isHole = true;
          }
        }
        if (!skip && !isHole && im[lastY * W + lastX] <= 0) {
          lastX = x;
          found.push(trace(im, W, delta, x, y));
          hit = true;
          break;
        }
        prev = p;
        if ((prev & -2) !== 0) lastX = x;
      }
      if (hit) break;
      lastX = 0;
      lastY = y + 1;
      x = 1;
      prev = 0;
    }
    if (!hit) break;
    lnbdX = lastX;
    lnbdY = lastY;
    // the scanner resumes at x + 1 with prev = the (possibly re-marked) pixel at x
    x += 1;
    prev = im[y * W + x - 1];
  }
  return found.reverse();
}

/** icvFetchContourEx<schar> for an outer border starting at (x, y) of the padded image, CHAIN_APPROX_SIMPLE. */
function trace(im: Int8Array, W: number, delta: number[], x: number, y: number): Contour {
  const pts: number[] = [];
  const NEW = 2;
  const RIGHT = -128;
  const i0 = y * W + x;
  let ptX = x - 1;
  let ptY = y - 1;
  let sEnd = 4;
  let s = sEnd;
  let i1 = 0;
  do {
    s = (s - 1) & 7;
    i1 = i0 + delta[s];
  } while (im[i1] === 0 && s !== sEnd);
  if (s === sEnd) {
    im[i0] = NEW | RIGHT;
    pts.push(ptX, ptY);
    return Int32Array.from(pts);
  }
  let i3 = i0;
  let i4 = 0;
  let prevS = s ^ 4;
  for (;;) {
    sEnd = s;
    s = Math.min(s, 15);
    while (s < 15) {
      ++s;
      i4 = i3 + delta[s & 7];
      if (im[i4] !== 0) break;
    }
    s &= 7;
    if ((s - 1) >>> 0 < sEnd >>> 0) im[i3] = NEW | RIGHT;
    else if (im[i3] === 1) im[i3] = NEW;
    if (s !== prevS) pts.push(ptX, ptY);
    prevS = s;
    ptX += DX[s];
    ptY += DY[s];
    if (i4 === i0 && i3 === i1) break;
    i3 = i4;
    s = (s + 4) & 7;
  }
  return Int32Array.from(pts);
}

/** cv2.contourArea(contour) (not oriented). */
export function contourArea(c: Contour): number {
  const n = c.length >> 1;
  if (n === 0) return 0;
  let a00 = 0;
  let px = c[2 * n - 2];
  let py = c[2 * n - 1];
  for (let i = 0; i < n; i++) {
    const x = c[2 * i];
    const y = c[2 * i + 1];
    a00 += px * y - py * x;
    px = x;
    py = y;
  }
  return Math.abs(a00 * 0.5);
}

/** cv::RNG (multiply-with-carry, 64-bit state). */
class CvRng {
  private hi: number;
  private lo: number;

  constructor(seed: number) {
    // state = seed ? seed : 0xffffffff (seed is a uint32 here)
    this.hi = 0;
    this.lo = seed >>> 0 || 0xffffffff;
  }

  next(): number {
    // state = (uint64)(unsigned)state * 4164903690U + (unsigned)(state >> 32)
    const s = BigInt(this.lo) * 4164903690n + BigInt(this.hi);
    this.lo = Number(s & 0xffffffffn);
    this.hi = Number(s >> 32n);
    return this.lo;
  }

  uniform(a: number, b: number): number {
    return a === b ? a : ((this.next() % (b - a)) + a) | 0;
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function floatBits(v: number): number {
  f32[0] = v;
  return u32[0];
}

const EPS = Math.fround(1.0e-4);
const fr = Math.fround;
/** cv::norm(Point2f): sqrt in double of the float coordinates. */
const norm = (dx: number, dy: number) => Math.sqrt(dx * dx + dy * dy);

/** cv2.minEnclosingCircle on integer points: [cx, cy, radius] as float32 values. */
export function minEnclosingCircle(c: Contour): [number, number, number] {
  const count = c.length >> 1;
  if (count === 0) return [0, 0, 0];
  if (count === 1) return [c[0], c[1], EPS];
  const xs = new Int32Array(count);
  const ys = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    xs[i] = c[2 * i];
    ys[i] = c[2 * i + 1];
  }
  if (count > 10) {
    const x0 = floatBits(xs[0]);
    const y0 = floatBits(ys[0]);
    const xn = floatBits(xs[count - 1]);
    const yn = floatBits(ys[count - 1]);
    const seed = (count ^ x0 ^ (y0 << 8) ^ (xn << 16) ^ (yn << 24)) >>> 0;
    const rng = new CvRng(seed);
    for (let i = 1; i < count; i++) {
      const j = rng.uniform(0, i + 1);
      const tx = xs[i];
      xs[i] = xs[j];
      xs[j] = tx;
      const ty = ys[i];
      ys[i] = ys[j];
      ys[j] = ty;
    }
  }
  let cx = 0;
  let cy = 0;
  let radius = 0;

  const circle3 = (ax: number, ay: number, bx: number, by: number, qx: number, qy: number) => {
    const v1x = fr(bx - ax);
    const v1y = fr(by - ay);
    const v2x = fr(qx - ax);
    const v2y = fr(qy - ay);
    const m1x = fr(fr(ax + bx) / 2);
    const m1y = fr(fr(ay + by) / 2);
    const c1 = fr(fr(m1x * v1x) + fr(m1y * v1y));
    const m2x = fr(fr(ax + qx) / 2);
    const m2y = fr(fr(ay + qy) / 2);
    const c2 = fr(fr(m2x * v2x) + fr(m2y * v2y));
    const det = fr(fr(v1x * v2y) - fr(v1y * v2x));
    if (Math.abs(det) <= EPS) return;
    let ccx = fr(fr(fr(c1 * v2y) - fr(c2 * v1y)) / det);
    let ccy = fr(fr(fr(v1x * c2) - fr(v2x * c1)) / det);
    cx = ccx;
    cy = ccy;
    ccx = fr(ccx - ax);
    ccy = fr(ccy - ay);
    radius = fr(fr(Math.sqrt(fr(fr(ccx * ccx) + fr(ccy * ccy)))) + EPS);
  };

  const third = (i: number, j: number) => {
    cx = fr((xs[j] + xs[i]) / 2);
    cy = fr((ys[j] + ys[i]) / 2);
    let dx = xs[j] - xs[i];
    let dy = ys[j] - ys[i];
    radius = fr(fr(fr(norm(dx, dy)) / 2) + EPS);
    for (let k = 0; k < j; k++) {
      dx = fr(cx - xs[k]);
      dy = fr(cy - ys[k]);
      if (norm(dx, dy) < radius) continue;
      circle3(xs[i], ys[i], xs[j], ys[j], xs[k], ys[k]);
    }
  };

  const second = (i: number) => {
    cx = fr((xs[0] + xs[i]) / 2);
    cy = fr((ys[0] + ys[i]) / 2);
    let dx = xs[0] - xs[i];
    let dy = ys[0] - ys[i];
    radius = fr(fr(fr(norm(dx, dy)) / 2) + EPS);
    for (let j = 1; j < i; j++) {
      dx = fr(cx - xs[j]);
      dy = fr(cy - ys[j]);
      if (norm(dx, dy) < radius) continue;
      third(i, j);
    }
  };

  cx = fr((xs[0] + xs[1]) / 2);
  cy = fr((ys[0] + ys[1]) / 2);
  {
    const dx = xs[0] - xs[1];
    const dy = ys[0] - ys[1];
    radius = fr(fr(fr(norm(dx, dy)) / 2) + EPS);
  }
  for (let i = 2; i < count; i++) {
    const dx = fr(xs[i] - cx);
    const dy = fr(ys[i] - cy);
    const d = fr(norm(dx, dy));
    if (d < radius) continue;
    second(i);
  }
  return [cx, cy, radius];
}
