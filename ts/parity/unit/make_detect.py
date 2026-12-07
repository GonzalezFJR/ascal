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

from ascal.detect import disc_mask, sky_disc  # noqa: E402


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
                           (17, 9, 16, 8), (30, 20, 30, 20)]:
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


if __name__ == "__main__":
    rng = np.random.default_rng(5)
    write("detect", {"resize": resize_cases(rng), "blur": blur_cases(rng), "kernel": kernel_cases(),
                     "contours": contour_cases(rng), "circle": circle_cases(rng), "disc": disc_cases(),
                     "background": background_cases()})
    print((Path(__file__).parent / "expected" / "detect.json.gz").stat().st_size, "bytes")
