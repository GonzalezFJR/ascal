# Status of the TypeScript port

Plan: [`PLAN.md`](PLAN.md). Update this file at the end of every work session.

## Current phase

**Phase 4 — input (next).** Phases 0–3 are done for the 3 committed examples. The test-set part of Phase 0 is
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

Numerical primitives (`npm test`, expected values from `make_unit.py`, synthetic inputs):

| Primitive | File | Result |
|---|---|---|
| cKDTree build and k-NN query (k = 1, 2, 10; leafsize 10, 16; duplicates; k > n) | `numeric/kdtree.ts` | identical: build permutation (`tree.indices`), distances and indices |
| astropy `SigmaClip(3, 10)` fast path; `np.nanmedian`, `np.nanstd` on float32 | `numeric/stats.ts` | identical bounds, clipped pixels, medians, std |
| numpy pairwise sums (float32, float64) | `numeric/stats.ts` | identical |
| `ndimage.convolve` (constant), `maximum_filter` (box), `generic_filter(nanmedian, 3×3, NaN)` | `numeric/ndimage.ts` | identical |
| B-spline prefilter (reflect) and photutils' zoom interpolator (`grid_mode`, crop, clip) | `numeric/ndimage.ts` | coefficients ≤ 1e-12; output identical (float32) |
| Background2D mesh IDW fill (`ShepardIDWInterpolator`, 10 neighbours) | `numeric/idw.ts` | identical |
| `curve_fit` (MINPACK `lmdif`) on 60 synthetic star cut-outs | `numeric/lm.ts` | same outcome and acceptance; accepted fits ≤ 1e-6 relative, nfev ±1 |

### Fit tolerance

PLAN §4.2 asks for `fit` within 1e-5 px of Python. That cannot be met by any port, because Python itself does not
meet it against itself: perturbing the detected positions by one ulp (8 patterns, `nextafter` up or down) moves
Python's fitted model by up to 2.3e-4 px on these frames. The fits are flat in some directions (f, k and the tilt
trade off), so last-bit differences in the residuals (V8's `sin`, `cos`, `atan2`, `hypot`, `exp` are not glibc's,
see the feasibility notes) move the solution along the flat valley. The parity stage therefore measures this noise
for each fit (in TS, with the same 8 patterns) and accepts `max(1e-5 px, 4 × noise)`. All 99 fits pass with
d/noise ≤ 2.43; the largest difference is 2.4e-4 px, 600 times below the end-to-end model tolerance (0.15 px).

## Open questions for Xuan

- The test set must be run on the laptop (see above).
- Approve the fit tolerance `max(1e-5 px, 4 × noise)` instead of a flat 1e-5 px (see "Fit tolerance").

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
