/**
 * cv2.resize(src, (w, h), interpolation=INTER_AREA) for single-channel float32 images that shrink (OpenCV 5.0
 * resize.cpp): resizeAreaFast_ when both scales are integers, ResizeArea_Invoker with computeResizeAreaTab weights
 * otherwise. All sums are float32, in OpenCV's order.
 */

export function resizeAreaF32(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (dw === sw && dh === sh) return src.slice();
  const invX = dw / sw;
  const invY = dh / sh;
  const scaleX = 1 / invX;
  const scaleY = 1 / invY;
  if (scaleX < 1 || scaleY < 1) throw new Error("resizeAreaF32: enlarging is not ported");
  const isx = Math.round(scaleX);
  const isy = Math.round(scaleY);
  const fast = Math.abs(scaleX - isx) < Number.EPSILON && Math.abs(scaleY - isy) < Number.EPSILON;
  return fast ? areaFast(src, sw, sh, dw, dh, isx, isy) : area(src, sw, sh, dw, dh, scaleX, scaleY);
}

/** vector lanes of the float32 SIMD loops of resize.cpp (SSE baseline) */
const VLANES = 4;

function areaFast(src: Float32Array, sw: number, sh: number, dw: number, dh: number, sx: number, sy: number) {
  const dst = new Float32Array(dw * dh);
  const areaN = sx * sy;
  const scale = Math.fround(1 / areaN);
  const ofs = new Int32Array(areaN);
  for (let y = 0, k = 0; y < sy; y++) for (let x = 0; x < sx; x++) ofs[k++] = y * sw + x;
  const dwidth1 = Math.floor(sw / sx);
  for (let dy = 0; dy < dh; dy++) {
    const sy0 = dy * sy;
    const w = sy0 + sy <= sh ? dwidth1 : 0;
    if (sy0 >= sh) continue;
    let dx = 0;
    if (sx === 2 && sy === 2) {
      // ResizeAreaFastVec_SIMD_32f (2 x 2, one channel): ((r00 + r01) + (r10 + r11)) * 0.25 on the vector part of
      // the row, [0, w - w % lanes) (resize.cpp is built for the SSE baseline: 4 lanes); the tail takes the scalar
      // loop below
      const r0 = sy0 * sw;
      const r1 = r0 + sw;
      const end = w - (w % VLANES);
      for (; dx < end; dx++) {
        const p = Math.fround(src[r0 + 2 * dx] + src[r0 + 2 * dx + 1]);
        const q = Math.fround(src[r1 + 2 * dx] + src[r1 + 2 * dx + 1]);
        dst[dy * dw + dx] = Math.fround(Math.fround(p + q) * 0.25);
      }
    }
    for (; dx < w; dx++) {
      const base = sy0 * sw + dx * sx;
      let sum = 0;
      let k = 0;
      // CV_ENABLE_UNROLLED: sum += S[a] + S[b] + S[c] + S[d]
      for (; k <= areaN - 4; k += 4) {
        const t = Math.fround(
          Math.fround(Math.fround(src[base + ofs[k]] + src[base + ofs[k + 1]]) + src[base + ofs[k + 2]]) +
            src[base + ofs[k + 3]],
        );
        sum = Math.fround(sum + t);
      }
      for (; k < areaN; k++) sum = Math.fround(sum + src[base + ofs[k]]);
      dst[dy * dw + dx] = Math.fround(sum * scale);
    }
    for (; dx < dw; dx++) {
      let sum = 0;
      let count = 0;
      const sx0 = dx * sx;
      for (let y = 0; y < sy && sy0 + y < sh; y++)
        for (let x = 0; x < sx && sx0 + x < sw; x++) {
          sum = Math.fround(sum + src[(sy0 + y) * sw + sx0 + x]);
          count++;
        }
      dst[dy * dw + dx] = Math.fround(sum / count);
    }
  }
  return dst;
}

interface Tab {
  si: Int32Array;
  di: Int32Array;
  alpha: Float32Array;
  n: number;
}

/** computeResizeAreaTab(ssize, dsize, cn = 1, scale). */
function areaTab(ssize: number, dsize: number, scale: number): Tab {
  const si = new Int32Array(ssize * 2);
  const di = new Int32Array(ssize * 2);
  const alpha = new Float32Array(ssize * 2);
  let k = 0;
  for (let dx = 0; dx < dsize; dx++) {
    const fsx1 = dx * scale;
    const fsx2 = fsx1 + scale;
    const cellWidth = Math.min(scale, ssize - fsx1);
    let sx1 = Math.ceil(fsx1);
    let sx2 = Math.floor(fsx2);
    sx2 = Math.min(sx2, ssize - 1);
    sx1 = Math.min(sx1, sx2);
    if (sx1 - fsx1 > 1e-3) {
      di[k] = dx;
      si[k] = sx1 - 1;
      alpha[k++] = (sx1 - fsx1) / cellWidth;
    }
    for (let sx = sx1; sx < sx2; sx++) {
      di[k] = dx;
      si[k] = sx;
      alpha[k++] = 1.0 / cellWidth;
    }
    if (fsx2 - sx2 > 1e-3) {
      di[k] = dx;
      si[k] = sx2;
      alpha[k++] = Math.min(Math.min(fsx2 - sx2, 1), cellWidth) / cellWidth;
    }
  }
  return { si, di, alpha, n: k };
}

function area(src: Float32Array, sw: number, sh: number, dw: number, dh: number, scaleX: number, scaleY: number) {
  const dst = new Float32Array(dw * dh);
  const xt = areaTab(sw, dw, scaleX);
  const yt = areaTab(sh, dh, scaleY);
  const buf = new Float32Array(dw);
  const sum = new Float32Array(dw);
  let prevDy = yt.di[0];
  for (let j = 0; j < yt.n; j++) {
    const beta = yt.alpha[j];
    const dy = yt.di[j];
    const row = yt.si[j] * sw;
    buf.fill(0);
    for (let k = 0; k < xt.n; k++) {
      const d = xt.di[k];
      buf[d] = Math.fround(buf[d] + Math.fround(src[row + xt.si[k]] * xt.alpha[k]));
    }
    if (dy !== prevDy) {
      dst.set(sum, prevDy * dw);
      for (let x = 0; x < dw; x++) sum[x] = Math.fround(beta * buf[x]);
      prevDy = dy;
    } else {
      for (let x = 0; x < dw; x++) sum[x] = Math.fround(sum[x] + Math.fround(beta * buf[x]));
    }
  }
  dst.set(sum, prevDy * dw);
  return dst;
}
