# ascal web app (static, no server)

The browser version of the ascal web app. The calibration runs in a Web Worker with the TypeScript port
(`@ascal/core`, `@ascal/io`); the image never leaves the computer. The UI is the one of the Python service
(`ascal/web/static/`), with the server calls replaced:

| Python service          | Here                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api/config`            | constants in `src/app.js`                                                                                                                                     |
| `api/exif`              | `readTimestamp` in `src/local.ts` (EXIF, FITS header, file name)                                                                                              |
| `api/jobs` + polling    | `startJob` in `src/local.ts`: a module worker (`src/worker.ts`) running `src/job.ts`, which posts the progress lines and the result; **Cancel** terminates it |
| `api/examples/<id>/...` | static files in `examples/<id>/`                                                                                                                              |

`src/job.ts` is the port of `ascal/web/worker.py` (`main`, `_display_image`) and is also run by Node to precompute the
examples, so both use the same code.

## Build and run

From `ts/`:

    npm run web:build          # -> web/dist (relative base: works from any sub-path)
    cd web/dist && python3 -m http.server 8000
    npm run web:dev            # development server

ECharts is loaded from the jsDelivr CDN, as in the Python service.

## Examples

    node web/scripts/precompute.ts --sources DIR [DIR ...] [--only zro,dfn]

calibrates every entry of `examples/web/examples.json` whose image is found (next to the JSON file, then in the
`--sources` directories) and writes `web/public/examples/<id>/` (result.json, display.jpg, thumb.jpg,
calibration.json, pairs.csv, panel.svg, log.txt) and `web/public/examples/examples.json`. Vite copies them into
`dist/`. The folder is gitignored: apart from ZRO, the frames belong to other networks and are deployed, not
committed (see the licences in `examples/web/examples.json`).

## Smoke test

    npm run web:build && node bench/smoke.ts [--browser chrome|firefox] [--bench]

serves `dist/` under `/ascal/`, uploads the frames through the form and compares the result with the reference
dumps. Chrome is the system browser (`CHROME_PATH`, default `/usr/bin/google-chrome`); Firefox is Playwright's build
(`npx playwright install firefox`).

## Memory

Before starting, the page estimates the memory of the job from the image header (about 28 bytes per pixel) and refuses
images that cannot fit in a tab (above 3.5 GB) or asks for confirmation when `navigator.deviceMemory` is small.
