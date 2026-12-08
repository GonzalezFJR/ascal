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

## Usage record

`src/usage.ts` posts one small anonymous JSON record per finished, failed or cancelled job (mode, outcome, error
kind, number of frames, format, Mpx, detections, pairs, median and RMS residual, timings, browser family, mobile,
CPU cores; never the image, the file name, coordinates or the time zone). It is sent only when the build defines an
endpoint: `ASCAL_USAGE_ENDPOINT=api/usage npm run web:build` (relative to the page). By default the endpoint is
empty and nothing is sent. The receiving side and the full field list are in `deploy/aws/README.md`.

## Page

Three views selected by the URL hash, in English (default) or Spanish (selector in the top bar, remembered in
`localStorage`; texts in `src/i18n.js`):

- `#/`: landing page (what ASCAL does, the reference paper, **Enter**);
- `#/app`: calibration. Frames dropped (several at once) go to a queue. `readMeta` (`@ascal/io`, `io/src/meta.ts`)
  reads the site and the exposure start from the file: FITS headers (SITELAT/SITELONG, OBSGEO-_, HIERARCH ESO TEL
  GEO_, ...; DATE-OBS trusted as UTC only when TIMESYS and DATE agree) and EXIF/GPS tags (OffsetTimeOriginal or the
  GPS time make the time UTC). A frame with a trusted UTC time and a site starts at once; otherwise a form asks for
  them, prefilled with what was found (a camera-clock time with a time-zone selector), and can apply the site and the
  time zone to the other frames. Frames are calibrated one at a time; **Calibrate together** runs one job on all the
  frames with a time and the same site (`runJointJob`: the cascade on the frame with most detections, then one
  refinement over all of them) and shows each frame with the common model;
- `#/about`: what ASCAL is, how it works and how to use the calibration JSON with the Python package.

## Examples

    node web/scripts/precompute.ts --sources DIR [--sources DIR ...] [--ids zro,dfn,fripon-cardiff,fripon-honiton]

copies the frames of the "Try an example" cards to `web/public/examples/<id>/` (the page downloads them and calibrates
them live), calibrates each once with the same code to check it and to make `thumb.jpg`, and writes
`web/public/examples/examples.json`. The default ids are the four frames with permissive licences (ZRO, MIT; DFN,
FRIPON Cardiff and Honiton, CC BY 4.0); camera raw frames are converted to a JPEG of their green plane to stay under
15 MB (the DFN NEF, 38 MB, becomes a 6.4 MB JPEG that calibrates with 1013 stars). Frames are looked up in
`examples/web/`, then in the `--sources` directories (also as `<case>__<file>`, the test-set naming). The folder is
gitignored: apart from ZRO the frames belong to other networks and are deployed with their credits, not committed.

## Smoke test

    npm run web:build && node bench/smoke.ts [--browser chrome|firefox] [--bench]

serves `dist/` under `/ascal/`, opens the page with `?confirm` (no automatic start: every frame goes through the
form), enters the reference time and site, and compares the result with the reference dumps. Chrome is the system browser (`CHROME_PATH`, default `/usr/bin/google-chrome`); Firefox is Playwright's build
(`npx playwright install firefox`).

## Memory

Before starting, the page estimates the memory of the job from the image header (about 28 bytes per pixel) and refuses
images that cannot fit in a tab (above 3.5 GB) or asks for confirmation when `navigator.deviceMemory` is small.
