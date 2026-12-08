# ascal in TypeScript

A port of the ascal calibration to TypeScript that runs in the browser (the static web app in `web/`) and in Node,
with no backend. The Python package (`../ascal/`) is the reference: the port reproduces its results, stage by stage,
on every frame of the test set.

## Layout

| Workspace               | Content                                                                                                                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/` (`@ascal/core`) | the pipeline in pure TS: catalogue, camera model, detection (background, DAOStarFinder, FWHM, tiles), sky disc and Hough circles, matching, TRF fits, the cascade, `result.json` and the summary panel                          |
| `io/` (`@ascal/io`)     | files to a float32 luminance plane: FITS (also `.gz` and tile-compressed `.fz`), PNG, TIFF, JPEG (libjpeg-turbo wasm), camera raw (LibRaw wasm); EXIF and frame time; `readMeta` (site and time from FITS headers and EXIF/GPS) |
| `web/`                  | the static web app (Vite); see `web/README.md`                                                                                                                                                                                  |
| `parity/`               | reference dumps of the Python pipeline and the comparison with TS                                                                                                                                                               |
| `bench/`                | browser smoke test (`bench/smoke.ts`)                                                                                                                                                                                           |

Node ≥ 26. From `ts/`:

    npm ci
    npm test                 # unit tests (expected values from parity/unit/*.py)
    npm run typecheck
    npm run lint
    npm run web:build        # -> web/dist

The wasm codecs are built by `io/vendor/libjpeg-turbo/build.sh` and `io/vendor/libraw/build.sh` (Docker or a local
emsdk); the built files are committed in `io/src/wasm/` with their licences.

## Parity with Python

### Reference

`parity/setup_reference_venv.sh` creates `parity/.venv` with the pinned versions of `parity/requirements-reference.txt`
(numpy 2.5.1, scipy 1.17.1, astropy 8.0.1, photutils 3.0.0, opencv-python-headless 5.0.0.93, rawpy 0.27.1, ...).
Results depend on these versions and on the CPU: glibc's `exp` and OpenCV's Gaussian blur take FMA paths on AVX2
machines, so make the dumps on an AVX2 + FMA machine. `make_golden_all.sh` runs single-threaded so that the dumps
are deterministic.

`parity/make_golden.py` runs one web-app job per frame and records the inputs and outputs of every stage by wrapping
the stage functions (monkeypatching from `parity/`, never editing `ascal/`). The dumps of the three ZRO examples are
committed (`parity/golden/`). The multi-camera test set is not: its frames have no redistribution licence. Point to it
with `ASCAL_BENCH_DIR`; its dumps go to `parity/golden-local/` (gitignored), and so do any per-star tables derived from
it.

### Comparison

    npm run parity -- --stage detections,cascade --frame zro_0809
    npm run parity -- --all --report parity/report.local.md

Each stage is fed the Python inputs of that stage, so errors do not cascade; the `cascade` and `result` stages then
run TS alone from the file. Tolerances:

| Stage                                                                             | Tolerance                                                                                                                                     |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| decoded plane (FITS, PNG, TIFF, JPEG, raw), EXIF and frame time                   | bit-identical                                                                                                                                 |
| catalogue alt/az, camera model                                                    | ≤ 1e-8° / ≤ 1e-8 px                                                                                                                           |
| sky disc, background, DAOStarFinder, distance map, pose count cubes, associations | identical                                                                                                                                     |
| Hough circles and disc hypotheses                                                 | identical (OpenCV's SIMD order of the 2 × 2 area resize included)                                                                             |
| `fit` (TRF)                                                                       | predicted positions within max(1e-5 px, 4 × the fit's own noise), nfev ± 1                                                                    |
| `refine`, cascade                                                                 | same pairs and mask; same accepted disc, detection level, parity and radial prior                                                             |
| end to end                                                                        | same outcome on every frame; model within 0.15 px (max) on a grid of the sky; inlier pairs within max(3, 1 %); median residual within 0.02 px |

The TRF tolerance is the noise of the fit along its flat valley, measured for each fit with the same perturbation
patterns. Twelve fits of the test set exceed it, all where the cost is flat (the moved positions do not change any
later decision). On the 32 frames (3 examples and 29 of the test set) every stage passes, and the cascade gives the
same outcome and step as Python, with models within 6e-6 px.

Two harmless oddities of the reference are reproduced: four Hipparcos stars with NaN coordinates stay in the
catalogue (they drop out at the altitude cut), and `CameraModel.theta` does not converge beyond the maximum of r(θ)
(only `unproject` outside the image circle is affected).

### Beyond Python

The port only adds inputs Python refuses by extension; files Python reads give the same plane:

- tile-compressed FITS (`.fz`: RICE_1, GZIP_1, GZIP_2, NOCOMPRESS, dithered quantization), checked against astropy;
- camera raw formats beyond Python's list (NRW, CRW, X3F, MRW, SR2, DCR) and lossy DNG (libjpeg-turbo in the LibRaw
  build), checked against rawpy with `parity/raw_samples.py` and `parity/src/raw_samples.ts` on any directory of raw
  files (28 cameras checked, all bit-identical).

A change that alters calibration results must sit behind an option, off by default, and keep every frame of the
test set at least as good: same outcome or failed → calibrated (checked independently), median residual within
+0.02 px, inliers ≥ 98 %, model within 0.15 px.
