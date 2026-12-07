"""Expected values of the pure functions for the TS unit tests (PLAN.md Phase 2-3), from the reference venv.

    ts/parity/.venv/bin/python ts/parity/unit/make_unit.py

Writes ts/parity/unit/expected/<name>.json.gz (committed; small). Models: the final model of every committed golden
frame plus synthetic variants (mirror, decentering, strong tilt, three radial terms).
"""
import gzip
import json
import math
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np

from ascal import config
from ascal.catalog import (airmass, equation_of_equinoxes_deg, julian_date, precess_j2000, radec_to_altaz,
                           sidereal_time_deg, sky_stars)
from ascal.model import CameraModel, residuals

HERE = Path(__file__).resolve().parent
GOLDEN = HERE.parent / "golden"
OUT = HERE / "expected"


def f(v):
    v = float(v)
    return "nan" if math.isnan(v) else ("inf" if v == math.inf else "-inf" if v == -math.inf else v)


def L(a):
    return [f(v) for v in np.asarray(a, float).ravel()]


def write(name, obj):
    OUT.mkdir(parents=True, exist_ok=True)
    with open(OUT / f"{name}.json.gz", "wb") as fh, gzip.GzipFile(filename="", mode="wb", fileobj=fh, mtime=0) as gz:
        gz.write(json.dumps(obj, separators=(",", ":"), allow_nan=False).encode())


def models():
    out = []
    for d in sorted(GOLDEN.iterdir()):
        cas = json.loads(gzip.open(d / "cascade.json.gz").read())
        m = next(e for e in cas if e["fn"] == "calibrate")["out"]["model"]
        out.append((d.name, CameraModel.from_dict(m)))
    base = out[-1][1]
    out.append(("mirror", base.copy(mirror=True)))
    out.append(("decentering", base.copy(p=np.array([2.5e-3, -1.7e-3]))))
    out.append(("tilt", base.copy(tau_x=12.5, tau_y=-8.25, psi=301.7)))
    out.append(("k3", base.copy(k=np.array([0.041, -0.0123, 0.0031]))))
    out.append(("mirror_dec", base.copy(mirror=True, p=np.array([-1e-3, 4e-4]), tau_x=-3.0)))
    out.append(("initial", CameraModel.initial(1280, 960)))
    return out


def model_cases():
    alt = np.repeat(np.arange(3.0, 91.0, 1.0), 180)
    az = np.tile(np.arange(0.0, 360.0, 2.0), 88)
    rng = np.random.default_rng(7)
    cases = []
    for k, (name, m) in enumerate(models()):
        sub = slice(None) if k == 0 else slice(None, None, 9)       # full grid for the first model only
        x, y = m.project(alt[sub], az[sub])
        px = rng.uniform(0, m.width or 1280, 400)
        py = rng.uniform(0, m.height or 960, 400)
        ua, uz = m.unproject(px, py)
        r = np.linspace(0, 1.2 * m.horizon_radius, 300)
        th = np.linspace(0, 1.8, 200)
        vec = m.to_vector() + rng.normal(0, 0.01, m.n_params) * m.scales()
        vec[3] += 400.0          # psi wraps
        mv = m.with_vector(vec)
        rx = np.where(np.arange(300) % 50 == 0, np.nan, rng.normal(0, 1, 300)) + np.nan_to_num(x[:300])
        res = residuals(m, alt[sub][:300], az[sub][:300], rx, np.nan_to_num(y[:300], nan=7.0))
        cases.append({"name": name, "model": m.to_dict(), "sub": 1 if k == 0 else 9, "project": {"x": L(x), "y": L(y)},
                      "unproject": {"x": L(px), "y": L(py), "alt": L(ua), "az": L(uz)},
                      "theta": {"r": L(r), "theta": L(m.theta(r))},
                      "radius": {"th": L(th), "r": L(m.radius(th)), "dr": L(m.dradius(th))},
                      "sky_to_camera": [L(v) for v in m.sky_to_camera(alt[::7], az[::7])],
                      "camera_to_sky": [L(v) for v in m.camera_to_sky(alt[::7], az[::7])],
                      "with_vector": {"vec": L(vec), "model": mv.to_dict()},
                      "scales": L(m.scales()), "solid_angle": [f(m.solid_angle(np.array([px[i]]), np.array([py[i]]))[0]) for i in range(20)],
                      "saved": json.dumps(m.to_dict(), indent=1),
                      "residuals": {"x": L(rx), "y": L(np.nan_to_num(y[:300], nan=7.0)), "r": L(res)}})
    return {"grid": {"alt": L(alt), "az": L(az)}, "cases": cases}


def catalog_cases():
    t0 = datetime(1999, 12, 31, 23, 59, 59, 999999)
    times = [t0 + timedelta(days=37.123456 * k, microseconds=13 * k) for k in range(0, 400, 7)]
    times += [datetime(2026, 8, 9, 1, 0, 56), datetime(2020, 6, 19, 19, 30, 43, 450000), datetime(1990, 2, 28, 12, 0, 0),
              datetime(2041, 1, 1, 0, 0, 0, 1)]
    rows = []
    rng = np.random.default_rng(3)
    ra = rng.uniform(0, 360, 50)
    dec = rng.uniform(-90, 90, 50)
    for t in times:
        jd = julian_date(t)
        pra, pdec = precess_j2000(ra, dec, t)
        lst = sidereal_time_deg(-6.60345, t)
        alt, az = radec_to_altaz(pra, pdec, 43.259147, lst)
        rows.append({"utc": t.isoformat(), "jd": f(jd), "eqeq": f(equation_of_equinoxes_deg(jd)),
                     "lst": f(lst), "gmst_mean": f(sidereal_time_deg(0.0, t, apparent=False)),
                     "ra": L(pra), "dec": L(pdec), "alt": L(alt), "az": L(az)})
    a = np.linspace(-5, 95, 301)
    sky = []
    for (lat, lon, t, refr, elev, min_alt, max_mag) in [(43.259147, -6.60345, datetime(2026, 8, 9, 1, 0, 56), True, 650, 0.0, 6.5),
                                                         (-30.858, 128.115, datetime(2020, 6, 19, 19, 30, 43), True, 166.13, 3.0, 5.5),
                                                         (69.65, 18.96, datetime(2024, 1, 5, 22, 0, 0), False, 0.0, 10.0, 4.5)]:
        with config.options(refraction=refr, elev=elev):
            s = sky_stars(lat, lon, t, min_alt=min_alt, max_mag=max_mag)
        sky.append({"lat": lat, "lon": lon, "utc": t.isoformat(), "refraction": refr, "elev": elev, "min_alt": min_alt,
                    "max_mag": max_mag, "hip": s.hip.tolist(), "names": s.names, "alt": L(s.alt), "az": L(s.az),
                    "airmass": L(s.airmass), "mag": L(s.mag)})
    return {"ra": L(ra), "dec": L(dec), "times": rows,
            "airmass": {"alt": L(a), "X": L(airmass(a))},
            "refraction": {"alt": L(a), "r0": L(config.refraction_deg(a, 0.0)), "r2000": L(config.refraction_deg(a, 2000.0))},
            "sky_stars": sky}


def pymath_cases():
    rng = np.random.default_rng(11)
    ar = [(0.70, 1.36, 0.03), (0.0, 360.0, 1.5), (-0.5, 0.5, 0.1), (3.0, 91.0, 1.0), (0.1, 0.9, 0.2), (-212.7, 212.71, 20.3)]
    ls = [(0, 360, 721), (0.05, 90, 180), (0, 1, 16), (-3.3, 7.7, 7), (0, 95 * math.pi / 180, 191)]
    samples = [rng.normal(0, 1, n) for n in (1, 2, 3, 10, 101, 1000)] + [np.array([1.0, 1.0, 2.0, 2.0]), np.arange(10.0)]
    qs = [0, 1, 10, 25, 50, 90, 99.5, 100]
    vals = list(rng.normal(0, 10, 200)) + [0.125, 0.375, 2.675, 1.005, 2.5, 3.5, -2.5, 0.5, 1.5, 1e-7, 123456.785, 4.0]
    reprs = [0.1, 1.0, 1e16, 1.5e16, 123456789012345.6, 1e-5, 0.0001, 1.2345e-7, -0.0, 3.0e300, 1005.53, 2.0 / 3, 7e22]
    return {"arange": [{"args": list(a), "out": L(np.arange(*a))} for a in ar],
            "linspace": [{"args": list(a), "out": L(np.linspace(*a))} for a in ls],
            "median": [{"x": L(s), "median": f(np.median(s)), "pct": [f(np.percentile(s, q)) for q in qs]} for s in samples],
            "qs": qs,
            "round": [{"x": f(v), "r0": f(round(v)), "r1": f(round(v, 1)), "r2": f(round(v, 2)), "r3": f(round(v, 3))} for v in vals],
            "rint": [{"x": f(v), "r": f(np.rint(v))} for v in vals],
            "mod": [{"a": f(a), "b": f(b), "r": f(a % b)} for a, b in zip(rng.normal(0, 500, 50), [360.0] * 40 + [-7.0] * 10)],
            "repr": [{"x": f(v), "s": repr(float(v))} for v in reprs + vals[:30]]}


def F32(a):
    return [f(v) for v in np.asarray(a, np.float32).ravel()]


def kdtree_cases():
    from scipy.spatial import cKDTree
    rng = np.random.default_rng(23)
    out = []
    # float points (detections/predictions), k = 1 and 2, default leafsize
    pts = np.column_stack([rng.uniform(0, 4000, 700), rng.uniform(0, 3000, 700)])
    q = np.column_stack([rng.uniform(-50, 4050, 400), rng.uniform(-50, 3050, 400)])
    t = cKDTree(pts)
    for k in (1, 2):
        d, i = t.query(q, k=k)
        out.append({"name": f"float_k{k}", "m": 2, "leafsize": 16, "data": L(pts), "query": L(q), "k": k,
                    "indices": [int(v) for v in t.indices], "d": L(d), "i": [int(v) for v in np.ravel(i)]})
    # integer mesh with a disc of valid cells (Background2D IDW), k = 10, leafsize 10
    for ny, nx, r in ((24, 32, 11.3), (31, 47, 15.2), (9, 12, 4.1)):
        yy, xx = np.mgrid[0:ny, 0:nx]
        valid = (yy - ny / 2 + 0.3) ** 2 + (xx - nx / 2 - 0.2) ** 2 <= r * r
        yx = np.column_stack(np.where(valid)).astype(float)
        qq = np.column_stack(np.where(~valid)).astype(float)
        t = cKDTree(yx, leafsize=10)
        d, i = t.query(qq, k=10)
        out.append({"name": f"mesh_{ny}x{nx}", "m": 2, "leafsize": 10, "data": L(yx), "query": L(qq), "k": 10,
                    "indices": [int(v) for v in t.indices], "d": L(d), "i": [int(v) for v in np.ravel(i)]})
    # many duplicates
    dup = rng.integers(0, 6, (300, 2)).astype(float)
    qd = rng.integers(-2, 8, (120, 2)).astype(float)
    t = cKDTree(dup, leafsize=10)
    d, i = t.query(qd, k=10)
    out.append({"name": "duplicates", "m": 2, "leafsize": 10, "data": L(dup), "query": L(qd), "k": 10,
                "indices": [int(v) for v in t.indices], "d": L(d), "i": [int(v) for v in np.ravel(i)]})
    # fewer points than k
    few = rng.uniform(0, 10, (4, 2))
    t = cKDTree(few)
    d, i = t.query(np.array([[1.0, 2.0], [5.0, 5.0]]), k=10)
    out.append({"name": "few", "m": 2, "leafsize": 16, "data": L(few), "query": [1.0, 2.0, 5.0, 5.0], "k": 10,
                "indices": [int(v) for v in t.indices], "d": L(d), "i": [int(v) for v in np.ravel(i)]})
    return out


def lm_cases():
    """curve_fit as estimate_fwhm calls it, on synthetic float32 cut-outs."""
    import warnings
    from scipy.optimize import curve_fit
    rng = np.random.default_rng(31)
    half = 8
    yy, xx = np.mgrid[-half:half + 1, -half:half + 1].astype(float)

    def gauss(c, a, xc, yc, sigma, b):
        return a * np.exp(-((c[0] - xc) ** 2 + (c[1] - yc) ** 2) / (2 * sigma * sigma)) + b

    out = []
    for n in range(60):
        a = rng.uniform(20, 3000) if n % 10 else rng.uniform(0, 5)
        xc, yc = rng.uniform(-1.5, 1.5, 2)
        s = rng.uniform(0.5, 3.5)
        b = rng.uniform(50, 400)
        img = gauss((xx, yy), a, xc, yc, s, b) + rng.normal(0, rng.uniform(1, 15), xx.shape)
        c = img.astype(np.float32)
        b0 = float(np.median(np.concatenate([c[0], c[-1], c[:, 0], c[:, -1]])))
        p0 = [c.max() - b0, 0.0, 0.0, 1.5, b0]
        maxfev = 400 if n % 7 else 25
        rec = {"c": F32(c), "p0": L(p0), "maxfev": maxfev}
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                p, _, info, _, ier = curve_fit(gauss, (xx.ravel(), yy.ravel()), c.ravel().astype(float), p0=p0,
                                               maxfev=maxfev, full_output=True)
            rec.update(p=L(p), ier=int(ier), nfev=int(info["nfev"]))
        except RuntimeError:
            rec.update(p=None, ier=None, nfev=None)
        out.append(rec)
    return out


def stats_cases():
    from astropy.stats import SigmaClip
    rng = np.random.default_rng(41)
    out = {}
    clips = []
    for rows, n in ((12, 1500), (10, 200), (5, 16384)):
        d = rng.normal(100, 5, (rows, n)).astype(np.float32)
        d[:, ::37] += rng.uniform(30, 300, d[:, ::37].shape).astype(np.float32)
        d[1, ::3] = np.nan
        d[2, :] = np.nan
        d[3, :5] = np.inf
        d[4] = np.round(d[4])  # many ties
        r, lo, hi = SigmaClip(sigma=3, maxiters=10)(d, axis=-1, masked=False, return_bounds=True, copy=True)
        with warnings_off():
            med = np.nanmedian(r, axis=-1)
            std = np.nanstd(r, axis=-1)
        clips.append({"shape": [rows, n], "data": F32(d), "lo": L(lo), "hi": L(hi),
                      "nan": [int(v) for v in np.flatnonzero(np.isnan(r.ravel()))],
                      "median": F32(med), "std": F32(std)})
    out["clip"] = clips
    sums = []
    for n in (1, 5, 7, 8, 9, 16, 17, 127, 128, 129, 135, 256, 1000, 16384, 100001):
        a = (rng.normal(0, 1000, n) * rng.uniform(0.1, 10, n)).astype(np.float32)
        sums.append({"x": F32(a), "s32": f(np.sum(a)), "s64": f(np.sum(a.astype(np.float64)))})
    out["sum"] = sums
    meds = []
    for n in (1, 2, 3, 4, 9, 10, 599, 600, 601, 1000):
        a = rng.normal(0, 1, n).astype(np.float32)
        a[rng.random(n) < 0.2] = np.nan
        meds.append({"x": F32(a), "nanmedian": f(np.nanmedian(a)), "median": f(np.median(a)),
                     "nanmedian64": f(np.nanmedian(a.astype(np.float64)))})
    out["median"] = meds
    return out


class warnings_off:
    def __enter__(self):
        import warnings
        self.c = warnings.catch_warnings()
        self.c.__enter__()
        warnings.simplefilter("ignore")

    def __exit__(self, *a):
        self.c.__exit__(*a)


def ndimage_cases():
    from scipy.ndimage import convolve, generic_filter, maximum_filter, spline_filter
    from photutils.background.interpolators import _BkgZoomInterpolator
    rng = np.random.default_rng(53)
    out = {}
    img = rng.normal(0, 10, (60, 50)).astype(np.float32)
    img[20:23, 30:33] += 200
    k = rng.normal(0, 1, (7, 7))
    k[0, 0] = k[6, 6] = k[0, 6] = k[6, 0] = 0.0
    k[3, 1] = 1e-17
    k -= k[k != 0].mean() * (k != 0)
    out["convolve"] = {"img": F32(img), "shape": [60, 50], "k": L(k), "ks": [7, 7],
                       "out": F32(convolve(img, k, mode="constant", cval=0.0))}
    out["maximum"] = [{"size": list(sz), "out": F32(maximum_filter(img, size=sz, mode="constant", cval=0.0))}
                      for sz in ((5, 5), (4, 3), (1, 7))]
    mesh = rng.normal(100, 3, (9, 13)).astype(np.float32)
    mesh[0, :4] = np.nan
    mesh[5, 5] = np.nan
    mesh[8, 10:] = np.nan
    from scipy.ndimage import generic_filter as gf
    with warnings_off():
        out["nanmedian3"] = {"mesh": F32(mesh), "shape": [9, 13],
                             "out": F32(gf(mesh, np.nanmedian, size=(3, 3), mode="constant", cval=np.nan))}
    zooms = []
    for (ny, nx), (by, bx), (h, w) in (((7, 9), (16, 16), (100, 130)), ((5, 6), (32, 24), (150, 141)),
                                       ((1, 4), (8, 8), (8, 30)), ((3, 3), (128, 128), (300, 320))):
        m = (rng.normal(100, 3, (ny, nx)) + np.arange(nx) * 0.7).astype(np.float32)
        z = _BkgZoomInterpolator()(m, shape=(h, w), dtype=np.float32, box_size=np.array([by, bx]))
        zooms.append({"mesh": F32(m), "shape": [ny, nx], "box": [by, bx], "out_shape": [h, w], "out": F32(z),
                      "coef": L(spline_filter(m, 3, output=np.float64, mode="reflect"))})
    out["zoom"] = zooms
    from photutils.background import Background2D
    idw = []
    for ny, nx, r, holes in ((24, 32, 11.3, 0), (31, 47, 15.2, 6), (9, 12, 4.1, 2), (6, 6, 9.0, 3)):
        yy, xx = np.mgrid[0:ny, 0:nx]
        m = (rng.normal(100, 3, (ny, nx)) + xx * 0.4 - yy * 0.25).astype(np.float32)
        m[(yy - ny / 2 + 0.3) ** 2 + (xx - nx / 2 - 0.2) ** 2 > r * r] = np.nan
        for _ in range(holes):
            m[rng.integers(0, ny), rng.integers(0, nx)] = np.nan
        filled = Background2D._interpolate_grid(None, m)  # self is not used
        idw.append({"mesh": F32(m), "shape": [ny, nx], "out": F32(filled)})
    out["idw"] = idw
    return out


if __name__ == "__main__":
    write("model", model_cases())
    write("catalog", catalog_cases())
    write("pymath", pymath_cases())
    write("kdtree", kdtree_cases())
    write("lm", lm_cases())
    write("stats", stats_cases())
    write("ndimage", ndimage_cases())
    for p in sorted(OUT.iterdir()):
        print(p.name, p.stat().st_size)
