# Improvements after parity (Phase 11)

Each change that alters results sits behind its own option in `options.improvements`, off by default, and needs the
"never worse" check of [PLAN.md §4.4](PLAN.md) and Xuan's approval. Input extensions that do not change any result
for files Python reads are listed at the end.

Chosen by Xuan on 2026-12-08: the statistical quality gate, `.fz` FITS and more camera raw formats. Refraction was
dropped (Python already applies Saemundsson's refraction with the pressure at the site elevation).

## Statistical quality gate: evaluated, not implemented

**Idea.** Replace the fixed parts of the cascade gate (at least 30 pairs in `refine`, a median of 1.2 or 2 px in
`gate`) by a significance test: how likely the matched pairs are under a wrong pose. For a refined model, count the
pairs within R px among the catalogue stars brighter than m, and compare with the chance expectation
λ = Σ (1 − exp(−ρᵢ π R²)) over those stars, ρᵢ being the local density of detections (40 px) around star i. The
significance is −log₁₀ of the Poisson tail P(K ≥ k | λ), the best over m ∈ 3…5.5 and R ∈ 0.5…6 px. The goal was to
calibrate frames with few visible stars that the 30-pair floor rejects.

**Survey** (`ts/parity/experiments/gate_survey.ts`, 2026-12-08). The whole cascade of every frame (3 detection
levels × all discs × both parities × top-2 poses × 3 radial priors, without stopping at the first acceptance):
1439 refinements on 30 frames (fripon_manchester_0301T044410 never reaches a refinement). Each was classified by
the distance of its model to the accepted calibration (median over the §4.3 grid):

| Class | Refinements | Accepted by the current gate |
|---|---|---|
| correct (median < 3 px) | 161 | 144 |
| correct pose, model off at the edge (3–20 px, mostly another radial prior) | 38 | 11 |
| wrong (> 20 px) | 1008 | **0** |
| frame not calibrated (no reference) | 232 | 0 |

Significance with R ≤ 1.5 px: wrong poses whose median is ≤ 1.2 px reach at most 8.4; correct poses reach at least
16 (5th percentile 50). Wrong poses can reach 89 with larger radii, but they have medians of 2.8–7.5 px, which the
median limit already rejects.

**Findings.**

1. The current gate made no false acceptance among the 1008 wrong refinements.
2. The five frames that fail ("too few stars") cannot be rescued by any gate: none of their refinements is
   significant (best 5.0–7.6, the range of wrong poses), and one never reaches a refinement. Their images: jq2825
   and jq3689 overcast (dew, moonlit clouds), fripon_manchester_0301 bright Moon and haze, jq3787 a partly cloudy
   wide-field camera (not a fisheye), jq4685 faint stars inside a fogged disc whose correct pose is never found.
3. A statistical gate (median ≤ 1.2 px and significance ≥ 20) would only accept 7 more correct refinements, all on
   FRIPON Manchester 0228 and Cardiff, which already calibrate at a later cascade step with more pairs. Accepting them
   earlier is faster but fits fewer pairs: the first candidates the cascade would accept (Cardiff at detection level
   1, 23 pairs; Manchester at level 0, 26 pairs) are 0.35 px from the current model in median and 2.1 and 5.3 px at
   the edge, far above the 0.15 px of §4.4, with no evidence that they are closer to the truth.

**Status.** Not implemented: on this test set it changes no outcome, and the only frames it changes get a model fitted
on fewer stars. Still possible as a last resort (accept the most significant candidate only when the cascade would
otherwise fail, for example at the time limit); waiting for Xuan's decision.

## Input extensions (no result changes)

These only add files that Python's `read_image` refuses by extension; every file Python reads gives the same plane.

### Tile-compressed FITS (`.fz`)

`ts/io/src/fitsz.ts`: RICE_1, GZIP_1, GZIP_2 and NOCOMPRESS tiles, the lossless fallback columns, ZBLANK and the
dequantization of float tiles (no dither and subtractive dither 1 and 2 with CFITSIO's random sequence), then the same
BZERO/BSCALE/BLANK scaling, colour-cube averaging and NaN handling as an uncompressed FITS. HCOMPRESS_1 and PLIO_1
are refused with an error. Checked:

- 20 synthetic files written by astropy (`ts/parity/unit/make_io.py`, group `fitsz`): the plane is bit-identical to
  what `read_image` returns through astropy when `.fz` is added to `FITS_EXT` (monkeypatched in the generator), and
  so are DATE-OBS and the exposure;
- the two FITS frames of the test set (MMTO colour cube, ALPACA 77 Mpx uint16) compressed with RICE_1: same plane
  and header time as the original file;
- in Chrome (`bench/smoke.ts --file ID=PATH`), both `.fz` copies calibrate with Python's result (MMTO 745 pairs,
  ALPACA 453 pairs, same medians), ALPACA in 23.6 s;
- the web app's memory estimate reads ZNAXISn for `.fz`.

### Camera raw formats

The LibRaw build now includes libjpeg-turbo 3.1.3 (the library rawpy 0.27.1 bundles), so lossy DNG files decode as
with rawpy. `ts/parity/raw_samples.py` and `ts/parity/src/raw_samples.ts` compare the plane with rawpy on any
directory of raw files; on 28 CC0 samples from raw.pixls.us (not committed) all 28 are bit-identical:

| Format | Cameras |
|---|---|
| CR2 | Canon EOS 6D (sRAW), 2000D, 5D Mark III |
| CR3 | Canon EOS RP (CRAW), R10, M200 |
| NEF | Nikon Z 6, D5600 (plus the DFN NEF of the test set) |
| ARW | Sony A7S II, A7 III |
| RAF | Fujifilm X-T3 (X-Trans), X-A5 (Bayer) |
| ORF, RW2, PEF, SRW | Olympus E-M10 II, Panasonic GH5S, Pentax K-1, Samsung NX1 |
| DNG | Pentax K-70, Leica M10, Google Pixel 4a, Apple iPhone 12 Pro, DJI FC6310, lossy DNG (Adobe converter) |
| NRW, CRW, X3F, MRW, SR2, DCR | Nikon Coolpix P7800, Canon PowerShot S2 IS, Sigma DP1 Merrill, Minolta DiMAGE A2, Sony DSC-R1, Kodak DCS Pro 14nx |

The last row's extensions were added to `RAW_EXT` in TS (Python's list has the first ten). The raw wasm grows from
772 KB to 1026 KB (390 KB gzipped).
