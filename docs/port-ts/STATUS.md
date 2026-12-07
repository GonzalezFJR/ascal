# Status of the TypeScript port

Plan: [`PLAN.md`](PLAN.md). Update this file at the end of every work session.

## Current phase

**Phase 5 — detection: done on the 3 examples** (test set pending, as for every phase). sky disc, Background2D,
DAOStarFinder, `detect_stars` (tiled included), `estimate_fwhm`, `load_frame` from the file, `redetect`, the Hough
disc candidates and `disc_hypotheses` are bit-identical. Next: Phase 6 (matching, fitting and the cascade).
Phases 0–4 are done for the 3 committed examples (Phase 4: real raw frames pending). The test-set part of Phase 0 is
pending: the test set is not on the machine used on 2026-12-07 (see below). The Phase 3 exit criterion (TRF on every
`refine.json` fit) passes with a redefined tolerance that needs Xuan's approval (see "Fit tolerance").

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
  it also runs the test set (→ `ts/parity/golden-local/`). `bench_cases.py` reads `manifest.csv`; it was written
  without seeing the file, so its column aliases may need adjusting.
- **Determinism:** two runs give identical dumps (`compare_golden.py`, which ignores timings) on the 3 examples. The
  dumps are also identical with single-threaded BLAS/OpenMP (what the script sets) and with the default thread
  counts.

## Baseline (examples; `python ts/parity/baseline.py ts/parity/golden`)

| Frame | Mpx | Outcome | Accepted step (disc / detection level / parity / prior) | Pairs | Median px | f px/rad | ψ ° | Tilt ° | Python time s | FWHM measured → kernel | Depends on | Tie at the top-3 cut |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| zro_0708 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 512 | 0.535 | 1005.37 | 161.057 | 3.700 | 8.68 | 2.81 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 36/46 cubes |
| zro_0728 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 252 | 0.454 | 1006.31 | 161.059 | 3.724 | 8.67 | 2.74 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 36/46 cubes |
| zro_0809 | 12.3 | calibrated | sky_disc / 0 / direct / [-0.03, 0.0] | 528 | 0.530 | 1005.53 | 161.055 | 3.752 | 8.8 | 2.79 → 4.0 | hough: no; redetect: no; presmooth σ: 0.0 | 42/46 cubes |

Test set (23 calibrable + 6 unsuitable): **pending**. On 2026-12-07 the work was done on a machine without
`~/xuan/AS/lumaria/paper/oja/referees/v1/dataset/`. Run `ASCAL_BENCH_DIR=... ts/parity/make_golden_all.sh` on
the laptop, then append the rows with `baseline.py ts/parity/golden ts/parity/golden-local`.

Findings:

- **Ties in the pose count cube are the rule, not the exception.** In 36–42 of the 46 cubes per frame, the 3rd and
  4th cells of `np.argsort(best, axis=None)[::-1]` have the same count. So *which* `raster_pose` candidates
  appear depends on numpy's tie order. On these frames the winning pose is far ahead (n = 190 vs 31 after
  `quick_pose_fit`), so the accepted step should not depend on it. Phase 6 compares from the `raster_pose`
  candidates onward with the Python candidates injected (PLAN §8).
- `disc_hypotheses` always runs the Hough candidates (when the image is kept), even when the first disc is
  accepted. Their result only matters when the cascade reaches them.

## Parity by stage

`npm run parity -- --stage <names>` (from `ts/`). Unit tests against Python values: `npm test` (expected values
from `ts/parity/unit/make_unit.py`).

| Stage | Examples (3) | Test set (29) | Notes |
|---|---|---|---|
| catalog | PASS (max 1.3e-12°) | pending | every `sky_stars` list of the run: same stars and order |
| model | PASS | pending | dict round trip identical; derived values ≤ 2.3e-13; unit grid ≤ 1e-8 px on 10 models (mirror, decentering, tilt, 3 radial terms) |
| calibration.json | PASS | — | TS writes the bytes of Python's `json.dumps(indent=1)` (`pyjson.ts`); only derived values may differ in the last bit |
| fit (TRF) | PASS (tolerance pending approval) | pending | 99 fits of `refine`/`robust_fit`: max 2.4e-4 px, all within max(1e-5, 4 × noise), max d/noise 2.43; nfev ±1 |
| decode | PASS (JPEG, sha256 of the float32 plane) | pending | see "Input" below for the other formats |
| time | PASS | pending | every `read_exif` and `frame_time` call of the run |
| disc | PASS | pending | `sky_disc` and the detection mask (`disc_mask`) identical |
| background | PASS | pending | every Background2D call: box statistics, meshes, medians, full background identical (0.8–0.9 s per 12 Mpx frame) |
| daofind | PASS | pending | every DAOStarFinder call (9): all columns identical (x, y, sharpness, roundness1/2, peak, flux); mag and daofind_mag are not ported (unused) |
| fwhm | PASS | pending | every `curve_fit` of `estimate_fwhm` (1238): popt, nfev and ier identical; `estimate_fwhm` identical |
| hough | PASS | pending | `HoughCircles` on the recorded image (98, 28, 79 circles), its input image (sha256), `robust_disc_candidates` and `disc_hypotheses` identical. `HoughCircles` takes 0.3–2 s (radius estimation: centres × edge points; Phase 9) |
| detections | PASS | pending | every `detect_stars` call and `load_frame` from the file (TS decode): detections, background, noise, FWHM, box size identical. TS 5.6–6.2 s vs Python 6.5–6.8 s per 12 Mpx frame (single thread) |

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
| Camera raw | `raw.ts` + `wasm/raw.wasm` | 9 synthetic DNGs: 4 CFA patterns, black/white levels with AsShotNeutral, 12-bit packed, orientations 3 and 6, odd size | LibRaw 0.22.1 (byte-identical to rawpy 0.27.1's bundled copy) with rawpy's exact parameters, built by `vendor/libraw/build.sh`. Also checked by hand: a 65 536-value ramp (the whole 16-bit gamma curve) and all 8 orientations are identical. **No real camera file yet** |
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
- The PLAN's test frame for raw (DFN NEF) and other real raw formats (CR2, CR3, ARW, RAF, ORF, RW2) are needed to
  close the raw row: run `ASCAL_BENCH_DIR=... ts/parity/make_golden_all.sh` and the decode stage on the laptop.

### Fit tolerance

PLAN §4.2 asks for `fit` within 1e-5 px of Python. That cannot be met by any port, because Python itself does not
meet it against itself: perturbing the detected positions by one ulp (8 patterns, `nextafter` up or down) moves
Python's fitted model by up to 2.3e-4 px on these frames. The fits are flat in some directions (f, k and the tilt
trade off), so last-bit differences in the residuals (V8's `sin`, `cos`, `atan2`, `hypot`, `exp` are not glibc's,
see the feasibility notes) move the solution along the flat valley. The parity stage therefore measures this noise
for each fit (in TS, with the same 8 patterns) and accepts `max(1e-5 px, 4 × noise)`. All 99 fits pass with
d/noise ≤ 2.43; the largest difference is 2.4e-4 px, 600 times below the end-to-end model tolerance (0.15 px).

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

## Open questions for Xuan

- The test set must be run on the laptop (see above).
- Real camera raw files (the DFN NEF and any other format the users send) to close the raw decode row.
- `git push` from this machine returns 403: a token is needed.
- Approve the fit tolerance `max(1e-5 px, 4 × noise)` instead of a flat 1e-5 px (see "Fit tolerance").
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
