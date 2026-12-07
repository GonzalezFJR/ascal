// Plain-JS (typed arrays, single thread) versions of ascal's hot kernels, to bound the cost of a native browser port.
// Not a validated port: same operations and sizes as the Python pipeline, simplified where noted.
import fs from "node:fs";
const tag = process.argv[2];
const meta = JSON.parse(fs.readFileSync(tag + ".json"));
const { w, h } = meta, [cx, cy, R] = meta.disc;
const buf = fs.readFileSync(tag + ".f32");
const img = new Float32Array(buf.buffer, buf.byteOffset, w * h);
const T = {}; const tic = () => performance.now(); const toc = (k, t) => (T[k] = +((performance.now() - t) / 1000).toFixed(3));

// --- 1. background mesh: sigma-clipped median per box (3 sigma, up to 10 iterations) + bilinear upsampling
let t = tic();
const box = meta.box, nbx = Math.ceil(w / box), nby = Math.ceil(h / box);
const mesh = new Float32Array(nbx * nby), tmp = new Float32Array(box * box);
const rin2 = (0.98 * R) ** 2;
for (let by = 0; by < nby; by++) for (let bx = 0; bx < nbx; bx++) {
  let n = 0;
  const y1 = Math.min(h, (by + 1) * box), x1 = Math.min(w, (bx + 1) * box);
  for (let y = by * box; y < y1; y++) { const dy2 = (y - cy) ** 2; for (let x = bx * box; x < x1; x++) if ((x - cx) ** 2 + dy2 <= rin2) tmp[n++] = img[y * w + x]; }
  if (n < 10) { mesh[by * nbx + bx] = NaN; continue; }
  let a = tmp.subarray(0, n); a.sort();
  let lo = 0, hi = n;
  for (let it = 0; it < 10; it++) {
    const m = hi - lo, med = a[lo + (m >> 1)];
    let s = 0, s2 = 0; for (let i = lo; i < hi; i++) { s += a[i]; s2 += a[i] * a[i]; }
    const sd = Math.sqrt(Math.max(0, s2 / m - (s / m) ** 2));
    let nlo = lo, nhi = hi; while (nlo < nhi && a[nlo] < med - 3 * sd) nlo++; while (nhi > nlo && a[nhi - 1] > med + 3 * sd) nhi--;
    if (nlo === lo && nhi === hi) break; lo = nlo; hi = nhi;
  }
  mesh[by * nbx + bx] = a[lo + ((hi - lo) >> 1)];
}
for (let i = 0; i < mesh.length; i++) if (Number.isNaN(mesh[i])) mesh[i] = 0;
const sub = new Float32Array(w * h);
for (let y = 0; y < h; y++) {
  const fy = Math.min(nby - 1, Math.max(0, (y + 0.5) / box - 0.5)), y0 = Math.floor(fy), y1 = Math.min(nby - 1, y0 + 1), ty = fy - y0, dy2 = (y - cy) ** 2;
  for (let x = 0; x < w; x++) {
    if ((x - cx) ** 2 + dy2 > rin2) { sub[y * w + x] = 0; continue; }
    const fx = Math.min(nbx - 1, Math.max(0, (x + 0.5) / box - 0.5)), x0 = Math.floor(fx), x1 = Math.min(nbx - 1, x0 + 1), tx = fx - x0;
    const b = (mesh[y0 * nbx + x0] * (1 - tx) + mesh[y0 * nbx + x1] * tx) * (1 - ty) + (mesh[y1 * nbx + x0] * (1 - tx) + mesh[y1 * nbx + x1] * tx) * ty;
    sub[y * w + x] = img[y * w + x] - b;
  }
}
toc("background_s", t);

// --- 2. noise: MAD of the residual inside the disc (exact, on every 4th pixel)
t = tic();
let cnt = 0; const samp = new Float32Array(Math.ceil(w * h / 4) + 1);
for (let i = 0; i < w * h; i += 4) { const x = i % w, y = (i / w) | 0; if ((x - cx) ** 2 + (y - cy) ** 2 <= rin2) samp[cnt++] = sub[i]; }
let sv = samp.subarray(0, cnt); sv.sort(); const med = sv[cnt >> 1];
for (let i = 0; i < cnt; i++) sv[i] = Math.abs(sv[i] - med); sv.sort();
const noise = 1.4826 * sv[cnt >> 1];
toc("noise_s", t);

// --- 3. DAOFIND: convolution with the zero-sum Gaussian kernel, local maxima, sharpness / roundness / centroid
t = tic();
const sigma = meta.fwhm / 2.3548, rad = Math.max(2, Math.floor(1.5 * sigma + 0.5)), K = 2 * rad + 1;
const ker = new Float32Array(K * K); let ks = 0, ks2 = 0, npx = 0; const inmask = new Uint8Array(K * K);
for (let j = 0; j < K; j++) for (let i = 0; i < K; i++) { const r2 = (i - rad) ** 2 + (j - rad) ** 2; if (r2 <= (1.5 * sigma) ** 2 || (i === rad && j === rad) || r2 <= rad * rad) { const g = Math.exp(-r2 / (2 * sigma * sigma)); ker[j * K + i] = g; inmask[j * K + i] = 1; ks += g; ks2 += g * g; npx++; } }
const denom = ks2 - ks * ks / npx; let relerr = 1 / Math.sqrt(denom);
for (let i = 0; i < K * K; i++) ker[i] = inmask[i] ? (ker[i] - ks / npx) / denom : 0;
const conv = new Float32Array(w * h);
for (let y = rad; y < h - rad; y++) {
  const row = y * w;
  for (let x = rad; x < w - rad; x++) {
    let s = 0;
    for (let j = -rad; j <= rad; j++) { const o = row + j * w + x, ko = (j + rad) * K + rad; for (let i = -rad; i <= rad; i++) s += sub[o + i] * ker[ko + i]; }
    conv[row + x] = s;
  }
}
toc("convolve_s", t);
t = tic();
const thr = 4.0 * noise * relerr; const out = [];
for (let y = rad + 1; y < h - rad - 1; y++) for (let x = rad + 1; x < w - rad - 1; x++) {
  const v = conv[y * w + x]; if (v <= thr) continue;
  let isMax = true;
  for (let j = -rad; j <= rad && isMax; j++) for (let i = -rad; i <= rad; i++) if ((i || j) && conv[(y + j) * w + x + i] > v) { isMax = false; break; }
  if (!isMax) continue;
  // sharpness, marginal roundness and centroid from the (2rad+1)^2 cut-out of the background-subtracted image
  const peak = sub[y * w + x]; let ring = 0, nr = 0, sx = 0, sy = 0, sf = 0, hx = 0, hy = 0;
  for (let j = -rad; j <= rad; j++) for (let i = -rad; i <= rad; i++) { if (!inmask[(j + rad) * K + i + rad]) continue; const p = sub[(y + j) * w + x + i]; if (i || j) { ring += p; nr++; } const pp = Math.max(p, 0); sx += pp * i; sy += pp * j; sf += pp; hx += pp * Math.abs(i); hy += pp * Math.abs(j); }
  const sharp = (peak - ring / nr) / v; if (sharp < 0.2 || sharp > 1.0) continue;
  const round = 2 * (hx - hy) / (hx + hy + 1e-9); if (round < -0.7 || round > 0.7) continue;
  out.push([x + sx / (sf + 1e-9), y + sy / (sf + 1e-9), sf, peak]);
}
toc("peaks_s", t);

// --- 4. blind pose: distance transform of the 250 brightest detections + exhaustive raster (f scale x psi x shift x shift), both parities
t = tic();
const f0 = 2 * R / Math.PI, tol = Math.max(2, 0.021 * f0), q = Math.max(1, Math.floor(tol / 3)), W = Math.floor(w / q) + 1, H = Math.floor(h / q) + 1;
let total = 0, bestN = 0, bestPose = null;
for (const parity of [1, -1]) {
  const d = new Float32Array(W * H).fill(1e9);
  for (let k = 0; k < Math.min(250, meta.det_x.length); k++) { const x = parity === 1 ? meta.det_x[k] : (w - 1) - meta.det_x[k]; d[Math.min(H - 1, (meta.det_y[k] / q) | 0) * W + Math.min(W - 1, (x / q) | 0)] = 0; }
  // exact Euclidean distance transform (Felzenszwalb), two passes
  const edt1 = (f, n, o, st, dd, v, z) => { let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (let i = 1; i < n; i++) { let s; do { const p = v[k]; s = ((f[o + i * st] + i * i) - (f[o + p * st] + p * p)) / (2 * i - 2 * p); } while (s <= z[k] && --k >= 0); k++; v[k] = i; z[k] = s; z[k + 1] = 1e20; }
    k = 0; for (let i = 0; i < n; i++) { while (z[k + 1] < i) k++; const p = v[k]; dd[i] = (i - p) * (i - p) + f[o + p * st]; } for (let i = 0; i < n; i++) f[o + i * st] = dd[i]; };
  const n = Math.max(W, H), dd = new Float32Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < W; x++) edt1(d, H, x, W, dd, v, z);
  for (let y = 0; y < H; y++) edt1(d, W, y * W, 1, dd, v, z);
  const tol2 = (tol / q) ** 2, hit = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) hit[i] = d[i] <= tol2 ? 1 : 0;
  const ns = meta.star_alt.length, U = new Float64Array(ns), V = new Float64Array(ns);
  const shiftMax = 0.22 * f0, shifts = []; for (let s = -shiftMax; s <= shiftMax + 1e-9; s += tol) shifts.push(s);
  for (let fs = 0.70; fs < 1.36; fs += 0.03) {
    const f = f0 * fs;
    for (let pd = 0; pd < 360; pd += 1.5) {
      const psi = pd * Math.PI / 180;
      for (let k = 0; k < ns; k++) { const th = (90 - meta.star_alt[k]) * Math.PI / 180, r = f * (th - 0.03 * th ** 3), ang = psi - meta.star_az[k] * Math.PI / 180; U[k] = r * Math.sin(ang); V[k] = -r * Math.cos(ang); }
      for (const dx of shifts) for (const dy of shifts) {
        let c = 0;
        for (let k = 0; k < ns; k++) { const xi = Math.round((U[k] + cx + dx) / q), yi = Math.round((V[k] + cy + dy) / q); if (xi >= 0 && xi < W && yi >= 0 && yi < H) c += hit[yi * W + xi]; }
        total++; if (c > bestN) { bestN = c; bestPose = { parity, f: +f.toFixed(1), psi: pd, dx: +dx.toFixed(1), dy: +dy.toFixed(1) }; }
      }
    }
  }
}
toc("raster_pose_both_parities_s", t);
console.log(JSON.stringify({ tag, mpx: +(w * h / 1e6).toFixed(1), kernel: K, n_det_js: out.length, n_det_ascal: meta.n_det, noise_js: +noise.toFixed(3), noise_ascal: +meta.noise.toFixed(3), poses_tested: total, best_hits: bestN, n_bright: meta.star_alt.length, bestPose, T, total_s: +Object.values(T).reduce((a, b) => a + b, 0).toFixed(2) }));
