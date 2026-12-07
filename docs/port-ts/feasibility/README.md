# Feasibility study: ascal in the browser (2026-12-07)

This study checked whether the web app could run without a backend. Its conclusions are summarised in
[`../PLAN.md`](../PLAN.md), section 1. The files here let anyone re-measure the baselines. **None of this is
production code.**

## Machine

All timings were taken on the reference laptop: AMD Ryzen 5 5625U (6 cores, 12 threads), 14 GB of RAM, Linux.
Browsers were Chrome 147 and Firefox 158, run headless.

## Files

| File | What it is |
|---|---|
| `native_profile.py` | Times each stage of ascal in CPython for one frame: decode, sky disc, FWHM, detection, pose, refinement. It also records peak memory and the result. |
| `run_native.sh`, `cases.tsv` | Run the profiler over 10 frames of the multi-camera test set (1.3 to 77 Mpx). Set `ASCAL_BENCH_DIR` and `PY`. |
| `dump_kernel_inputs.py` | Writes the float32 luminance plane, the detections and the bright stars of one frame. This is the input of the JS prototype. |
| `kernels_prototype.mjs` | Throw-away **plain-JS** versions of the hot kernels, to estimate the speed of a port. Read the caveats below before using any of it. |
| `results/native_parallel.jsonl` | CPython, default settings (3×3 tiles in parallel above 16 Mpx). |
| `results/native_1worker.jsonl` | CPython, one process and one BLAS/OpenCV thread. |
| `results/pyodide_node.jsonl` | Unmodified ascal on Pyodide 314 (wasm32) under Node 22. The `jq2592` row that failed came from a bug in the test harness and was re-run later in the same file. |
| `results/pyodide_browser.jsonl` | Same, in a module Web Worker in Chrome 147 and Firefox 158. The Firefox 132 rows (Playwright's bundled build) show how slow an older browser can be: 6.5× slower. |
| `results/pyodide_node_ogrid_fwhm_once.jsonl` | Pyodide with two harmless changes: `np.ogrid` in `disc_mask`, and no second `estimate_fwhm` when the image is not pre-smoothed. The result is identical, and peak memory at 77 Mpx drops from 3.2 to 1.6 GB. |

## Key numbers

Detection covers decode, disc, FWHM and star finding. Search covers the pose cascade and refinement.

| Frame | CPython detection + search | Pyodide detection + search | JS prototype, hot kernels only |
|---|---|---|---|
| ZRO, 12.3 Mpx | 7–10 s + 2.6 s | 9 s + 7 s (Chrome: 25–28 s end to end with start-up) | 3.4 s |
| ALPACA, 77 Mpx | 39–54 s + 2.3 s | 64 s + 5 s; wasm heap 3.2 GB | 15 s |

## Caveats of `kernels_prototype.mjs`

It is **not** a port: it only shows the order of magnitude.

- Its background is a plain bilinear mesh. photutils uses a 3×3 median filter, cubic-spline zoom and IDW filling.
- Its DAOFIND is simplified: no marginal Gaussian fits, a centroid instead of the DAOFIND `dx`/`dy`, and its own sharpness and roundness. It finds 21 000 stars on ZRO where photutils finds 4 605.
- Its distance transform is the exact Euclidean one. OpenCV `DIST_L2` with a 3×3 mask is an approximation, and the port must reproduce that approximation instead.
