# Status of the TypeScript port

Plan: [`PLAN.md`](PLAN.md). Update this file at the end of every work session.

## Current phase

**Phase 11 — after parity, scope done** (2026-12-08; scope chosen by Xuan: statistical quality gate, `.fz` FITS,
more camera raw formats; refraction dropped because Python already corrects it). Details and numbers in
[`IMPROVEMENTS.md`](IMPROVEMENTS.md):

- `.fz` (tile-compressed FITS) and the extra raw formats are done: bit-identical to astropy and rawpy on 20 synthetic
  `.fz` files, the two FITS frames of the test set recompressed, and 28 CC0 raw samples of 28 cameras (lossy DNG
  included, after adding libjpeg-turbo to the LibRaw build). They change no result for files Python reads.
- Statistical gate: evaluated on the whole cascade of the test set (1439 refinements) and dropped by Xuan. The current
  gate accepts no wrong pose, the five failing frames have no significant candidate (clouds, Moon, a non-fisheye
  camera), and the only change would be accepting two FRIPON frames earlier with fewer pairs.

With that, the Phase 11 scope chosen by Xuan is done.

**Phase 10 — deployment: prepared, waiting for Xuan** (2026-12-08). [`deploy/static/README.md`](../../deploy/static/README.md)
describes the build, the copy and the switch; [`deploy/static/nginx-ascal-static.conf`](../../deploy/static/nginx-ascal-static.conf)
is the `location` block (files served by nginx, `gzip` including `application/wasm`, one-year immutable cache for the
hashed `assets/`, `no-cache` for `index.html`). The block has not been checked with `nginx -t` (no nginx or Docker
access on this machine). The public service is untouched.

**Phase 9 — performance and memory: targets met on this machine** (2026-12-07; i5-12400F, Chrome 158, the
reference laptop of the PLAN, a Ryzen 5 5625U, is not available: Xuan should rerun `bench/smoke.ts` there).

| Case (browser, click to result) | PLAN target | Before Phase 9 | Now |
|---|---|---|---|
| 12 Mpx JPEG (ZRO) | ≤ 10 s | 11.7 s | 7.3 s |
| 77 Mpx FITS.gz (ALPACA) | ≤ 45 s, tab ≤ 2 GB | 47 s | 24 s, tab 1.47 GB (all Chrome processes 2.1 GB) |
| Download without examples | ≤ 3 MB compressed | — | about 1 MB compressed |
| FRIPON Cardiff (6 cascade steps) | ≤ 15 s | 8.7 s | 7.8 s |

Phase 8 (web app) is done: all 32 frames give Python's outcome in Chrome and in Firefox.
Phase 7 (results) is done: the TS result.json equals Python's and loads in the viewer.
Phase 6 (the parity milestone) was reviewed and approved by Xuan on 2026-12-07, with the fit tolerance below.

## Environment

- Reference venv: `ts/parity/setup_reference_venv.sh` → `ts/parity/.venv` with
  `ts/parity/requirements-reference.txt` (the versions of PLAN.md §3, all available on PyPI) and ascal installed
  editable without dependencies. Python 3.12.11.
- Node: 26.14.0 LTS, installed per user in `~/.local/node` (the machine had no Node). Use
  `export PATH=~/.local/node/bin:$PATH`.

## Reference dumps (Phase 0)

- `ts/parity/make_golden.py` runs one web-app job per case (`load_frame(keep_image=True, fwhm="auto")`,
  `calibrate`, `build_result`). It wraps the stage functions by monkeypatching and records every call with its
  inputs, outputs and parent call. Dumps are gzipped JSON (`*.json.gz`, about 3 MB per 12 Mpx frame). Arrays above
  50 000 elements go to the content-addressed cache `ts/parity/cache/` (gitignored; about 200 MB per frame) and
  appear in the dumps as shape, statistics and sha256.
- The cascade budget is set to 1e6 s for the reference, so the dumps do not depend on the speed of the machine.
- Tiled detection runs with `workers=1`, so its calls are recorded in-process. This gives the same result as the
  process pool.
- `ts/parity/make_golden_all.sh` runs the examples (→ `ts/parity/golden/`, committed). With `ASCAL_BENCH_DIR`
  it also runs the test set (→ `ts/parity/golden-local/`). `bench_cases.py` reads `manifest.csv` (checked on the real
  file; it also finds the FAT copies, where ':' in file names became '_').
- **Determinism:** two runs give identical dumps (`compare_golden.py`, which ignores timings) on the 3 examples. The
  dumps are also identical with single-threaded BLAS/OpenMP (what the script sets) and with the default thread
  counts.

## Baseline (`python ts/parity/baseline.py ts/parity/golden ts/parity/golden-local`)

The 3 examples and the 29 frames of the test set (`/media/xuan/C0D8-605D/dataset` on 2026-12-07; zro_0809 is in
both and appears once). Dumps of the test set: `ts/parity/golden-local/` (never committed), made with
`bench_cases.py` + `make_golden.py --images $ASCAL_BENCH_DIR`.

| Frame | Mpx | Outcome | Accepted step (disc / detection level / parity / prior) | Pairs | Median px | f px/rad | ψ ° | Tilt ° | Python time s | FWHM measured → kernel | Depends on | Tie at the top-3 cut |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| zro_0708 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 512 | 0.535 | 1005.37 | 161.057 | 3.700 | 8.68 | 2.81 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 36/46 cubes |
| zro_0728 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 252 | 0.454 | 1006.31 | 161.059 | 3.724 | 8.67 | 2.74 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 36/46 cubes |
| zro_0809 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 528 | 0.530 | 1005.53 | 161.055 | 3.752 | 8.8 | 2.79 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 42/46 cubes |
| dfn029_0619_1930 | 36.4 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 919 | 0.450 | 1735.88 | 184.866 | 2.178 | 28.21 | 5.24 → 6.82 | hough: no; redetect: no; presmooth σ: 0.0 | 33/46 cubes |
| eso_alpaca_20260912T0402 | 76.6 | calibrated | sky_disc / 0 / mirror / [-0.03, 0.0] | 453 | 1.205 | 2930.49 | 180.671 | 1.774 | 54.21 | 2.81 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 43/46 cubes |
| eso_mascot_20260912T0700 | 0.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 361 | 0.117 | 257.29 | 286.487 | 1.653 | 1.76 | 2.52 → 4.0 | hough: no; redetect: no; presmooth σ: 0.52 | 37/46 cubes |
| fripon_cardiff_0228T193215 | 1.3 | calibrated | sky_disc / 2 / mirror / [0.0, 0.0] | 34 | 0.300 | 339.11 | 315.402 | 2.622 | 10.85 | 3.19 → 4.14 | hough: no; redetect: [6.21, 8.28]; presmooth σ: 0.0 | 247/276 cubes |
| fripon_honiton_0228T193223 | 1.2 | calibrated | circumscribed / 0 / mirror / [-0.03, 0.0] | 84 | 0.421 | 339.02 | 339.574 | 6.391 | 4.91 | 2.26 → 4.0 | hough: no; redetect: no; presmooth σ: 0.58 | 79/92 cubes |
| fripon_manchester_0228T192247 | 1.3 | calibrated | sky_disc / 1 / mirror / [-0.03, 0.0] | 38 | 0.564 | 346.05 | 8.457 | 1.036 | 4.75 | 2.54 → 4.0 | hough: no; redetect: [6.0]; presmooth σ: 0.85 | 83/92 cubes |
| fripon_manchester_0301T044410 | 1.3 | error | calibration: no hypothesis passed the quality gate: too few stars (clouds | - | - | - | - | - | 22.75 | 2.56 → 4.0 | hough: no; redetect: [6.0, 8.0]; presmooth σ: 0.0 | 641/690 cubes |
| jq1233_1002T2036 | 6.4 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 465 | 0.779 | 1064.71 | 353.706 | 4.893 | 6.34 | 5.12 → 6.65 | hough: no; redetect: no; presmooth σ: 0.0 | 37/46 cubes |
| jq241_1004T0743 | 1.3 | calibrated | sky_disc / 0 / direct / [0.0, 0.0] | 504 | 0.391 | 586.64 | 179.765 | 0.689 | 2.93 | 3.49 → 4.54 | hough: no; redetect: no; presmooth σ: 0.0 | 34/46 cubes |
| jq2592_1003T1916 | 3.1 | calibrated | sky_disc / 0 / direct / [0.0, 0.0] | 566 | 0.333 | 498.85 | 106.440 | 1.111 | 3.91 | 2.39 → 4.0 | hough: no; redetect: no; presmooth σ: 0.79 | 41/46 cubes |
| jq2745_0921T0053 | 12.3 | calibrated | circumscribed / 1 / direct / [0.0, 0.0] | 317 | 0.451 | 1850.05 | 88.845 | 4.391 | 20.14 | 4.02 → 5.23 | hough: no; redetect: [7.85]; presmooth σ: 0.0 | 155/184 cubes |
| jq2825_1003T1928 | 12.3 | error | calibration: no hypothesis passed the quality gate: too few stars (clouds | - | - | - | - | - | 42.93 | 3.27 → 4.25 | hough: no; redetect: [6.38, 8.5]; presmooth σ: 0.0 | 596/690 cubes |
| jq2933_1003T2111 | 12.6 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 988 | 0.360 | 1282.41 | 1.956 | 0.575 | 9.46 | 3.45 → 4.48 | hough: no; redetect: no; presmooth σ: 0.0 | 37/46 cubes |
| jq3315_1003T1901 | 1.3 | calibrated | circumscribed / 0 / direct / [-0.03, 0.0] | 387 | 0.371 | 408.17 | 286.849 | 3.587 | 4.35 | 2.52 → 4.0 | hough: no; redetect: no; presmooth σ: 0.66 | 75/92 cubes |
| jq3561_1003T1902 | 3.1 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 269 | 0.425 | 574.15 | 2.217 | 2.819 | 3.85 | 3.69 → 4.79 | hough: no; redetect: no; presmooth σ: 0.0 | 37/46 cubes |
| jq3689_0913T2302 | 12.3 | error | calibration: no hypothesis passed the quality gate: too few stars (clouds | - | - | - | - | - | 27.76 | 2.55 → 4.0 | hough: no; redetect: [6.0, 8.0]; presmooth σ: 0.0 | 364/414 cubes |
| jq3768_1003T2126 | 12.3 | calibrated | sky_disc / 0 / direct / [0.0, 0.0] | 331 | 0.615 | 987.21 | 33.801 | 6.504 | 8.3 | 3.23 → 4.2 | hough: no; redetect: no; presmooth σ: 0.0 | 34/46 cubes |
| jq3775_0910T2327 | 8.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 714 | 1.243 | 1277.57 | 174.299 | 1.396 | 8.98 | 3.48 → 4.52 | hough: no; redetect: no; presmooth σ: 0.0 | 38/46 cubes |
| jq3787_1003T2002 | 11.9 | error | calibration: no hypothesis passed the quality gate: too few stars (clouds | - | - | - | - | - | 30.9 | 3.78 → 4.91 | hough: no; redetect: [7.37, 9.82]; presmooth σ: 0.0 | 335/414 cubes |
| jq4171_1003T2130 | 3.2 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 699 | 0.483 | 637.43 | 71.558 | 6.233 | 3.81 | 2.61 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 37/46 cubes |
| jq4191_1002T1923 | 12.3 | calibrated | circumscribed / 0 / direct / [-0.03, 0.0] | 353 | 0.706 | 1192.53 | 337.888 | 3.343 | 10.19 | 2.97 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 84/92 cubes |
| jq4627_1002T1842 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 398 | 0.391 | 1007.96 | 4.555 | 2.239 | 8.55 | 2.68 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 41/46 cubes |
| jq4685_1004T0145 | 12.3 | error | calibration: no hypothesis passed the quality gate: too few stars (clouds | - | - | - | - | - | 28.22 | 2.65 → 4.0 | hough: no; redetect: [6.0, 8.0]; presmooth σ: 0.0 | 516/552 cubes |
| jq4825_1004T0107 | 9.8 | calibrated | circumscribed / 1 / direct / [-0.03, 0.0] | 275 | 0.424 | 1006.25 | 87.638 | 13.441 | 16.3 | 3.64 → 4.73 | hough: no; redetect: [7.1]; presmooth σ: 0.0 | 167/184 cubes |
| jq4856_1003T2029 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 458 | 0.850 | 1189.86 | 101.208 | 0.729 | 10.56 | 4.87 → 6.34 | hough: no; redetect: no; presmooth σ: 0.0 | 33/46 cubes |
| klcam_domea | 18.1 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 828 | 0.391 | 1019.22 | 83.722 | 1.782 | 12.46 | 4.72 → 6.13 | hough: no; redetect: no; presmooth σ: 0.0 | 38/46 cubes |
| lt_skycama_20260115T2311 | 1.4 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 652 | 0.261 | 336.28 | 58.302 | 1.429 | 3.33 | 2.58 → 4.0 | hough: no; redetect: no; presmooth σ: 0.89 | 38/46 cubes |
| mmto_20260913T0829_fits | 2.0 | calibrated | sky_disc / 0 / mirror / [-0.03, 0.0] | 745 | 0.215 | 478.69 | 178.966 | 1.120 | 3.46 | 2.59 → 4.0 | hough: no; redetect: no; presmooth σ: 0.83 | 32/46 cubes |

Notes on the test set: the 5 errors are 5 of the 6 frames the manifest marks unsuitable; the sixth (jq4825) calibrates
with ascal 1.0 (275 pairs, 0.42 px, circumscribed disc after one redetection). No frame accepts a Hough disc. Frames
that depend on the later cascade steps: mirrored parity (ALPACA, MMTO, the three FRIPON), the circumscribed disc
(Honiton, jq2745, jq3315, jq4191, jq4825), redetection (Cardiff twice, Manchester, jq2745, jq4825), presmoothing
(MASCOT, Honiton, Manchester, jq2592, jq3315, LT, MMTO). Tiled detection: DFN (36 Mpx), KLCAM (18 Mpx), ALPACA (77 Mpx).

Findings:

- **Ties in the pose count cube are the rule, not the exception.** In most of the 46 cubes per frame (up to 641 of
  690 on a frame that goes through every step), the 3rd and 4th cells of `np.argsort(best, axis=None)[::-1]` have
  the same count, so *which* `raster_pose` candidates appear depends on numpy's tie order. Phase 6 solved this
  without injecting the Python candidates (PLAN §8): `best` is int16, which numpy sorts with its generic introsort
  (no SIMD argsort for 16-bit types), and `numeric/npsort.ts` ports it, so the TS candidates come out in numpy's
  order, ties included.
- `disc_hypotheses` always runs the Hough candidates (when the image is kept), even when the first disc is
  accepted. Their result only matters when the cascade reaches them.

## Parity by stage

`npm run parity -- --stage <names>` (from `ts/`). Unit tests against Python values: `npm test` (expected values
from `ts/parity/unit/make_unit.py`).

Run of 2026-12-07 on the 3 examples and the 29 test-set frames (`ASCAL_BENCH_DIR=/media/xuan/C0D8-605D/dataset npm
run parity -- --all --report parity/report-local.md`, about 25 min; the report is gitignored).

| Stage | Examples (3) | Test set (29) | Notes |
|---|---|---|---|
| catalog | PASS (max 1.3e-12°) | PASS (max 7.2e-12°) | every `sky_stars` list of the run: same stars and order |
| model | PASS | PASS (24 calibrated frames) | dict round trip identical; derived values ≤ 2.3e-13; unit grid ≤ 1e-8 px on 10 models (mirror, decentering, tilt, 3 radial terms) |
| calibration.json | PASS | — | TS writes the bytes of Python's `json.dumps(indent=1)` (`pyjson.ts`); only derived values may differ in the last bit |
| fit (TRF) | PASS | PASS with 12 approved exceptions | 1831 fits: 12 beyond max(1e-5, 4 × noise), largest difference 2.6e-3 px; see "Fit tolerance" |
| decode | PASS | PASS | JPEG, PNG, FITS, FITS.gz and the DFN NEF: sha256 of the float32 plane identical |
| time | PASS | PASS | every `read_exif` and `frame_time` call of the run |
| disc | PASS | PASS | `sky_disc` and the detection mask (`disc_mask`) identical |
| background | PASS | PASS | every Background2D call (135), tiles included: box statistics, meshes, medians, full background identical |
| daofind | PASS | PASS | every DAOStarFinder call (135): all columns identical; mag and daofind_mag are not ported (unused) |
| fwhm | PASS | PASS | every `curve_fit` of `estimate_fwhm`: popt, nfev and ier identical; `estimate_fwhm` identical |
| hough | PASS | PASS | `HoughCircles`, its input image, `robust_disc_candidates` and `disc_hypotheses` identical (the 2 × 2 area resize had to follow OpenCV's SIMD order, see notes). `HoughCircles` takes up to 2 s (Phase 9) |
| detections | PASS | PASS | every `detect_stars` call (tiled: DFN, KLCAM, ALPACA) and `load_frame` from the file: identical. 12 Mpx: TS 5.6–6.2 s vs Python 6.5–6.8 s; DFN 36 Mpx: 21.8 vs 25.4 s (single thread) |
| pose (DistMap, raster_pose) | PASS | PASS | every pose count cube identical (204 searches × 23 cubes) and the candidates identical, ties in numpy's order |
| quickpose | PASS | PASS | same scores; fitted positions within the fit tolerance (max d/noise 1.08) |
| associate | PASS | PASS | identical pairs (alt/az within the catalogue tolerance) |
| refine | PASS | PASS | 178 refinements: identical pairs and masks, models ≤ 2.5e-5 px; the rejected ones raise Python's message |
| gate | PASS | PASS | identical decisions and messages |
| cascade (end to end, §4.3) | PASS | PASS | outcome, accepted step, pairs, median, rms and model identical within tolerance on every frame (models ≤ 6.1e-6 px); the 5 error frames raise Python's error. MASCOT: two radial priors converge to the same fit and the last bit of the score picks a different label (same pairs and model) |
| result (build_result) | PASS | PASS | fed with Python's calibration and frame: result.json identical in structure and entries, every number within one unit of its rounding (unrounded statistics within 1e-9); the detections layer is compared as a set (its order of equal fluxes comes from x86-simd-sort). pairs.csv is byte-identical to the worker's f-string on the same result |
| result.json end to end | PASS | PASS | in the cascade stage: the result.json of the TS calibration against Python's, same entries, coordinates ≤ 2.4e-7 px |
| extra | PASS | — | several frames with decentering, `initial` (direct and mirrored) and `evaluate` (with and without the photometric gate) on the examples, against `ts/parity/golden/extra.json.gz` (`make_extra.py`) |

Numerical primitives (`npm test`, expected values from `make_unit.py`, synthetic inputs):

| Primitive | File | Result |
|---|---|---|
| cKDTree build and k-NN query (k = 1, 2, 10; leafsize 10, 16; duplicates; k > n) | `numeric/kdtree.ts` | identical: build permutation (`tree.indices`), distances and indices |
| astropy `SigmaClip(3, 10)` fast path; `np.nanmedian`, `np.nanstd` on float32 | `numeric/stats.ts` | identical bounds, clipped pixels, medians, std |
| numpy pairwise sums (float32, float64) | `numeric/stats.ts` | identical |
| `ndimage.convolve` (constant), `maximum_filter` (box), `generic_filter(nanmedian, 3×3, NaN)` | `numeric/ndimage.ts` | identical |
| B-spline prefilter (reflect) and photutils' zoom interpolator (`grid_mode`, crop, clip) | `numeric/ndimage.ts` | coefficients ≤ 1e-12; output identical (float32) |
| Background2D mesh IDW fill (`ShepardIDWInterpolator`, 10 neighbours) | `numeric/idw.ts` | identical |
| `curve_fit` (MINPACK `lmdif`) on 60 synthetic star cut-outs | `numeric/lm.ts` | identical popt and nfev (with glibc's exp) |
| glibc `exp` (FMA variant) and float64 `fma` | `numeric/libm.ts` | identical to `np.exp` on 641 000 values and to libm's `fma` on 200 000 triples |
| DAOStarFinder kernel, catalog; `detect_stars` with tiles; `estimate_fwhm` (synthetic star fields) | `detect/daofind.ts`, `detect/stars.ts` | identical |
| glibc `log1p` (FMA variant); correctly rounded `hypot` (= Python's `math.hypot`) | `numeric/libm.ts` | identical on 720 000 / 250 000 values |
| `np.percentile` of float32 (float64 result, `b − a` in float32) | `numeric/stats.ts` | identical |
| GaussianBlur uint8 (fixed point), Sobel 3×3, Canny, `HoughCircles`; `robust_disc_candidates` on synthetic discs | `cv/gauss.ts`, `cv/hough.ts`, `detect/hough.ts` | identical |

### Input (Phase 4)

`ts/io`, tested by `npm test` against `ts/parity/unit/make_io.py` (71 synthetic files in `ts/parity/unit/files/`,
170 KB, committed). Every case is bit-identical (sha256 of the float32 plane, or equal values):

| Input | File | Cases | Notes |
|---|---|---|---|
| JPEG | `jpeg.ts` + `wasm/jpeg.wasm` | 4:2:0, 4:2:2, 4:4:4, progressive, restart markers, grey | libjpeg-turbo 3.1.2 (OpenCV 5.0.0.93's), no SIMD, built by `vendor/libjpeg-turbo/build.sh` |
| PNG | `png.ts` | 1/4/8/16-bit grey, 8/16-bit RGB and RGBA, grey+alpha, palette, tRNS, Adam7 | OpenCV's channel layout (tRNS → 4 channels) |
| TIFF | `tiff.ts` | 8/16-bit grey and RGB, 8-bit RGBA, float32 grey; none/LZW/Deflate/PackBits; predictor 2 (LZW) | tiled files are decoded but no test file has tiles yet. Subset: palette, MinIsWhite, bi-level, separate planes, JPEG compression and orientations other than top-left fail with an explicit error. 8-bit RGBA is premultiplied as libtiff's RGBA interface does |
| FITS | `fits.ts` | BITPIX 8/16/32/−32/−64, BZERO/BSCALE, unsigned 16-bit, BLANK, NaN, colour cubes, first HDU without data, `.gz` | astropy's scaled dtypes (float32 for BITPIX 8/16) |
| Camera raw | `raw.ts` + `wasm/raw.wasm` | 9 synthetic DNGs: 4 CFA patterns, black/white levels with AsShotNeutral, 12-bit packed, orientations 3 and 6, odd size | LibRaw 0.22.1 (byte-identical to rawpy 0.27.1's bundled copy) with rawpy's exact parameters, built by `vendor/libraw/build.sh`. Also checked by hand: a 65 536-value ramp (the whole 16-bit gamma curve) and all 8 orientations are identical. **Real frame:** the DFN NEF (Nikon, 36 Mpx) of the test set is identical |
| EXIF | `exif.ts` | JPEG APP1, PNG eXIf, TIFF IFD0; IFD0 fallbacks; bad dates; rationals; strings | Pillow 12's semantics, Python's try-block order |
| time | `time.ts` | file-name timestamps, EXIF, FITS DATE-OBS (+TIME-OBS), explicit times, IANA zones (DST gap and overlap in Madrid and New York, Kolkata, Chatham) | zoneinfo's `fold=0` via `Intl` |

Notes:

- Both wasm codecs build with Emscripten 7.0.3, either in Docker (the default, as PLAN §5.1 says) or with a local
  emsdk (`EMSDK=~/.local/emsdk`; the libjpeg-turbo build also needs `cmake` on `PATH`). This machine's user cannot
  use Docker, so the committed `.wasm` files come from the local emsdk.
- The LibRaw build follows rawpy's Linux wheel (zlib, X3F tools, Raspberry Pi support) without OpenMP, LCMS and
  JasPer, which do not change this output, and without libjpeg: lossy DNG and old Kodak JPEG raws fail with an
  error where rawpy would read them. rawpy opens a path (`open_file`); the port opens the bytes (`open_buffer`).
- astrotools' LibRaw build (PLAN §5.1) was not on this machine; the wrapper (`vendor/libraw/ascal_raw.cpp`) was
  written from rawpy's `Params` and `apply_params`, error checks included (`error_count`).
- The PLAN's test frame for raw (DFN NEF) decodes bit-identically (2026-12-07). Other raw formats (CR2, CR3, ARW,
  RAF, ORF, RW2) have not been seen yet.

### Fit tolerance

PLAN §4.2 asks for `fit` within 1e-5 px of Python. That cannot be met by any port, because Python itself does not
meet it against itself: perturbing the detected positions by one ulp (8 patterns, `nextafter` up or down) moves
Python's fitted model by up to 2.3e-4 px on the examples. The fits are flat in some directions (f, k and the tilt
trade off), so last-bit differences in the residuals (V8's `sin`, `cos`, `atan2` are not glibc's) move the solution
along the flat valley. The parity stage measures this noise for each fit (in TS, with the same 8 patterns) and
accepts `max(1e-5 px, 4 × noise)`.

On the whole test set (1831 fits) 12 fits on 5 frames go beyond that: 3 inside one `robust_fit` of DFN (3e-5 px
with a measured noise of 3–6e-6 px) and 9 on fits of wrong poses in the frames that end in an error (up to 2.6e-3 px;
there the 8 perturbations happen not to move the fit, so the measured noise is 0). None changes a pair, a mask, a
gate decision or an outcome: `refine` (1e-4 px) and the end-to-end rows pass on every frame. **Decision (Xuan,
2026-12-07):** the tolerance `max(1e-5 px, 4 × noise)` is approved and these 12 cases are accepted as explained.

### Notes from Phase 5

- **np.exp is glibc's exp, and V8's Math.exp differs from it** in about a quarter of the DAOStarFinder kernel
  values. `numeric/libm.ts` ports glibc 2.39's `exp` as the IFUNC selects it on CPUs with FMA and AVX2
  (`__exp_fma`): the contractions were read from the disassembly, the table and constants extracted from
  `libm.so.6`. JS has no `Math.fma`; `fma()` uses error-free transformations and corrects the one case they get
  wrong (an exact tie in the high part), with a BigInt path near overflow and underflow. 0.19 µs per `exp`.
  With it, every `curve_fit` of `estimate_fwhm` is bit-identical. **The reference is CPU-dependent:** on a CPU
  without FMA glibc picks the SSE2 copy, and its results can differ in the last bit. The same holds for OpenCV's
  GaussianBlur (vector code with FMA on AVX2 machines, see below).
- numpy's reductions, measured: a sum over `axis=(1, 2)` of a cut-out stack is a pairwise sum over the C-order
  pixels of each cut-out, even for non-contiguous slices (the iterator buffers them); a single-axis sum is pairwise
  along the inner axis and sequential along an outer one.
- NEP 50 matters in DAOStarFinder: `roundness1` is float32, so the Python bounds (−0.7, 0.7) are cast to float32
  before comparing. The same happens to `c.max() >= saturation` in `estimate_fwhm` (a float32 scalar against a
  Python float), and `c.max() - b0` is a float32 starting value of `curve_fit`.
- photutils 3.0 finds peaks with `min_separation = 2.5 fwhm` (`_fast_circular_peaks`: two box maximum filters
  and a ring check), not with the kernel footprint. With a non-integer radius, `np.arange(-r, r + 1)` gives an
  even, asymmetric footprint; the port follows it.
- `maximum_filter` now uses van Herk/Gil-Werman (scipy's result for non-NaN data; lines with NaN keep the plain
  scan). It was 10× slower before.
- GaussianBlur float32 (presmooth, sky disc): the per-loop FMA model of OpenCV's vector and scalar loops on this
  CPU (AVX2) is in `cv/gauss.ts`. findContours (OpenCV 5's `contours_new.cpp`) and minEnclosingCircle (float32
  Welzl with `cv::RNG` shuffling) are ports of the C++.
- `load_frame` with `presmooth="auto"` measures the FWHM twice on the same plane when no smoothing is applied;
  the port reuses the first measurement (same result).
- Tiled detection (above 16 Mpx) is covered by the synthetic unit cases only: no committed example is that large.
- Hough: numpy 2.5's `np.percentile` returns float64 for a float32 array, so the log stretch runs in float64 with
  glibc's `log1p` (its FMA variant, ported like `exp`), not `log1pf`. The uint8 GaussianBlur is OpenCV's exact
  fixed-point path (error-diffusion 8.8 kernel). `HoughCircles` is serial in TS; OpenCV's threads only split
  integer accumulations and its sorts have total orders, and Python gives the same circles with 1 or 8 threads
  and with IPP on or off (IPP's Canny equals OpenCV's own here). hough.cpp is compiled for the SSE3 baseline, so
  its float arithmetic has no FMA.
- `np.hypot` (glibc) is not correctly rounded: on quarter-pixel offsets it differs from the exact square root in
  0.6 % of the cases. `robust_disc_candidates` uses the exact square root; the results can differ only when a
  distance is within 1 ulp of a ring threshold (expected about 1e-4 times per frame, moving one pixel in a median
  of thousands). Python's `math.hypot` is correctly rounded and V8's `Math.hypot` is not (`libm.hypot` replaces it).

### Notes from Phase 6

- `cv2.distanceTransform(DIST_L2, 3)` runs IPP's `ippiDistanceTransform_3x3_8u32f` in opencv-python, not
  OpenCV's fixed-point code (which `cv/distance.ts` also ports, checked with IPP off). IPP's result is close to a
  float32 chamfer but not identical (1–3 ulp on far pixels: it propagates along rows with fewer roundings). The pose
  search only compares the map with a tolerance, so `cascade.ts` uses the float32 chamfer; every count cube of the
  run is identical.
- numpy's `argsort` of the int16 count cube uses its generic introsort (numpy has SIMD argsort for 32 and 64-bit
  types only); `numeric/npsort.ts` ports it, and the pose candidates come out in Python's order, ties included.
  `np.argsort(-flux)` (float64, x86-simd-sort) is not ported: the TS order breaks flux ties by index. No frame had a
  flux tie at the 250/400/1500 cuts (the associate and pose rows are identical).
- Python's `format(x, ".2f")` rounds exact binary ties to even while JS `toFixed` rounds them up; the gate and
  refine messages are re-read by `_tight_but_short`, so `pyFixed` reproduces Python.
- The mirrored frame of the cascade uses the disc hypothesis of the direct frame (Python oddity, kept): for a
  mirrored parity the disc centre is not mirrored. It does not matter for centred discs.
- The radial prior reported by `calibrate_fast` is the one whose refinement scores best; when two priors converge
  to the same fit (MASCOT: scores 1054.64695 and 1054.64686) the choice follows the last bits of the fit.
- `cv2.resize(INTER_AREA)` by exactly 2 × 2 on float32 takes a SIMD path that sums (r00 + r01) + (r10 + r11) for
  the first `w - w % 4` outputs of each row (LT's Hough input); `resizeAreaF32` now does the same.
- `jq4825` is marked unsuitable in the manifest but calibrates with ascal 1.0; TS does the same.

### Notes from Phase 7

- `build_result` runs outside `config.options(elev=...)` in the worker, so its catalogue and constellation layers
  are refracted with elev 0 (the calibration itself uses the site's elevation). The port does the same; with the
  site's elevation 3 to 4 catalogue stars at the edge of the sensor change.
- The summary panel (`panel.ts`) is an SVG with the frame embedded as a PNG data URL (`displayImage` + `io`'s
  `encodePng`). Same layout and content as `plots.calibration_panel`, not pixel-identical (PLAN §5.6). Rasterised
  with headless Chrome for the check; in the web app the browser draws it (and can export it as PNG through a canvas).
- The viewer was checked with the TS result of zro_0708 behind a small static server that mimics `api/config` and
  `api/examples/<id>/...`: layers, tables and charts render as with Python's result.
- `display.jpg` (the colour frame for the viewer) is not ported: in the browser the original image (or a stretched
  plane for FITS and raw) is drawn directly. That is a Phase 8 task.

### Notes from Phase 8

- Browser timings from the click to the result, this machine (i5-12400F, single worker): 12 Mpx JPEGs 9–12 s in
  Chrome and Firefox; small FITS 2–7 s; DFN NEF (36 Mpx) 29 s; KLCAM (18 Mpx) 14 s;
  ALPACA (77 Mpx FITS.gz) 47 s; the slowest cascades (jq2745, jq4825) 21–24 s; the error frames 16–48 s.
- The display image keeps Python's stretch (`_display_image`), red sky background included on the ZRO frames.
  It is encoded with the libjpeg-turbo wasm module, which now also exports an encoder (507 KB instead of 275 KB;
  decoding unchanged, the decode stage is still bit-identical on the 32 frames).
- Download of the app without examples: about 1.9 MB, 0.9 MB compressed (worker 487 KB, raw.wasm 789 KB,
  jpeg.wasm 507 KB, page 52 KB); ECharts comes from the CDN as before.
- Memory guard: the pixel count is read from the header (JPEG SOF, PNG IHDR, TIFF IFD0, FITS NAXIS, decompressing the
  start of .gz files); raw files use the file size (their first IFD is a thumbnail). About 28 bytes per pixel; above
  3.5 GB the page refuses, above half of `navigator.deviceMemory` it asks.
- The share link only exists for examples: a calibration made in the tab has no URL (nothing is stored anywhere).
- The usage record of the Python service is not implemented (PLAN: Xuan decides).

### Notes from Phase 9

None of these changes alters a result (PLAN §4.4: faster, every stage still within tolerance; the parity run after
them is bit-identical where it was before). Parity after the changes: stages background, daofind, fwhm, detections,
hough, pose, quickpose, refine, cascade and result on all 32 frames, 1221 PASS / 0 FAIL; after the tile split,
detections and cascade again on the seven largest frames, 77 PASS / 0 FAIL.

- The Hough candidates of `disc_hypotheses` are computed only when the cascade reaches them (`discHypothesesLazy`):
  the first three hypotheses never depend on them, and most frames are accepted on the first disc (about 1.2 s).
- `ndimage.convolve` accumulates tap by tap over a whole row (each pixel still adds its taps in NI_Correlate's
  order; with cval = 0 the taps outside the image add ±0 and are skipped).
- `maximum_filter`: the column pass runs over vertical strips read row by row (van Herk/Gil-Werman), the strided
  scan stays for data with NaN.
- Large float32 medians (the MAD of the whole frame) use an exact radix selection on the float32 bits; the Wirth
  selection stays where its reordering matters (astropy's sigma clip).
- `raster_pose`: a hit map of the distance map and precomputed row offsets.
- `detect_stars`: typed arrays instead of growing JS arrays; the display stretch uses a lookup table.
- Tiled detection (frames above 16 Mpx) runs its tiles in up to 3 workers in the browser (`detectFrameAsync`,
  `web/src/tile-worker.ts`), as Python's process pool does; `tileJobs`/`mergeTiles` are shared with the serial path,
  so the result is the same (DFN 24 → 16 s, KLCAM 14 → 8 s, ALPACA 36 → 24 s).
- Node (precompute, parity) keeps the serial path: 12 Mpx ZRO job 11.4 → 6.9 s, ALPACA 37.6 s with a peak RSS of
  0.97 GB.

## Open questions for Xuan

- `git push` from this machine returns 403: Xuan will provide a token later.
- Phase 10: when to switch the public service to the static build, and where its files go on the EC2 (the block
  assumes `/var/www/ascal/`).
- The usage record stops with the static build (the server never sees a job): replace it or not.
- Rerun `node ts/bench/smoke.ts --bench` on the reference laptop (Ryzen 5 5625U) for the Phase 9 targets.
- The reference depends on the CPU (glibc's exp and OpenCV's blur use FMA on AVX2 machines): the dumps should be
  made on a machine with AVX2 + FMA, as this one (i5-12400F).

## Notes from Phase 3 (things the plan got wrong or did not say)

- photutils 3.0 filters the background mesh with `generic_filter(nanmedian, mode="constant", cval=NaN)`, not
  mode "reflect" as PLAN §5.3 says. The port follows the code.
- Background2D's IDW queries 10 neighbours on an integer grid, so equal distances are the rule and which boxes are
  used depends on cKDTree's tie order. `kdtree.ts` therefore ports cKDTree itself (median split with libstdc++'s
  `nth_element` and `partition`, scipy's heaps and traversal), not a grid search. The same tree serves
  `unique_mutual` and `frame_zero_point`.
- astropy's sigma clip computes the median with Wirth's in-place selection and then sums the mean in the order that
  selection leaves; `stats.ts` reproduces it, so the bounds are bit-identical.
- scipy's C translation of MINPACK `qrfac` reads one element past the column when it recomputes a column norm
  (`enorm(m - j, ...)` from row j + 1). `lm.ts` reproduces it (the extra element is the first of the next column).
- C's `fmax`/`fmin` ignore NaN while `Math.max`/`Math.min` propagate it, and `Math.max` treats signed zeros
  differently from C ternaries. The ports keep C's comparisons; Biome's `useMathMinMax` rule is off for that reason.

## Python oddities found during the port

Both are harmless and were left as they are (PLAN §0 rule 1):

- `ascal/data/hipparcos_mag65.json` has 4 stars with `NaN` RA/Dec (HIP 55203 Alula Australis, 78727, 115125,
  31067: Hipparcos entries without an astrometric solution of their own). They drop out because `NaN >= min_alt` is
  false. The TS port keeps them as NaN so that the order is the same.
- `CameraModel.theta` (Newton, 30 iterations) does not converge for radii beyond the maximum of r(θ): it
  oscillates and returns a value that depends on the last bit. This only affects `unproject` of pixels outside the
  image circle of the model.

## Log

- 2026-12-07 — Plan, feasibility study and scripts committed.
- 2026-12-07 — Phase 0: reference venv, `make_golden.py`, determinism check, baseline for the 3 examples.
- 2026-12-07 — Phase 1: npm workspace in `ts/` (TypeScript 7, Vitest 5, Biome 2; Node runs the `.ts` sources
  directly, so parity needs no build), data generator, parity harness.
- 2026-12-07 — Phase 2: `catalog.ts`, `model.ts`, `config.ts`, `time.ts` (instants in µs, as Python's datetime),
  `numeric/pymath.ts` (numpy's `arange` length rule, `percentile`, `rint`, Python's `round` and `repr`), `pyjson.ts`.
- 2026-12-07 — Phase 3: TRF least squares (`lsq.ts`, `linalg.ts`, `fit.ts`), MINPACK `lmdif` (`lm.ts`), cKDTree
  (`kdtree.ts`), astropy sigma clip and numpy reductions (`stats.ts`), ndimage filters and spline zoom
  (`ndimage.ts`), Shepard IDW (`idw.ts`). Everything except the two fitters is bit-identical on the unit cases.
- 2026-12-07 — Phase 4: `ts/io` (JPEG wasm, PNG, TIFF subset, FITS, LibRaw wasm, EXIF, time). Bit-identical on
  71 synthetic files and on the decode and time stages of the 3 examples.
- 2026-12-07 — Phase 5 (part 1): sky disc (resize, GaussianBlur, findContours, minEnclosingCircle) and
  Background2D, bit-identical on the 3 examples.
- 2026-12-07 — Phase 5 (part 2): glibc exp and fma (`libm.ts`), DAOStarFinder (`daofind.ts`), `detect_stars`,
  tiles, `estimate_fwhm` (`stars.ts`), `load_frame`'s image part and `redetect` (`frame.ts`). Bit-identical on the 3
  examples and on synthetic star fields.
- 2026-12-07 — Phase 5 (part 3): glibc log1p, correctly rounded hypot, `np.percentile` on float32, uint8
  GaussianBlur, Sobel, Canny, `HoughCircles`, `robust_disc_candidates`, `disc_hypotheses`; `load_frame` checked
  from the file. Phase 5 done on the examples.
- 2026-12-07 — Test set dumps (29 frames) and baseline. Phase 6: `match.ts`, `calibrate.ts`, `cascade.ts`,
  `npsort.ts`, `cv/distance.ts`; parity stages pose, quickpose, associate, refine, gate, cascade, extra. All stages
  pass on the 32 frames except 12 single fits (fit tolerance question). The DFN NEF decodes bit-identically (closes
  the Phase 4 raw row). Parity milestone.
- 2026-12-07 — Phase 6 approved by Xuan (fit tolerance included). Phase 7: `result.ts`, `panel.ts`, `io/pngenc.ts`,
  public API in `core/src/index.ts`; parity stage result; the TS result.json loads in the current viewer.
- 2026-12-07 — Phase 8: `ts/web` (static app, worker, Cancel, memory guard, static examples from
  `web/scripts/precompute.ts`), JPEG encoder in the wasm build, `bench/smoke.ts`; all 32 frames calibrate in Chrome
  with Python's outcome, the examples also in Firefox.
- 2026-12-07 — Phase 9: lazy Hough, row-wise convolution and max filter, radix medians, pose hit map, parallel tiles in
  the browser; the PLAN targets are met on this machine (12 Mpx 7.3 s, ALPACA 24 s and 1.47 GB, Cardiff 7.8 s); parity 1221 / 0.
- 2026-12-08 — Phase 10 prepared: `deploy/static/` (README and nginx block); nothing deployed.
- 2026-12-08 — Phase 11: `.fz` reading (`io/src/fitsz.ts`), libjpeg-turbo in the LibRaw build, six more raw
  extensions, raw sample check against rawpy (28/28 identical); statistical gate surveyed and not implemented.
- 2026-12-08 — Statistical gate dropped (Xuan).
- 2026-12-08 — Page design (Xuan): landing, calibration and About views, English/Spanish, a queue of frames with the
  site and time read from FITS/EXIF/GPS (`io/src/meta.ts`), calibration together (`runJointJob`), four live examples
  (ZRO, DFN converted to JPEG, FRIPON Cardiff and Honiton). Checked in Chrome; calibration results unchanged.
