# Static web app (TypeScript port, no backend)

**Status: deployed on AWS, not with nginx.** The static build is live at <https://ascal.allandestars.com>, served by
CloudFront from S3 ([`../aws/README.md`](../aws/README.md)). This page describes the build and the alternative of
serving it from the EC2 nginx, which was not used; <https://lumaria.allandestars.com/ascal/> only redirects to the
new address.

With the static build the calibration runs in the visitor's browser (a module worker with the TypeScript port; the
image never leaves the computer). The web server only serves files:

```
browser ──https──> nginx (EC2, lumaria.allandestars.com) ── /ascal/ ──> /var/www/ascal/  (files)
```

No container, no tunnel and no compute host are needed. The folder works from any sub-path (relative URLs only) and
needs no special headers (no `SharedArrayBuffer`, so no cross-origin isolation).

## Build

From `ts/` (Node ≥ 26):

```bash
npm ci
node web/scripts/precompute.ts --sources /path/to/images     # 4 example frames -> web/public/examples/ (not in git)
npm run web:build                                           # -> web/dist/
node bench/smoke.ts --only zro                              # optional: serves dist/ under /ascal/ and calibrates
```

`precompute.ts` copies the four example frames listed in `examples/web/examples.json` (ZRO, DFN, FRIPON Cardiff and
Honiton; the DFN raw frame converted to JPEG), checks that each calibrates and makes the thumbnails; the page
calibrates them live.
Apart from ZRO the example frames belong to other networks and are deployed, not committed (see the licences in
`examples/web/examples.json`).

`web/dist/` then holds:

| Path | What | Cache |
| --- | --- | --- |
| `index.html` | the page | revalidate on every visit |
| `assets/*-<hash>.{js,css,wasm}` | app, workers, JPEG and RAW codecs (about 1.9 MB, 1 MB gzipped) | one year, immutable |
| `examples/` | example frames and thumbnails (`examples.json`, one folder per example, about 15 MB) | short |
| `favicon.svg`, `logo.svg` | icons | short |

ECharts is loaded from the jsDelivr CDN, as in the Python service.

## Web server

`nginx-ascal-static.conf` replaces `../nginx-ascal.conf` in the `server` block of the site. Copy the build with

```bash
rsync -az --delete ts/web/dist/ web-server:/var/www/ascal/
```

(the directory is a suggestion; it must match the `alias` in the configuration), then `nginx -t` and reload.

Check that the `types` in use map `.wasm` to `application/wasm` (`grep wasm /etc/nginx/mime.types`; recent nginx
versions include it, otherwise add `application/wasm wasm;`). With another type the codecs still load, through the
slower non-streaming path, with a warning in the console.

## What changes for users

- The calibration uses the visitor's CPU and memory. Measured on an i5-12400F with Chrome: 12 Mpx in 7 s, a 77 Mpx
  FITS frame in 24 s with 1.5 GB for the tab. The page estimates the memory before starting and refuses images that
  cannot fit in a tab (see `ts/web/README.md`).
- No upload limits, queue or jobs per hour: nothing reaches the server.
- Links to results of the Python service (`api/jobs/<id>/...`) stop working; they already expire after
  `ASCAL_WEB_TTL_H` hours.
- The usage record of the Python service (`../README.md`, "Usage record") stops: the server never sees a job. The
  AWS deployment replaces it with an anonymous record sent by the page (`../aws/README.md`); a build without
  `ASCAL_USAGE_ENDPOINT` sends nothing.

## Switching and rolling back (only with Xuan's go-ahead)

1. Build and copy the folder as above; it can be checked first under another path (for example `/ascal-static/`,
   with the same block and that prefix).
2. Replace the `/ascal/` block with `nginx-ascal-static.conf`, `nginx -t`, reload.
3. Rolling back is putting `../nginx-ascal.conf` back and reloading, as long as the container and the tunnel are
   still running. Stop them only after the static version has been in use for a while.
