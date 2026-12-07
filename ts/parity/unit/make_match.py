"""Expected values for the TS unit tests of the matching and cascade pieces (PLAN.md Phase 6).

    ts/parity/.venv/bin/python ts/parity/unit/make_match.py

Writes ts/parity/unit/expected/match.json.gz (committed; synthetic inputs only).
"""
import hashlib
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from make_unit import L, write  # noqa: E402

from ascal.match import unique_mutual  # noqa: E402


def argsort_cases(rng):
    out = []
    for n, hi in [(1, 2), (5, 3), (16, 2), (17, 4), (100, 5), (1000, 12), (4000, 6)]:
        a = rng.integers(0, hi, n).astype(np.int16)
        out.append({"a": a.tolist(), "argsort": np.argsort(a, axis=None).tolist()})
    a = np.repeat(np.arange(50, dtype=np.int16), 40)[::-1].copy()      # sorted descending with long runs of ties
    out.append({"a": a.tolist(), "argsort": np.argsort(a).tolist()})
    return out


def distance_cases(rng):
    out = []
    for (w, h, n) in [(40, 30, 5), (113, 77, 20), (200, 150, 3), (64, 64, 300), (1, 9, 1)]:
        img = np.full((h, w), 255, np.uint8)
        img[rng.integers(0, h, n), rng.integers(0, w, n)] = 0
        cv2.ipp.setUseIPP(False)
        d_cv = cv2.distanceTransform(img, cv2.DIST_L2, 3)
        cv2.ipp.setUseIPP(True)
        d_ipp = cv2.distanceTransform(img, cv2.DIST_L2, 3)
        out.append({"w": w, "h": h, "zeros": np.flatnonzero(img.ravel() == 0).tolist(),
                    "opencv_sha256": hashlib.sha256(d_cv.tobytes()).hexdigest(),
                    "ipp": L(d_ipp) if w * h <= 5000 else None})
    return out


def unique_mutual_cases(rng):
    out = []
    for (n_pred, n_det, radius, grid) in [(50, 80, 5.0, False), (200, 150, 12.0, False), (30, 1, 50.0, False),
                                          (0, 10, 5.0, False), (40, 40, 3.0, True)]:
        if grid:   # integer grid: equal distances
            pred = rng.integers(0, 20, (n_pred, 2)).astype(float)
            det = rng.integers(0, 20, (n_det, 2)).astype(float)
        else:
            pred = rng.uniform(0, 200, (n_pred, 2))
            det = rng.uniform(0, 200, (n_det, 2))
        i, j = unique_mutual(pred, det, radius)
        out.append({"pred": L(pred), "det": L(det), "radius": radius, "i": i.tolist(), "j": j.tolist()})
    return out


def lstsq_cases(rng):
    out = []
    for (m, n) in [(10, 2), (50, 3), (5, 5), (100, 2)]:
        A = rng.standard_normal((m, n))
        b = rng.standard_normal(m)
        out.append({"A": L(A), "m": m, "n": n, "b": L(b), "x": L(np.linalg.lstsq(A, b, rcond=None)[0])})
    return out


def fixed_cases():
    xs = [0.125, 0.375, 2.5, 3.5, 0.625, 1.005, -0.125, 0.535, 1.2345, 2.0, 1e-3, 0.0625, 1005.37, 0.045, -0.0,
          123456.785, 0.5, 1.5, 2.675, 1e-30, 3.14159e5]
    return [{"x": x, "d": d, "s": f"{x:.{d}f}"} for x in xs for d in (0, 1, 2, 3)]


if __name__ == "__main__":
    rng = np.random.default_rng(11)
    write("match", {"argsort": argsort_cases(rng), "distance": distance_cases(rng),
                    "unique_mutual": unique_mutual_cases(rng), "lstsq": lstsq_cases(rng), "fixed": fixed_cases()})
    print((Path(__file__).parent / "expected" / "match.json.gz").stat().st_size, "bytes")
