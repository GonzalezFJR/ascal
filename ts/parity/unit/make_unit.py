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


if __name__ == "__main__":
    write("model", model_cases())
    write("catalog", catalog_cases())
    write("pymath", pymath_cases())
    for p in sorted(OUT.iterdir()):
        print(p.name, p.stat().st_size)
