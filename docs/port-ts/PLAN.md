# Plan: port of ascal to TypeScript (browser and Node, no backend)

Status: **approved for implementation, not started** (2026-12-07). Progress is logged in [`STATUS.md`](STATUS.md).

## 0. Goal and ground rules

Rewrite the whole ascal pipeline in TypeScript. That covers reading the image, timing, sky disc, FWHM, background,
star detection, catalogue, camera model, matching, fitting and the cascade. The result is a static web app that
calibrates in the user's browser with no server work, plus a library usable from Node and from other web apps (for
example the Pix editor).

1. **The Python package is the reference.** Do not change the behaviour of `ascal/*.py`. Every TS result is judged
   against it. If the port reveals a Python bug, log it in `STATUS.md` and tell Xuan; do not fix it as part of this
   work.
2. **Parity first.** The first milestone is a TS pipeline that reproduces the Python results within the tolerances
   of §4 on every test frame.
3. **Never worse.** Changes that alter results (an *improvement*) come after parity. Each one sits behind an option
   and must pass the rule of §4.4 on every frame, not on average.
4. **No backend.** The app is static files. It uses no `SharedArrayBuffer`, so it needs no COOP/COEP headers and
   can run inside an `<iframe>`. Heavy work goes to Web Workers with transferable buffers.
5. **The same code runs in Node and in the browser.** The core has no DOM and no Node APIs. The parity tests run in
   Node (fast, scriptable). The browser runs the same modules inside workers.

## 1. Why this is feasible (study of 2026-12-07)

The details and re-runnable scripts are in [`feasibility/`](feasibility/README.md).

- Unmodified ascal 1.0 runs on WebAssembly (Pyodide) in Chrome 147 and Firefox 158. It gives the same calibration
  as CPython on 9 cameras from 1.3 to 77 Mpx, so the pipeline has no hidden dependency on native code or processes.
- Throw-away plain-JS versions of the hot kernels (background mesh, DAOFIND-like convolution and peaks, raster pose)
  take **3.4 s at 12 Mpx and 15 s at 77 Mpx on one thread**. CPython takes 10–12 s and 42–56 s. A careful TS port
  should therefore be faster than the current server and need about a third of the memory of the Pyodide route.
- The TS route was chosen over Pyodide for these reasons:
  - the download is 1–2 MB instead of 50 MB;
  - there is no 8–12 s start-up;
  - it fits in wasm32's 4 GB and on mobile;
  - it can be integrated with the astrotools editor (`~/xuan/astrotools/unir-astro`, a TS codebase by the same
    author);
  - it allows future algorithmic work in the browser.
- Cost: a second implementation that must be validated against the first. That is what this plan organises.

## 2. Target architecture

Everything lives under `ts/` in this repository, as an npm workspace.

```
ts/
  package.json            workspaces; scripts: build, test, parity, bench, web:dev, web:build
  tsconfig.base.json      strict mode, ES2022, moduleResolution "bundler"
  core/                   @ascal/core: the pipeline in pure TS (no DOM, no Node APIs)
    src/
      numeric/            stats (median, percentile, MAD, sigma-clip), sorting, small dense linear algebra
                          (QR/SVD), least squares (TRF), Levenberg–Marquardt, KD/grid nearest neighbour,
                          ndimage-like filters, B-spline zoom, IDW
      image/              float32 planes, area resize, Gaussian blur, contours, minimum enclosing circle,
                          distance transform (OpenCV DIST_L2/3 metric), Hough circles
      catalog.ts          port of ascal/catalog.py
      model.ts            port of ascal/model.py (CameraModel, fit, robust_fit, band_statistics)
      config.ts           options, refraction, radius_scale, robust_disc_candidates
      detect.ts           sky_disc, disc_mask, Background2D, DAOStarFinder, estimate_fwhm, tiling, load_frame
      match.ts            unique_mutual, associate, zero point
      bootstrap.ts        refine, calibrate, evaluate
      fast.ts             DistMap, raster_pose, quick_pose_fit, gate, disc hypotheses, calibrate_fast
      result.ts           port of ascal/web/worker.py::build_result (result.json, calibration.json, pairs.csv)
      data/               generated at build time from ascal/data/*.json (single source of truth)
  io/                     @ascal/io: bytes -> {gray Float32Array, w, h, meta}
    src/fits.ts           FITS reader (+ .gz through DecompressionStream / zlib in Node)
    src/png.ts            8/16-bit PNG (browser decoders reduce 16-bit to 8 bits: do not use them)
    src/tiff.ts           8/16-bit TIFF (uncompressed, LZW, Deflate, PackBits)
    src/jpeg.ts           libjpeg-turbo compiled to wasm (see §5.1)
    src/raw.ts            LibRaw compiled to wasm (see §5.1)
    src/exif.ts           ExposureTime, DateTimeOriginal/DateTime, ISO
    src/time.ts           frame_time: explicit > EXIF > FITS header > file name; time zones; mid-exposure
  web/                    static app (Vite, relative base "./")
  parity/                 reference dumps (Python) and comparison (TS); see §4
  bench/                  timing and memory in Node, headless Chrome and Firefox
```

Constraints:

- **Runtime dependencies.** Avoid them in `core`. Keep them minimal and permissively licensed in `io`: pako or
  fflate if needed, a PNG/TIFF decoder if writing one is not worth it, and the two wasm codecs. LibRaw is LGPL-2.1.
  Ship it as a separately loaded wasm module with its licence and build script, as astrotools does.
- **Numerics.** Use float64 for all geometry and fitting. Use Float32Array for image planes, as the Python code
  does (`astype(np.float32)`). Accumulate sums in float64.
- **Public API.** `@ascal/core` exposes the same entry points as the Python package:
  - `loadFrame` (from decoded pixels and metadata);
  - `calibrate` (single and multi-frame, `initial`, `decentering`, `maxTime`);
  - `evaluate`, `CameraModel` (project/unproject/save/load in the `calibration.json` format), `skyStars`, `options`.
  - A calibration made in TS must load in Python and the other way round.
- **Workers.**
  - Use one pool of `min(8, cores − 1)` workers for tiles (the 3×3 tiled detection above 16 Mpx) and, if useful,
    for the pose raster.
  - Hand buffers over as transferables; do not share memory.
  - Cancellation: the UI terminates the workers.

## 3. The reference (oracle)

- **Code.** ascal at the commit this plan was added on top of. The pipeline is ascal 1.0.0, commit `240c18b`; later
  commits only touch the web app and docs. `make_golden.py` records `git describe` and `pip freeze` in every dump.
- **Environment.** Results depend on library versions. photutils 3.0 changed the default `min_separation` of
  DAOStarFinder to 2.5·FWHM, and the 2.0 series redefined `flux`. Pin the environment that was used for the
  feasibility numbers in `ts/parity/requirements-reference.txt`:

  ```
  numpy==2.5.1  scipy==1.17.1  astropy==8.0.1  astropy-iers-data==0.2026.7.6.1.1.20  pyerfa==2.0.1.5
  photutils==3.0.0  opencv-python-headless==5.0.0.93  pillow==12.2.0  rawpy==0.27.1  matplotlib==3.11.1
  ```

  - OpenCV 5.0.0.93 bundles libjpeg-turbo 3.1.2, libpng 1.6.58 and libtiff 4.7.1.
  - rawpy 0.27.1 bundles LibRaw 0.22.1.
  - Create a dedicated venv for it, for example `ts/parity/.venv` (gitignored).
  - **Phase 0 must check determinism**: run the reference twice on every frame and compare the dumps. If anything
    differs (thread counts, unstable sorts), record it in `STATUS.md` and fix the thread counts in the script
    (`OMP_NUM_THREADS=1` and the like).
- **Test frames.**
  1. `examples/images/*.jpg`: 3 ZRO frames (12.3 Mpx), in git, ours. Their dumps are **committed** and are the
     always-available CI set.
  2. The multi-camera test set of the OJAp revision.
     - Contents: 23 calibrable systems (20 up to 12.6 Mpx, plus DFN NEF 36 Mpx, KLCAM 18 Mpx and ALPACA FITS.gz
       77 Mpx) and 6 unsuitable frames, with site, time and exposure in `manifest.csv`.
     - Location: it is **not in any git repository**. On Xuan's laptop it is in
       `~/xuan/AS/lumaria/paper/oja/referees/v1/dataset/` (`calibrable/`, `unsuitable/`, `manifest.csv`, `README.md`).
     - Point to it with `ASCAL_BENCH_DIR`.
     - The previous ascal 1.0 results for every frame are in `../results/` next to it; use them for a sanity check.
     - Most frames have no redistribution licence (see its README). Never commit these frames or per-star dumps
       derived from them. Their dumps go to `ts/parity/golden-local/` (gitignored).
     - Only summary tables (parameters, counts, timings) may be committed.
  3. Optional: a night of ZRO frames, to test multi-frame calibration and `evaluate`. Xuan can point to them.

## 4. Parity method

### 4.1 Reference dumps

`ts/parity/make_golden.py` (Python, reference venv) runs the pipeline on one frame. It **wraps** the stage functions
by monkeypatching instead of editing the package, and writes `golden/<frame-id>/`:

| Dump | Content |
|---|---|
| `input.json` | file, site, UTC, exposure, options, ascal commit, pip freeze |
| `decode.json` + `gray.f32` | shape, statistics and sha256 of the float32 luminance plane. The plane itself goes to the local cache only (too big for git). |
| `time.json` | EXIF fields read, `utc_mid`, exposure |
| `disc.json` | `sky_disc` output; `robust_disc_candidates` output; the disc hypotheses list |
| `fwhm.json` | every Gaussian fit of `estimate_fwhm` (position, parameters), measured FWHM, n, presmooth σ, detection kernel |
| `background.json` | box size, mesh before and after the 3×3 median filter, excluded boxes, `background` at a fixed grid of sample points, MAD noise, median background |
| `detections.json` | the full DAOStarFinder table (x, y, flux, peak, sharpness, roundness1/2) per detection pass (initial, FWHM pre-pass, redetections) and per tile |
| `catalog.json` | `sky_stars` for every (min_alt, max_mag) combination the pipeline asks for, with alt/az/airmass |
| `pose.json` | for each disc hypothesis and parity: the distance map (downsampled, as stats plus a hash), the full `best` count cube (as a hash plus the top 50 cells), the candidates, and the `quick_pose_fit` scores and models |
| `refine.json` | for every `refine` call: pairs per stage (hip, detection index), model after each fit, `robust_fit` masks, gate decision |
| `cascade.json` | the cascade log |
| `result.json` | final model, summary, pairs, inliers; the `build_result` output |

Stage functions take their inputs explicitly, so each TS stage can be tested **in isolation**: it is fed the Python
inputs of that stage (for example the Python `gray.f32` and disc for the detection stage), so errors do not cascade.
End-to-end tests then run TS alone, from the file.

`ts/parity/compare.ts` loads the dumps, runs the TS stage and prints a report per stage and frame with PASS/FAIL
against the tolerances. Example: `npm run parity -- --stage detect --frame zro_0809`. `npm run parity:all` writes
`ts/parity/report.md`. Commit that report only for the committed frames; for the test set commit summary tables.

### 4.2 Stage tolerances (stage fed with the Python inputs)

| Stage | Compared | Tolerance |
|---|---|---|
| catalog: JD, sidereal time, precession, alt/az, refraction, airmass | per star | ≤ 1e-8° (same formulas, float64) |
| model: project, unproject, theta, derived values, to/from dict | per point | ≤ 1e-8 px |
| decode FITS, PNG, TIFF | luminance plane | bit-identical |
| decode JPEG | luminance plane | bit-identical with libjpeg-turbo wasm (ISLOW IDCT, fancy upsampling, as OpenCV builds it) |
| decode RAW | luminance plane | bit-identical when built on LibRaw 0.22.1 with the rawpy parameters (§5.1) |
| EXIF and time | UTC mid-exposure, exposure | identical |
| `sky_disc` | cx, cy, r | identical; at most 1 px if a single boundary pixel differs |
| `robust_disc_candidates` (Hough) | circles and their order | ≤ 2 px in centre and radius, same order |
| `estimate_fwhm` | measured FWHM; kernel after rounding | ≤ 0.1 % relative; the kernel identical on every frame |
| background mesh, filtered mesh | box values | ≤ 1e-5 relative |
| full background map | per pixel | ≤ 1e-4 × noise |
| MAD noise, median background | | ≤ 1e-5 relative |
| DAOStarFinder | detections | ≥ 99.5 % of Python's matched within 0.01 px and vice versa; flux ≤ 1e-4 relative; peak identical |
| distance map (`DistMap`) | values | identical (float32) |
| `raster_pose` | count cube; candidates | count cube identical. Candidates identical up to tie order (see §8): the same counts and the same (ψ, f, shift) cells within one step. |
| `fit` / `quick_pose_fit` | model, nfev | predicted positions ≤ 1e-5 px; nfev ±1 |
| `associate`, `unique_mutual` | pair set | identical |
| `refine` | pairs per stage; final model; mask | identical pair counts; ≤ 1e-4 px; identical mask |
| cascade | accepted step | same disc, detection level, parity, radial prior |

### 4.3 End-to-end tolerances (TS alone, from the file)

The noise floor these are based on: the same Python code on two library builds (CPython wheels vs Pyodide wasm)
already gives 4 605 vs 4 665 detections, 528 vs 532 pairs, f = 1005.53 vs 1005.59 px/rad on ZRO, and the same
median residual. The TS port must not differ from the reference by more than that.

| Quantity | Tolerance |
|---|---|
| Outcome (calibrated, or the error kind) | identical on every frame, unsuitable frames included |
| Model agreement: distance between the TS and Python projections of a grid (alt 3–90° every 1°, az every 2°) | max ≤ 0.15 px and median ≤ 0.05 px |
| Inlier pairs | \|Δ\| ≤ max(3, 1 %) |
| Median residual / rms | \|Δ\| ≤ 0.02 px / 0.03 px |
| `result.json` layers (detections, pairs, catalog, grid, constellations) | same entries; coordinates within the model tolerance |

### 4.4 "Never worse" rule for improvements

An improvement is any change that alters results beyond the tolerances above. It is accepted only if all of these
hold:

1. **Every frame** of the test set plus the 3 ZRO examples keeps the same outcome or goes from failed to calibrated.
2. Frames calibrated by both versions keep the median residual within +0.02 px, keep inliers ≥ 98 %, and keep the
   model within 0.15 px, or they move away from the Python model only where an independent check shows the new
   model is closer to the truth. An overlay review or a hold-out frame of the same camera counts as such a check.
3. **New** calibrations (frames that failed in Python) are checked independently. A wrong pose is a hard failure.
4. Each improvement:
   - sits behind its own option in `options.improvements`, off by default;
   - is described in [`IMPROVEMENTS.md`](IMPROVEMENTS.md) (create it on first use) with a before/after table;
   - is switched on by default only with Xuan's approval.

Changes that only make the code faster or lighter and keep every stage within tolerance are **not** improvements.
Make them freely, for example:

- `np.ogrid` instead of `np.mgrid` in `disc_mask`;
- not running `estimate_fwhm` twice when no pre-smoothing happened (the feasibility run shows the result is
  identical);
- streaming the tiles.

## 5. Inventory: what the Python code takes from each library

This is the list of things that must be written or brought in. The ones marked ★ need line-by-line study of the
library source in the reference venv.

### 5.1 Input (`ascal/detect.py`)

- `cv2.imread(path, IMREAD_UNCHANGED)` → `to_gray`: weights 0.114 B + 0.587 G + 0.299 R in float32 (BGR order;
  alpha ignored). Details:
  - `IMREAD_UNCHANGED` does **not** apply the EXIF orientation: never rotate.
  - 16-bit PNG/TIFF stay at 16 bits.
  - ★ JPEG: use libjpeg-turbo built to wasm with OpenCV's settings (ISLOW, fancy upsampling) to be bit-identical.
    Browser decoders differ between engines and apply colour management. Measure first whether
    `createImageBitmap(..., {imageOrientation: "none", colorSpaceConversion: "none", premultiplyAlpha: "none"})` is
    bit-identical in Chrome and Firefox. Use it only if it is, and keep the wasm decoder as the reference for Node
    and Safari.
  - Formats accepted by the web app today: jpg, jpeg, png, tif, tiff, FITS (+gz), and raw files.
- ★ FITS through astropy:
  - the first HDU with data;
  - BITPIX 8/16/32/−32/−64 with BZERO/BSCALE (unsigned 16-bit via BZERO = 32768);
  - colour cubes (3, H, W) or (H, W, 3) averaged;
  - NaN → 0;
  - rows as stored (no flip);
  - `DATE-OBS`/`DATE_OBS` (+`TIME-OBS`) and `EXPTIME`/`EXPOSURE`/`ONTIME`.
  - Tile-compressed `.fz` is not needed for parity; leave it for later.
  - astrotools' `src/core/fits.ts` (same author) is a good base.
- ★ RAW through rawpy:
  - The call is `postprocess(gamma=(1,1), no_auto_bright=True, output_bps=16, use_camera_wb=False,
    user_wb=[1,1,1,1], demosaic_algorithm=LINEAR, output_color=raw)`, and only the green channel is kept.
  - Reuse astrotools' LibRaw wasm build (`~/xuan/astrotools/unir-astro/vendor/libraw/build.sh` and
    `unirraw.cpp`), single-threaded, no SharedArrayBuffer.
  - Add a `ur_process()` that runs `dcraw_process` with exactly those parameters, and build it on **LibRaw 0.22.1**
    (the version bundled in rawpy 0.27.1; astrotools uses 0.22.3).
  - Test frame: DFN NEF.
- EXIF through Pillow:
  - `ExposureTime` (33434), `DateTimeOriginal` (36867) or `DateTime` (306), `ISOSpeedRatings` (34855);
  - from the Exif IFD (0x8769) or IFD0.
  - JPEG APP1, TIFF and PNG `eXIf` are enough.
- Time: `frame_time` order of precedence, then the `YYYY_MM_DD_HH_MM_SS` file-name regex, IANA time zones (`Intl`),
  and mid-exposure. The web form also lets the user enter UTC.

### 5.2 Image processing

- ★ `cv2.resize(INTER_AREA)`. The factor is 8 in `sky_disc`. When the size is not divisible, the destination is
  `w//8 × h//8`, so the scale is fractional and the area weights are fractional too. Reproduce OpenCV's
  `resizeArea` including that case.
- ★ `cv2.GaussianBlur(…, (0,0), σ)`:
  - kernel size from σ (OpenCV rule: `cvRound(σ·4·2 + 1) | 1` for float images, `σ·3·2 + 1` for 8-bit);
  - `getGaussianKernel`, separable, border `BORDER_REFLECT_101`;
  - used on float32 (σ = 3 in `sky_disc`, presmooth σ) and on uint8 (σ = 2 in Hough).
- `cv2.findContours(RETR_EXTERNAL, CHAIN_APPROX_SIMPLE)`, `contourArea`, `minEnclosingCircle`. Only the largest
  external contour and its enclosing circle matter. Use Suzuki border following on the 0/1 mask, and Welzl or
  OpenCV's iterative method; check the circle against Python.
- ★ `cv2.HoughCircles(HOUGH_GRADIENT, dp=1.5, minDist, param1=60, param2∈{60,45,30,20}, minRadius, maxRadius)`:
  - this is internally Canny (Sobel 3×3, thresholds 60/30) plus a gradient-direction accumulator plus centre and
    radius selection;
  - it is the hardest OpenCV piece;
  - it is used only for the `hough1/2` disc hypotheses, which are late fallbacks in the cascade.
  - `make_golden.py` must record which frames accept a Hough disc. If the TS Hough cannot reach the §4.2 tolerance
    on those frames, a minimal opencv.js build with only `imgproc` is acceptable as a fallback. Measure its size.
- ★ `cv2.distanceTransform(img, DIST_L2, 3)` is **not** the exact Euclidean distance. It is a two-pass chamfer with
  weights a = 0.955 and b = 1.3693 (the 3×3 mask). The feasibility prototype used the exact transform; do not copy
  that. Pose counts depend on `d ≤ tol`, so the metric matters.
- Sampling grids (`np.mgrid`, `np.rint` = round half to even), `np.percentile` (linear interpolation), `np.median`.

### 5.3 photutils 3.0.0 (★ all of it; read the source in the reference venv)

**`Background2D(data, box_size, bkg_estimator=MedianBackground(), mask=~inside)`.** Defaults:

- `sigma_clip = SigmaClip(sigma=3, maxiters=10)`. This is astropy: centre median, std, inclusive bounds;
  check how it treats ties and stops.
- `exclude_percentile = 10`: a box with more than 10 % of its pixels masked is excluded.
- `filter_size = (3, 3)`: `generic_filter(nanmedian)`, mode reflect.
- Excluded boxes are filled by `ShepardIDWInterpolator` (10 neighbours, power 1, eps 0) before filtering.
- `BkgZoomInterpolator(order=3, mode="reflect", clip=True)`: `scipy.ndimage.zoom` with `grid_mode=True`, which is a
  cubic B-spline prefilter plus evaluation, clipped to the mesh range.
- Partial boxes at the right and bottom edges: check the padding and edge rules of the version.
- Not needed for parity: `background_rms_median` is only used when the noise mode is `rms` or the disc is empty
  (default `noise = "mad"`). Port it anyway for completeness.

**`DAOStarFinder(threshold, fwhm, sharpness_range=(0.2,1.0), roundness_range=(−0.7,0.7))`.** Defaults:

- `ratio = 1`, `theta = 0`, `sigma_radius = 1.5`, `exclude_border = False`, `scale_threshold = True`;
- `min_separation = 2.5·fwhm`, a circular footprint for `find_peaks`;
- `n_brightest = None`, `peak_max = None`.

Port these parts:

- `_StarFinderKernel`: the zero-sum normalised kernel, its mask and `relerr`;
- `_filter_data`: `scipy.ndimage.convolve`, mode constant 0;
- `find_peaks`: `maximum_filter` with the footprint, the threshold, and the ring-candidate verification in
  `peakfinder.py`;
- the catalogue: cut-outs, `peak`, `flux` = sum of the cut-out, `sharpness`, `roundness1`, `roundness2`, the
  DAOFIND marginal fits (`dx`, `dy`, `hx`, `hy`) giving `x_centroid` and `y_centroid`;
- `apply_filters`.

### 5.4 scipy

- ★ `optimize.least_squares` (`model.fit`):
  - method TRF without bounds (`trf_no_bounds`), `tr_solver="exact"` (SVD), `loss ∈ {linear, soft_l1}`,
    `f_scale`, explicit `x_scale`;
  - `jac="2-point"`: copy `approx_derivative`, including the step `h = sqrt(eps)·sign(x)·max(1,|x|)` and the
    `(x+h)−x` correction;
  - `ftol = xtol = gtol = 1e-8`, `max_nfev = 400`.
  - Port `trf.py::trf_no_bounds` and the helpers in `_lsq/common.py`: `solve_lsq_trust_region`, `update_tr_radius`,
    `scale_for_robust_loss_function`, `check_termination`, `evaluate_quadratic`.
  - Matrices are N × p with p ≤ 10, so a small one-sided Jacobi SVD is enough.
- `optimize.curve_fit` (`estimate_fwhm`): MINPACK `lmdif`, `maxfev = 400`. astrotools' `src/core/fit.ts` LM already
  matches `curve_fit` to 4e-6. Check it against `fwhm.json`. Only the median over up to 200 fits and the rounded
  kernel matter downstream.
- `spatial.cKDTree.query(k=1|2)`: exact nearest neighbours. A uniform grid is enough. Check how cKDTree breaks
  ties at equal distance and do the same (exact ties are rare with float centroids, but they can happen on the
  integer grids of synthetic tests).
- `ndimage`: `convolve`, `maximum_filter`, `generic_filter(nanmedian)`, `zoom` (as described above).

### 5.5 numpy behaviours that leak into the results

- `np.argsort(-flux)` (detection order) and `np.argsort(best, axis=None)[::-1][:top]` (pose candidates) use the
  default unstable introsort. The order of ties is an implementation detail (§8).
- Python's `list.sort` is stable.
- `np.median`, `np.percentile` (linear), and float32 vs float64 at each step: follow the dtypes of the Python code.
- `round()` in Python 3 is round-half-even, as is `np.rint`. JS `Math.round` is not.

### 5.6 Not ported for parity

- `plots.py` (matplotlib). The web app needs the 2×2 summary panel as a downloadable PNG. Re-draw it with Canvas or
  SVG in the same layout; it does not have to match pixel for pixel.
- `cli.py`. A Node CLI (`npx @ascal/cli calibrate …`) is welcome later, not required.
- The FastAPI service (`ascal/web/app.py`). It is replaced, not ported.

## 6. Phases

Each phase ends with its exit criterion met, tests green, `STATUS.md` updated and a commit (or several). Do the
phases in order; inside a phase, the order of tasks is a suggestion.

### Phase 0 — Reference and harness

1. `ts/parity/requirements-reference.txt` (§3) and a script that creates the reference venv.
2. `make_golden.py` (§4.1) for one frame, then `make_golden_all.sh` for the 3 examples and for `ASCAL_BENCH_DIR`.
   It must not modify `ascal/`; it monkeypatches.
3. Determinism check: two runs → identical dumps, or a documented reason.
4. Baseline table in `STATUS.md`: for every frame, the outcome, model, pairs, median, timings and cascade step
   accepted (which disc, parity and prior), plus which frames depend on Hough, redetection or presmoothing.

**Exit:** dumps for 3 + 29 frames; committed only for the 3 examples. The baseline table is committed.

### Phase 1 — TS scaffolding

npm workspace, strict tsconfig, Vitest, ESLint/Prettier (or Biome), the `compare.ts` skeleton, and a generator that
turns `ascal/data/*.json` into `core/src/data` (Hipparcos 8 789 stars to mag 6.5: about 590 KB as JSON, about
150 KB gzipped; constellation lines).

**Exit:** `npm test` runs; `npm run parity -- --stage noop` reads a dump.

### Phase 2 — Pure geometry

`catalog.ts`, `model.ts` (without fitting), `config.ts` (refraction, `radius_scale`). Reading and writing
`calibration.json` must be identical in both directions.

**Exit:** §4.2 rows "catalog" and "model" pass on all frames.

### Phase 3 — Numerical primitives

Stats (median, percentile, MAD, astropy sigma-clip), stable sorting with explicit tie rules, small SVD/QR, TRF
least squares with soft_l1 and finite differences, LM for curve fitting, grid nearest neighbour, ndimage filters,
B-spline zoom, Shepard IDW. Unit-test each against scipy/numpy on synthetic inputs (generate the expected values
with a small Python script in `ts/parity/unit/`).

**Exit:** TRF reproduces `model.fit` on every `refine.json` call (same inputs → model ≤ 1e-5 px, nfev ±1).

### Phase 4 — Input

`io`: FITS, PNG, TIFF, the JPEG wasm build, the LibRaw wasm build with `ur_process`, EXIF, time. Build scripts for
the two wasm codecs live in `ts/io/vendor/<codec>/build.sh` (Docker + Emscripten, as in astrotools), and the built
`.wasm` is committed with its licence.

**Exit:** the §4.2 decode and time rows pass on every frame. The first five rows are bit-identical or have a
written explanation.

### Phase 5 — Detection

`sky_disc`, `disc_mask`, `robust_disc_candidates` (Hough), `estimate_fwhm`, presmooth, Background2D,
DAOStarFinder, tiling with the 96 px overlap and its core-region rule, `loadFrame`, `redetect`.

**Exit:** the §4.2 detection rows pass in isolation on every frame. `loadFrame` from the file reproduces the
detections on every frame within the DAOStarFinder tolerance.

### Phase 6 — Matching, fitting and the cascade

`match.ts`, `fit`/`robust_fit`, `refine`, `DistMap`, `raster_pose`, `quick_pose_fit`, `gate`,
`calibrate_fast` (with deadline), and `calibrate` (single and multi-frame, `initial`, `decentering`, mirror
handling), `evaluate`.

**Exit:** the remaining §4.2 rows pass. The end-to-end §4.3 criteria pass on every frame in Node.
**This is the parity milestone; report it to Xuan before moving on.**

### Phase 7 — Results

`result.ts` (port of `build_result`: layers, grid, cardinal points, constellations, curves, summary, timings),
`calibration.json`, `pairs.csv`, and the 2×2 summary panel in Canvas/SVG.

**Exit:** `result.json` from TS loads in the current viewer (`ascal/web/static/app.js`) and matches §4.3.

### Phase 8 — Web app

Start from the current UI in `ascal/web/static/` (index.html, app.js, app.css, logo; ECharts from the CDN as now).
Replace the four server calls:

| Server call | Replacement |
|---|---|
| `api/config` | constants |
| `api/exif` | the `io` EXIF reader |
| `api/jobs` + polling | a worker that posts progress lines and the result |
| `api/examples/...` | static precomputed files (regenerate them with the TS pipeline in Node) |

Features to keep:

- options: site, UTC date-time picker, exposure, `max_time`, parity, FWHM;
- progress log; layered viewer; tables; charts;
- downloads: `calibration.json`, `pairs.csv`, results JSON, layers PNG, panel PNG;
- examples; the paper citation and links.

New:

- a **cancel** button;
- a memory guard: estimate the bytes from the image header before decoding and warn or refuse when
  `navigator.deviceMemory` is too small;
- no upload at all: the page should say that the image never leaves the computer.

Build with Vite, relative base, so it can be served under any sub-path. The old **usage record** disappears.
Proposal for Xuan: an optional `GET` of an empty file with the outcome in the query string, visible only in the
nginx log. **Do not implement it without Xuan's decision.**

**Exit:**

- `npm run web:build` produces a folder that works from `python3 -m http.server` and from a sub-path;
- every committed frame calibrates in Chrome and Firefox with the same result as in Node;
- Playwright smoke test in `ts/bench/`.

### Phase 9 — Performance and memory

Measure with `ts/bench/` (Node, headless Chrome 147+ and Firefox 158+, the Playwright pattern of
`~/xuan/astrotools/unir-astro/bench/feasibility/run.mjs`).

Targets on the reference laptop (Ryzen 5 5625U):

| Case | Target |
|---|---|
| 12 Mpx JPEG, end to end in Chrome (file chosen → result shown) | ≤ 10 s |
| 77 Mpx FITS.gz (ALPACA) | ≤ 45 s and peak tab memory ≤ 2 GB |
| Download of the app (without examples, ECharts from the CDN) | ≤ 3 MB compressed |
| Hardest cascade case (FRIPON Cardiff, 6 steps) | ≤ 15 s |

Also try Safari (if a Mac is available) and an Android phone with a 12 Mpx frame, and record the results; they are
not blocking.

**Exit:** targets met, or the gap is explained in `STATUS.md`.

### Phase 10 — Deployment (Xuan decides)

The static build would replace the service at `https://lumaria.allandestars.com/ascal/`, which today is a Docker
container on minibox reached through an SSH reverse tunnel.

- Prepare `deploy/static/README.md` with the nginx `location` block (static files, `gzip` including
  `application/wasm`, long cache for hashed assets).
- **Do not switch the public service, stop the container or touch the EC2 without Xuan's explicit go-ahead.**
- Until then the Python web app stays as it is.

### Phase 11 — After parity (each needs §4.4)

Candidates noted during the feasibility study and the OJAp revision:

- refraction and saturation handling;
- a quality gate that scales with the number of pairs;
- an exact Euclidean distance map;
- deterministic tie-breaking (already a parity concern, see §8);
- `.fz` FITS;
- integration as a module in the astrotools editor;
- WebGPU for the convolution;
- a Node CLI.

## 7. Working conventions

- **Language.** Code, comments, commit messages and docs in English, as the rest of the repository. Talk to Xuan in
  Spanish.
- **`STATUS.md`.** Keep it current:
  - the phase in progress;
  - what passes and what does not (tables from `compare.ts`);
  - open questions for Xuan;
  - Python oddities found.
  - Each session starts by reading this plan and `STATUS.md`.
- **Commits.** Small commits per task; tests green at each commit. Do not commit frames or dumps of the test set
  (§3). The Python package must not change behaviour. If a helper in Python would make dumping easier, put it in
  `ts/parity/`, not in `ascal/`.
- **Pushing.** Push to `origin` (github.com/GonzalezFJR/ascal) when a phase is done or when Xuan asks. The
  credential stored on the laptop may be rejected (403). If so, ask Xuan for a token; do not try other accounts.
- **Heavy runs.** Running the full test set (77 Mpx frames) takes minutes. Run the 3 examples plus the small frames
  on every change, and the full set at the end of a phase.

## 8. Known risks and traps

| Risk | What to do |
|---|---|
| **Tie order.** numpy's unstable `argsort` decides which of several equal-count pose cells come first, and the order of equal fluxes. | Make TS deterministic (stable sort, ties broken by index). Check in Phase 0 whether any frame's accepted pose depends on a tie; if one does, compare from the `raster_pose` candidates onwards with the Python ones injected, and accept the end-to-end tolerance. |
| **Library versions change the reference.** | Pin (§3). Never regenerate the dumps with another environment without a note in `STATUS.md`. |
| **HoughCircles is hard to clone.** | It only matters for the frames that accept a Hough disc (list from Phase 0). Fallback: an opencv.js `imgproc` build. |
| **TRF details** (scaling, trust radius, termination) shift fits slightly. | Port the scipy source, not a textbook LM. Compare nfev and the iterates on a few cases. |
| **Float32 vs float64 differences** in sums over 77 Mpx. | Accumulate in float64. Keep image planes float32 where Python does. |
| **Browser memory and the 4 GB wasm limit** (only the codecs use wasm). | Planes are JS typed arrays: one 77 Mpx Float32 plane is 306 MB. Avoid more than three full planes at once; tile the background and convolution. |
| **JPEG decoders differ between browsers.** | Use the wasm libjpeg-turbo by default (§5.1). |
| **Older browsers are much slower** (Firefox 132 was 6.5× slower than 158 for wasm). | Document the minimum versions; test on current Chrome, Firefox and Safari. |
| **Licences.** LibRaw is LGPL-2.1 and libjpeg-turbo is BSD-style; the test-set frames are not ours. | Separate wasm modules with licence files; never commit frames other than `examples/images`. |
| **Scope creep** into improvements before parity. | §0 rule 2: log ideas in `STATUS.md` and come back after Phase 6. |
