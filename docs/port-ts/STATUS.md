# Status of the TypeScript port

Plan: [`PLAN.md`](PLAN.md). Update this file at the end of every work session.

## Current phase

**Phase 3 — numerical primitives (next).** Phases 0–2 are done for the 3 committed examples. The test-set part of
Phase 0 is pending: the test set is not on the machine used on 2026-12-07 (see below).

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

## Open questions for Xuan

- The test set must be run on the laptop (see above).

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
