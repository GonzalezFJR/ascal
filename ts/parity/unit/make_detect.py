"""Expected values of the OpenCV pieces of the detection stage, for the TS unit tests (PLAN.md Phase 5).

    ts/parity/.venv/bin/python ts/parity/unit/make_detect.py

Writes ts/parity/unit/expected/detect.json.gz (committed; small; synthetic inputs only). Large synthetic images are
not stored: they come from an integer formula (`synth`) that the TS test reproduces.
"""
import hashlib
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from make_unit import L, write  # noqa: E402

from ascal.detect import detect_stars, disc_mask, estimate_fwhm, sky_disc  # noqa: E402


def sha(a):
    return hashlib.sha256(np.ascontiguousarray(a).tobytes()).hexdigest()


def synth(w, h, cx, cy, r, bright=180):
    """Integer recipe shared with core/test/detect.test.ts."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.int64)
    inside = (xx - cx) ** 2 + (yy - cy) ** 2 <= r * r
    sky = bright + (xx * 31 + yy * 17) % 13 - ((xx - cx) ** 2 + (yy - cy) ** 2) // (4 * r + 1) % 7
    ground = 20 + (xx * 13 + yy * 7) % 11
    return np.where(inside, sky, ground).astype(np.float32)


def synth_bkg(w, h, kind):
    """Integer recipe shared with core/test/cv.test.ts: background with ties, gradient and spikes; optional mask
    and NaN pixels."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.int64)
    v = 100 + (xx * 7919 + yy * 104729 + (xx * yy) % 97) % 41 - 20 + xx // 9 - yy // 13
    v = np.where((xx * 31 + yy * 17) % 211 == 0, v + 500, v).astype(np.float32)
    mask = None
    if kind in ("mask", "mask_nan"):
        mask = ((xx - w // 3) ** 2 + (yy - h // 2) ** 2) < (min(w, h) // 3) ** 2
    if kind in ("nan", "mask_nan"):
        v[(xx * 13 + yy * 7) % 29 == 0] = np.nan
    return v, mask


def background_cases():
    from photutils.background import Background2D, MedianBackground
    out = []
    for (w, h, box, kind) in [(96, 72, 24, "plain"), (119, 95, 24, "plain"), (119, 95, 24, "mask"),
                              (100, 81, (20, 25), "nan"), (71, 47, 23, "mask_nan"), (64, 64, 16, "plain"),
                              (130, 70, 30, "mask")]:
        v, mask = synth_bkg(w, h, kind)
        b = Background2D(v, box, bkg_estimator=MedianBackground(), mask=mask)
        stats = np.array(b._bkg_stats, copy=True)
        rms = np.array(b._bkgrms_stats, copy=True)
        rec = {"w": w, "h": h, "box": box if isinstance(box, int) else list(box), "kind": kind,
               "gray_sha256": sha(v), "mask_sha256": None if mask is None else sha(mask.astype(np.uint8)),
               "box_stats": L(stats), "box_rms": L(rms), "n_good": b._ngood.ravel().tolist(),
               "mesh": L(b.background_mesh), "rms_mesh": L(b.background_rms_mesh),
               "median": float(b.background_median), "rms_median": float(b.background_rms_median),
               "background_sha256": sha(b.background)}
        out.append(rec)
    return out


def resize_cases(rng):
    out = []
    for (w, h, dw, dh) in [(64, 48, 8, 6), (83, 61, 10, 7), (100, 37, 12, 4), (41, 33, 5, 4), (40, 40, 13, 13),
                           (17, 9, 16, 8), (30, 20, 30, 20), (46, 30, 23, 15), (40, 21, 20, 10), (14, 8, 7, 4)]:
        src = rng.normal(100, 30, (h, w)).astype(np.float32)
        dst = cv2.resize(src, (dw, dh), interpolation=cv2.INTER_AREA)
        out.append({"w": w, "h": h, "dw": dw, "dh": dh, "src": L(src), "sha256": sha(dst), "values": L(dst)})
    return out


def blur_cases(rng):
    out = []
    small = (0.3, 0.45, 0.6, 0.7, 1.0, 1.06, 1.7, 3.0)
    wide = (0.3, 0.5, 0.7, 0.8, 1.0, 1.25, 1.5, 1.7, 2.0, 2.3, 2.6, 2.8, 3.0, 3.3, 3.6, 3.9)
    for (w, h, sigmas) in [(37, 29, small), (64, 40, small), (9, 5, small), (3, 30, small), (1, 7, small),
                           (90, 2, small), (13, 200, wide), (21, 150, wide)]:
        src = rng.normal(50, 20, (h, w)).astype(np.float32)
        runs = []
        for sigma in sigmas:
            dst = cv2.GaussianBlur(src, (0, 0), sigma)
            runs.append({"sigma": sigma, "sha256": sha(dst), "values": L(dst) if dst.size <= 2000 else None})
        out.append({"w": w, "h": h, "src": L(src), "runs": runs})
    return out


def kernel_cases():
    out = []
    for sigma in (0.3, 0.45, 0.7, 1.0, 1.06, 1.7, 2.0, 3.0, 4.5):
        n = int(round(sigma * 4 * 2 + 1)) | 1
        k = cv2.getGaussianKernel(n, sigma, cv2.CV_64F).ravel()
        out.append({"n": n, "sigma": sigma, "k64": L(k), "k32": L(cv2.getGaussianKernel(n, sigma, cv2.CV_32F).ravel())})
    return out


def contour_cases(rng):
    out = []
    shapes = []
    for (w, h, p) in [(40, 30, 0.45), (40, 30, 0.6), (25, 25, 0.3), (60, 20, 0.5), (8, 8, 0.5)]:
        shapes.append((w, h, (rng.random((h, w)) < p).astype(np.uint8)))
    m = np.zeros((30, 40), np.uint8)
    cv2.circle(m, (20, 15), 10, 1, -1)
    cv2.circle(m, (20, 15), 4, 0, -1)          # a hole
    m[0, :] = 1                                 # touching the border
    m[5, 35] = 1                                # single pixel
    m[25:28, 2:9] = 1
    shapes.append((40, 30, m))
    for w, h, img in shapes:
        cs, _ = cv2.findContours(img, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        rec = {"w": w, "h": h, "img": [int(v) for v in img.ravel()], "contours": [c.reshape(-1).tolist() for c in cs],
               "area": [float(cv2.contourArea(c)) for c in cs],
               "circle": [[float(v) for v in (*cv2.minEnclosingCircle(c)[0], cv2.minEnclosingCircle(c)[1])] for c in cs]}
        out.append(rec)
    return out


def circle_cases(rng):
    out = []
    for n in (2, 3, 5, 11, 12, 50, 400):
        pts = rng.integers(-200, 900, (n, 2)).astype(np.int32)
        (cx, cy), r = cv2.minEnclosingCircle(pts)
        out.append({"pts": pts.reshape(-1).tolist(), "circle": [float(cx), float(cy), float(r)]})
    # points on a circle (many 3-point cases)
    t = np.linspace(0, 2 * np.pi, 300, endpoint=False)
    pts = np.stack([np.rint(500 + 300 * np.cos(t)), np.rint(400 + 300 * np.sin(t))], -1).astype(np.int32)
    (cx, cy), r = cv2.minEnclosingCircle(pts)
    out.append({"pts": pts.reshape(-1).tolist(), "circle": [float(cx), float(cy), float(r)]})
    return out


def disc_cases():
    out = []
    for (w, h, cx, cy, r) in [(640, 480, 330, 236, 220), (1001, 803, 497, 405, 380), (400, 300, 200, 150, 260),
                              (2000, 1500, 1010, 740, 690), (330, 250, 160, 120, 100), (800, 600, 350, 280, 150)]:
        g = synth(w, h, cx, cy, r)
        d = sky_disc(g)
        m = disc_mask(g.shape, *d, margin=0.02 * d[2])
        out.append({"w": w, "h": h, "cx": cx, "cy": cy, "r": r, "gray_sha256": sha(g), "disc": [float(v) for v in d],
                    "mask_count": int(m.sum()), "mask_sha256": sha(m.astype(np.uint8))})
    # dark frame: no contour above the threshold
    g = np.full((240, 320), 7, np.float32)
    out.append({"w": 320, "h": 240, "flat": 7, "disc": [float(v) for v in sky_disc(g)]})
    return out


def synth_stars(w, h, n, bg=100, wide=1):
    """Integer recipe shared with core/test/stars.test.ts: a sloped, textured background and n rational-profile
    stars at half-pixel positions (doubled coordinates), some on the edges. ``wide`` widens the profiles."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.int64)
    v = bg + (xx * 31 + yy * 17) % 13 + xx // 50 - yy // 70
    for k in range(n):
        sx2 = (k * 7919 * 13 + 5) % (2 * w + 6) - 3
        sy2 = (k * 104729 * 7 + 11) % (2 * h + 6) - 3
        b = 40 + (k * 37) % 200
        s = (2 + k % 3) * wide
        d2 = (2 * xx - sx2) ** 2 + (2 * yy - sy2) ** 2
        v = v + b * 256 // (256 + (64 // s) * d2 // s)
    return v.astype(np.float32)


def kernel_dao_cases():
    from photutils.detection.core import _StarFinderKernel
    out = []
    for f in (4.0, 4.55, 6.0, 5.2, 7.33, 12.0, 2.5):
        k = _StarFinderKernel(f)
        out.append({"fwhm": f, "shape": list(k.shape), "mask": k.mask.ravel().tolist(), "n_pixels": int(k.n_pixels),
                    "unmasked": L(k.gaussian_kernel_unmasked), "data": L(k.data), "rel_err": float(k.rel_err),
                    "x_sigma": float(k.x_sigma)})
    return out


def exp_cases(rng):
    x = np.concatenate([rng.uniform(-3, 0, 400), rng.uniform(-40, 40, 400), rng.uniform(-745, -700, 50),
                        rng.uniform(700, 709.7, 50), rng.uniform(-1e-12, 1e-12, 20), [0.0, -0.0, 1e-300, -1e-300,
                        709.78, -745.2, -746.0, 710.0]])
    return {"x": L(x), "exp": L(np.exp(x))}


def daofind_cases():
    from photutils.detection import DAOStarFinder
    out = []
    cols = ("x_centroid", "y_centroid", "sharpness", "roundness1", "roundness2", "peak", "flux")
    for (w, h, n, wide, fwhm, thr, sharp, rnd) in [
            (160, 120, 40, 1, 4.0, 30.0, (0.2, 1.0), (-0.7, 0.7)),
            (160, 120, 40, 1, 4.55, 30.0, (0.2, 1.0), (-0.7, 0.7)),
            (200, 150, 50, 2, 6.0, 20.0, (0.0, 2.0), (-2.0, 2.0)),
            (240, 200, 30, 3, 12.0, 15.0, (0.2, 1.0), (-1.0, 1.0)),
            (101, 77, 25, 1, 5.2, 10.0, None, None)]:
        v = synth_stars(w, h, n, wide=wide) - np.float32(100)
        t = DAOStarFinder(fwhm=fwhm, threshold=thr, sharpness_range=sharp, roundness_range=rnd)(v)
        rec = {"w": w, "h": h, "n": n, "wide": wide, "fwhm": fwhm, "threshold": thr, "sharpness_range": sharp,
               "roundness_range": rnd, "gray_sha256": sha(synth_stars(w, h, n, wide=wide))}
        for c in cols:
            rec[c] = [] if t is None else L(np.asarray(t[c]))
        out.append(rec)
    return out


def stars_cases():
    out = []
    for (w, h, n, wide, kw, disc) in [
            (300, 220, 120, 1, {"fwhm": 4.0, "box_size": 32}, None),
            (300, 220, 120, 1, {"fwhm": 4.0, "box_size": 32, "tiles": 2, "overlap": 16}, (150, 110, 105)),
            (257, 263, 90, 2, {"fwhm": 6.0, "threshold_sigma": 5.0, "box_size": 40, "tiles": 3, "overlap": 20},
             (128, 131, 140)),
            (240, 180, 70, 2, {"fwhm": 6.0, "threshold_sigma": 5.0, "sharpness": (0.0, 2.0), "roundness": (-2.0, 2.0),
                               "box_size": 30}, (120, 90, 80))]:
        g = synth_stars(w, h, n, wide=wide)
        mask = None if disc is None else disc_mask(g.shape, *disc, margin=0.02 * disc[2])
        d = detect_stars(g, mask=mask, **kw)
        rec = {"w": w, "h": h, "n": n, "wide": wide, "kw": {k: list(v) if isinstance(v, tuple) else v
                                                             for k, v in kw.items()},
               "disc": None if disc is None else list(disc), "x": L(d.x), "y": L(d.y), "flux": L(d.flux),
               "peak": L(d.peak), "background": float(d.background), "noise": float(d.noise)}
        out.append(rec)
    return out


def fwhm_cases():
    out = []
    for (w, h, n, wide, disc) in [(400, 360, 300, 1, (200, 180, 190)), (420, 400, 260, 2, (215, 190, 200)),
                                  (300, 300, 150, 1, (40, 290, 170))]:
        g = synth_stars(w, h, n, wide=wide)
        f, k = estimate_fwhm(g, disc, n_stars=40)
        out.append({"w": w, "h": h, "n": n, "wide": wide, "disc": list(disc), "fwhm": f, "n_fit": k})
    return out


def libm_cases(rng):
    import math
    x = np.concatenate([rng.uniform(0, 30, 300), rng.uniform(-0.99, 1, 300), 10 ** rng.uniform(-20, 3, 100),
                        -(10 ** rng.uniform(-20, -0.001, 100)), 10 ** rng.uniform(15, 300, 20),
                        [-1.0, 0.0, -0.0, 1e-300, 2.0 ** -29, 2.0 ** -54, 0.41421, -0.2929, -0.29289, np.inf]])
    a = np.concatenate([rng.standard_normal(300) * 10 ** rng.uniform(-5, 5, 300), rng.integers(-5000, 5000, 100)])
    b = np.concatenate([rng.standard_normal(300) * 10 ** rng.uniform(-5, 5, 300), rng.integers(-5000, 5000, 100)])
    return {"log1p_x": L(x), "log1p": L(np.log1p(x)), "hypot_a": L(a), "hypot_b": L(b),
            "hypot": [math.hypot(u, v) for u, v in zip(a.tolist(), b.tolist())]}


def blur_u8_cases(rng):
    out = []
    for (w, h, sigma) in [(50, 37, 2.0), (200, 13, 2.0), (31, 64, 1.0), (40, 40, 3.3), (1, 20, 2.0), (20, 1, 2.0),
                          (9, 9, 2.0)]:
        img = rng.integers(0, 256, (h, w), dtype=np.uint8)
        out.append({"w": w, "h": h, "sigma": sigma, "src": img.ravel().tolist(),
                    "dst": cv2.GaussianBlur(img, (0, 0), sigma).ravel().tolist()})
    return out


def percentile_cases(rng):
    out = []
    for n in (1, 2, 7, 100, 1001):
        v = (rng.standard_normal(n) * 100).astype(np.float32)
        out.append({"v": L(v), "q": [1, 99.5, 50, 0, 100, 37.3], "p": L(np.percentile(v, [1, 99.5, 50, 0, 100, 37.3]))})
    return out


def hough_cases():
    from ascal.config import robust_disc_candidates
    out = []
    for (w, h, cx, cy, r) in [(640, 480, 330, 236, 220), (1001, 803, 497, 405, 380), (800, 600, 350, 280, 150),
                              (1500, 1100, 760, 540, 520)]:
        g = synth(w, h, cx, cy, r)
        out.append({"w": w, "h": h, "cx": cx, "cy": cy, "r": r, "gray_sha256": sha(g),
                    "candidates": [list(c) for c in robust_disc_candidates(g, n=4)]})
    return out


def hough_circle_image(cx, cy, r):
    """Integer recipe shared with core/test/hough.test.ts (before the uint8 blur of sigma 2)."""
    yy, xx = np.mgrid[0:300, 0:400].astype(np.int64)
    img = np.where((xx - cx) ** 2 + (yy - cy) ** 2 <= r * r, 200, 30) + (xx * 7919 + yy * 104729) % 41 - 20
    return cv2.GaussianBlur(img.astype(np.uint8), (0, 0), 2)


def hough_circle_cases():
    out = []
    for (cx, cy, r, p2) in [(200, 150, 110, 30), (180, 160, 90, 20), (210, 140, 130, 45)]:
        img = hough_circle_image(cx, cy, r)
        kw = {"dp": 1.5, "minDist": 15.0, "param1": 60, "param2": p2, "minRadius": 60, "maxRadius": 225}
        c = cv2.HoughCircles(img, cv2.HOUGH_GRADIENT, **kw)
        out.append({"cx": cx, "cy": cy, "r": r, "img_sha256": sha(img), "kw": kw,
                    "circles": [] if c is None else c[0].tolist()})
    return out

if __name__ == "__main__":
    rng = np.random.default_rng(5)
    write("detect", {"resize": resize_cases(rng), "blur": blur_cases(rng), "kernel": kernel_cases(),
                     "contours": contour_cases(rng), "circle": circle_cases(rng), "disc": disc_cases(),
                     "background": background_cases(), "dao_kernel": kernel_dao_cases(), "exp": exp_cases(rng),
                     "daofind": daofind_cases(), "stars": stars_cases(), "fwhm": fwhm_cases(),
                     "libm": libm_cases(rng), "blur_u8": blur_u8_cases(rng), "percentile": percentile_cases(rng),
                     "hough": hough_cases(), "hough_circles": hough_circle_cases()})
    print((Path(__file__).parent / "expected" / "detect.json.gz").stat().st_size, "bytes")
