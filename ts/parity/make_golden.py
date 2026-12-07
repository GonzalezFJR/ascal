"""Reference dumps of the Python pipeline for the TypeScript port (docs/port-ts/PLAN.md §4.1).

    ts/parity/.venv/bin/python ts/parity/make_golden.py --cases ts/parity/cases/examples.json [--only ID,...]
        [--out ts/parity/golden] [--cache ts/parity/cache]

The pipeline runs exactly as one job of the web app (``ascal.web.worker``): ``load_frame(keep_image=True,
fwhm="auto")``, ``calibrate([frame], site)`` and ``build_result``. Nothing in ``ascal/`` is edited: the stage functions
are wrapped by monkeypatching, and every call is recorded with its inputs, outputs and the call that contains it.

Outputs, per case, in ``<out>/<id>/`` (see the table of PLAN.md §4.1):

    input.json  decode.json  time.json  disc.json  fwhm.json  background.json  detections.json  catalog.json
    pose.json  refine.json  cascade.json  result.json  calls.json  (all gzipped: *.json.gz)  log.txt

Arrays larger than ``BIG`` elements (image planes, masks, distance maps, pose count cubes) are not written to the
dumps: they are described by shape, dtype, statistics and the sha256 of their bytes, and the bytes go to the
content-addressed cache ``<cache>/<sha256>.<dtype>`` (gitignored; the TS side reads them for stage tests in isolation).

JSON conventions: non-finite floats are written as the strings "nan", "inf" and "-inf"; datetimes as ISO strings
(naive UTC). Timings live under keys ending in ``_s`` and are ignored by the determinism check (compare_golden.py).

The time budget of the cascade is set to ``--max-time`` (default 1e6 s) so that the reference does not depend on the
speed of the machine; the web app uses 40-180 s.
"""
from __future__ import annotations

import argparse
import contextlib
import gzip
import hashlib
import io
import json
import math
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
BIG = 50_000                      # arrays with more elements go to the cache


# ---------------------------------------------------------------------- serialisation

def _float(v: float) -> Any:
    v = float(v)
    if math.isnan(v):
        return "nan"
    if math.isinf(v):
        return "inf" if v > 0 else "-inf"
    return v


class Recorder:
    def __init__(self, cache: Path):
        self.cache = cache
        self.cache.mkdir(parents=True, exist_ok=True)
        self.events: List[Dict[str, Any]] = []
        self.stack: List[int] = []
        self.frames: Dict[int, str] = {}
        self.catalog: Dict[str, Dict[str, Any]] = {}

    # -- arrays
    def array(self, a: Any, *, force_cache: bool = False) -> Any:
        a = np.asarray(a)
        if a.dtype == bool:
            a8 = a.astype(np.uint8)
        else:
            a8 = a
        if a.size <= BIG and not force_cache:
            return self.plain(a8.tolist()) if a.dtype != bool else [bool(v) for v in a.ravel()] if a.ndim == 1 else a.tolist()
        b = np.ascontiguousarray(a8)
        sha = hashlib.sha256(b.tobytes()).hexdigest()
        name = f"{sha}.{b.dtype.name}"
        p = self.cache / name
        if not p.exists():
            p.write_bytes(b.tobytes())
        out: Dict[str, Any] = {"__array__": True, "shape": list(a.shape), "dtype": str(a.dtype), "sha256": sha, "cache": name}
        if a.dtype != bool and a.size:
            f = b.astype(np.float64)
            fin = np.isfinite(f)
            if fin.any():
                g = f[fin]
                out["stats"] = {"min": float(g.min()), "max": float(g.max()), "mean": float(g.mean()),
                                "median": float(np.median(g)), "n_nonfinite": int((~fin).sum())}
        elif a.dtype == bool:
            out["count_true"] = int(a.sum())
        return out

    def plain(self, v: Any) -> Any:
        """Python/numpy value -> JSON-able value (arrays in full)."""
        if v is None or isinstance(v, (bool, str)):
            return v
        if isinstance(v, (bool, np.bool_)):
            return bool(v)
        if isinstance(v, (int, np.integer)):
            return int(v)
        if isinstance(v, (float, np.floating)):
            return _float(v)
        if isinstance(v, np.ndarray):
            return self.array(v)
        if isinstance(v, datetime):
            return v.isoformat()
        if isinstance(v, Path):
            return str(v)
        if isinstance(v, dict):
            return {str(k): self.plain(x) for k, x in v.items()}
        if isinstance(v, (list, tuple)):
            return [self.plain(x) for x in v]
        from ascal.model import CameraModel
        if isinstance(v, CameraModel):
            return self.model(v)
        return repr(v)

    # -- domain objects
    def model(self, m: Any) -> Dict[str, Any]:
        d = {k: v for k, v in m.to_dict().items() if k != "derived"}
        d["meta"] = self.plain(m.meta)
        return self.plain(d)

    def detections(self, d: Any) -> Dict[str, Any]:
        return {"x": self.array(d.x), "y": self.array(d.y), "flux": self.array(d.flux), "peak": self.array(d.peak),
                "background": _float(d.background), "noise": _float(d.noise)}

    def frame(self, fr: Any) -> Dict[str, Any]:
        label = self.frames.get(id(fr))
        if label is None:
            label = fr.info.get("parity", "direct")
            self.frames[id(fr)] = label
        x = np.ascontiguousarray(np.asarray(fr.detections.x, float))
        return {"frame": label, "n_det": len(fr.detections), "det_x_sha256": hashlib.sha256(x.tobytes()).hexdigest()[:16],
                "disc": self.plain(fr.disc), "utc": fr.utc.isoformat(), "shape": list(fr.shape)}

    def pairs(self, p: Any) -> Dict[str, Any]:
        return {f: self.array(getattr(p, f)) for f in ("alt", "az", "x", "y", "mag", "hip", "flux", "frame")}

    def stars_key(self, lat, lon, t, min_alt, max_mag) -> str:
        from ascal import config
        return json.dumps([lat, lon, t.isoformat(), min_alt, max_mag, bool(config.get("refraction")),
                           float(config.get("elev", 0.0) or 0.0)])

    # -- calls
    def call(self, name: str, fn: Callable, args_ser: Callable[..., Dict[str, Any]] | None,
             out_ser: Callable[[Any], Any] | None, *args: Any, **kwargs: Any) -> Any:
        ev: Dict[str, Any] = {"seq": len(self.events), "fn": name, "parent": self.stack[-1] if self.stack else None}
        self.events.append(ev)
        if args_ser is not None:
            ev["args"] = args_ser(*args, **kwargs)
        self.stack.append(ev["seq"])
        t0 = time.perf_counter()
        try:
            out = fn(*args, **kwargs)
        except Exception as exc:
            ev["raised"] = {"type": type(exc).__name__, "message": str(exc)}
            ev["call_s"] = round(time.perf_counter() - t0, 4)
            raise
        finally:
            self.stack.pop()
        ev["call_s"] = round(time.perf_counter() - t0, 4)
        if out_ser is not None:
            ev["out"] = out_ser(out)
        return out

    def note(self, name: str, **data: Any) -> Dict[str, Any]:
        ev = {"seq": len(self.events), "fn": name, "parent": self.stack[-1] if self.stack else None, **data}
        self.events.append(ev)
        return ev


# ---------------------------------------------------------------------- patches

def install(rec: Recorder) -> None:
    import cv2
    import photutils.background
    import photutils.detection
    import scipy.optimize

    from ascal import bootstrap, catalog, config, detect, fast, match, model
    from ascal.web import worker

    def patch(mod: Any, attr: str, wrapper: Callable) -> None:
        setattr(mod, attr, wrapper)

    # ---- input
    read_image0 = detect.read_image
    patch(detect, "read_image", lambda path: rec.call(
        "read_image", read_image0, lambda p: {"path": Path(p).name},
        lambda g: {"plane": rec.array(g, force_cache=True), "shape": list(g.shape), "dtype": str(g.dtype)}, path))

    read_exif0 = detect.read_exif
    patch(detect, "read_exif", lambda path: rec.call("read_exif", read_exif0, lambda p: {"path": Path(p).name},
                                                    rec.plain, path))

    frame_time0 = detect.frame_time
    patch(detect, "frame_time", lambda path, **kw: rec.call(
        "frame_time", frame_time0, lambda p, **k: {"path": Path(p).name, **rec.plain(k)},
        lambda r: {"utc": r[0].isoformat(), "exposure_s": r[1]}, path, **kw))

    # ---- disc
    sky_disc0 = detect.sky_disc
    patch(detect, "sky_disc", lambda gray: rec.call("sky_disc", sky_disc0, lambda g: {"gray": rec.array(g, force_cache=True)},
                                                     rec.plain, gray))

    hough0 = cv2.HoughCircles
    patch(cv2, "HoughCircles", lambda img, *a, **k: rec.call(
        "HoughCircles", hough0, lambda i, *aa, **kk: {"image": rec.array(i, force_cache=True), "args": rec.plain(list(aa)),
                                                      "kwargs": rec.plain(kk)},
        lambda c: None if c is None else rec.plain(c.tolist()), img, *a, **k))

    rdc0 = config.robust_disc_candidates
    patch(config, "robust_disc_candidates", lambda gray, n=4: rec.call(
        "robust_disc_candidates", rdc0, lambda g, n=4: {"gray": rec.array(g, force_cache=True), "n": n}, rec.plain, gray, n))

    dh0 = fast.disc_hypotheses
    patch(fast, "disc_hypotheses", lambda fr: rec.call("disc_hypotheses", dh0, lambda f: rec.frame(f), rec.plain, fr))

    # ---- FWHM
    ef0 = detect.estimate_fwhm
    patch(detect, "estimate_fwhm", lambda gray, disc, **kw: rec.call(
        "estimate_fwhm", ef0, lambda g, d, **k: {"gray": rec.array(g, force_cache=True), "disc": rec.plain(d), **rec.plain(k)},
        rec.plain, gray, disc, **kw))

    curve_fit0 = scipy.optimize.curve_fit
    n_cf = {"n": 0}

    def curve_fit(f, xdata, ydata, p0=None, **kw):
        def run(f, xdata, ydata, p0=None, **kw):
            popt, pcov, info, msg, ier = curve_fit0(f, xdata, ydata, p0=p0, full_output=True, **kw)
            run.extra = {"nfev": int(info["nfev"]), "ier": int(ier), "msg": msg}
            return popt, pcov

        def args_ser(f, xdata, ydata, p0=None, **kw):
            n_cf["n"] += 1
            d = {"p0": rec.plain(list(p0)), "kwargs": rec.plain(kw)}
            d["ydata"] = rec.plain(np.asarray(ydata).tolist())
            return d

        seq = len(rec.events)
        out = rec.call("curve_fit", run, args_ser, lambda r: {"popt": rec.plain(list(r[0]))}, f, xdata, ydata, p0=p0, **kw)
        rec.events[seq]["out"].update(getattr(run, "extra", {}))
        return out

    patch(scipy.optimize, "curve_fit", curve_fit)

    # ---- detection
    Background2D0 = photutils.background.Background2D

    class Background2D(Background2D0):
        def __init__(self, data, box_size, **kw):
            mask = kw.get("mask")
            super().__init__(data, box_size, **kw)
            ev = rec.note("Background2D", args={
                "data": rec.array(data, force_cache=True), "box_size": rec.plain(self.box_size),
                "mask": None if mask is None else rec.array(np.asarray(mask, bool), force_cache=True),
                "exclude_percentile": self.exclude_percentile, "filter_size": rec.plain(self.filter_size)})
            stats = np.array(self._bkg_stats, copy=True)
            rms = np.array(self._bkgrms_stats, copy=True)
            ev["out"] = {
                "box_stats": rec.array(stats), "box_rms": rec.array(rms), "n_good": rec.array(self._ngood),
                "excluded": int(np.isnan(stats).sum()),
                "mesh_interp": rec.array(self._interpolate_grid(stats)),
                "rms_mesh_interp": rec.array(self._interpolate_grid(rms)),
            }
            ev["out"]["mesh"] = rec.array(self.background_mesh)
            ev["out"]["rms_mesh"] = rec.array(self.background_rms_mesh)
            ev["out"]["background_rms_median"] = _float(self.background_rms_median)
            ev["out"]["background_median"] = _float(self.background_median)
            self._rec_ev = ev

        @property
        def background(self):
            img = super().background
            ev = self._rec_ev
            if "background" not in ev["out"]:
                h, w = img.shape
                ys = np.unique(np.linspace(0, h - 1, 61).round().astype(int))
                xs = np.unique(np.linspace(0, w - 1, 61).round().astype(int))
                ev["out"]["background"] = rec.array(img, force_cache=True)
                ev["out"]["background_samples"] = {"ys": ys.tolist(), "xs": xs.tolist(),
                                                   "values": rec.plain(img[np.ix_(ys, xs)].tolist())}
            return img

    patch(photutils.background, "Background2D", Background2D)

    DAO0 = photutils.detection.DAOStarFinder

    class DAOStarFinder(DAO0):
        def __call__(self, data, mask=None):
            ev = rec.note("DAOStarFinder", args={
                "data": rec.array(data, force_cache=True), "threshold": _float(self.threshold), "fwhm": _float(self.fwhm),
                "sharpness_range": rec.plain(list(self.sharpness_range)), "roundness_range": rec.plain(list(self.roundness_range)),
                "min_separation": _float(self.min_separation), "ratio": _float(self.ratio), "theta": _float(self.theta),
                "sigma_radius": _float(self.sigma_radius), "exclude_border": bool(self.exclude_border)})
            t0 = time.perf_counter()
            table = super().__call__(data, mask=mask)
            ev["call_s"] = round(time.perf_counter() - t0, 4)
            if table is None:
                ev["out"] = None
            else:
                ev["out"] = {c: rec.array(np.asarray(table[c])) for c in table.colnames}
            return table

    patch(photutils.detection, "DAOStarFinder", DAOStarFinder)

    ds0 = detect.detect_stars

    def ds_args(gray, **kw):
        m = kw.get("mask")
        return {"gray": rec.array(gray, force_cache=True), "mask": None if m is None else rec.array(np.asarray(m) > 0, force_cache=True),
                **rec.plain({k: v for k, v in kw.items() if k != "mask"})}

    patch(detect, "detect_stars", lambda gray, **kw: rec.call("detect_stars", ds0, ds_args, rec.detections, gray, **kw))

    redetect0 = detect.Frame.redetect

    def redetect(self, fwhm):
        return rec.call("redetect", redetect0, lambda s, f: {"fwhm": float(f), "frame": rec.frame(s)},
                        lambda _: rec.frame(self), self, fwhm)

    patch(detect.Frame, "redetect", redetect)

    lf0 = detect.load_frame

    def load_frame(path, **kw):
        def out(fr):
            rec.frames[id(fr)] = "direct"
            return {"frame": rec.frame(fr), "info": rec.plain(fr.info), "detections": rec.detections(fr.detections),
                    "exposure_s": fr.exposure_s}
        return rec.call("load_frame", lf0, lambda p, **k: {"path": Path(p).name, **rec.plain(k)}, out, path, **kw)

    patch(detect, "load_frame", load_frame)

    # ---- catalogue
    ss0 = catalog.sky_stars

    def sky_stars(lat, lon, t, *, min_alt=0.0, max_mag=6.5, catalog=None, model=None, mask=None):
        key = rec.stars_key(lat, lon, t, min_alt, max_mag)

        def out(s):
            if key not in rec.catalog:
                st = ss0(lat, lon, t, min_alt=min_alt, max_mag=max_mag, catalog=catalog)
                from ascal import config as cfg
                rec.catalog[key] = {"lat": lat, "lon": lon, "utc": t.isoformat(), "min_alt": min_alt, "max_mag": max_mag,
                                    "refraction": bool(cfg.get("refraction")), "elev": float(cfg.get("elev", 0.0) or 0.0),
                                    "hip": rec.plain(st.hip.tolist()), "mag": rec.plain(st.mag.tolist()),
                                    "alt": rec.plain(st.alt.tolist()), "az": rec.plain(st.az.tolist()),
                                    "airmass": rec.plain(st.airmass.tolist())}
            d = {"key": key, "n": len(s)}
            if s.in_frame is not None:
                d["n_in_frame"] = int(np.sum(s.in_frame))
            return d

        return rec.call("sky_stars", ss0, lambda *a, **k: {"key": key, "model": None if model is None else rec.model(model),
                                                            "mask": mask is not None},
                        out, lat, lon, t, min_alt=min_alt, max_mag=max_mag, catalog=catalog, model=model, mask=mask)

    for mod in (catalog, bootstrap, fast):
        patch(mod, "sky_stars", sky_stars)

    # ---- fitting
    fit0 = model.fit

    def fit_args(m, alt, az, x, y, **kw):
        return {"model": rec.model(m), "alt": rec.array(np.asarray(alt, float)), "az": rec.array(np.asarray(az, float)),
                "x": rec.array(np.asarray(x, float)), "y": rec.array(np.asarray(y, float)), **rec.plain(kw)}

    def fit(m, alt, az, x, y, **kw):
        return rec.call("fit", fit0, fit_args, rec.model, m, alt, az, x, y, **kw)

    for mod in (model, bootstrap, fast):
        patch(mod, "fit", fit)

    rf0 = model.robust_fit

    def robust_fit(m, alt, az, x, y, **kw):
        return rec.call("robust_fit", rf0, fit_args, lambda r: {"model": rec.model(r[0]), "keep": rec.array(r[1])},
                        m, alt, az, x, y, **kw)

    for mod in (model, bootstrap):
        patch(mod, "robust_fit", robust_fit)

    assoc0 = match.associate

    def associate(m, stars, det, **kw):
        def args(m, stars, det, **k):
            return {"model": rec.model(m), "n_stars": len(stars),
                    "stars_in_frame": None if stars.in_frame is None else int(np.sum(stars.in_frame)),
                    "n_det": len(det), **rec.plain({kk: (vars(v) if kk == "zp" and v is not None else v) for kk, v in k.items()})}
        return rec.call("associate", assoc0, args, rec.pairs, m, stars, det, **kw)

    for mod in (match, bootstrap, fast):
        patch(mod, "associate", associate)

    um0 = match.unique_mutual
    patch(match, "unique_mutual", lambda p, d, r: rec.call(
        "unique_mutual", um0, lambda p, d, r: {"n_pred": int(p.shape[0]), "n_det": int(d.shape[0]), "radius": float(r)},
        lambda o: {"i": rec.array(o[0]), "j": rec.array(o[1])}, p, d, r))

    # ---- refinement and cascade
    refine0 = bootstrap.refine

    def refine(m, frames, site, cat, **kw):
        def out(r):
            return {"model": rec.model(r.model), "inliers": rec.array(r.inliers), "pairs": rec.pairs(r.pairs),
                    "info": rec.plain(r.info)}
        return rec.call("refine", refine0, lambda m, frs, s, c, **k: {
            "model": rec.model(m), "frames": [rec.frame(f) for f in frs],
            **rec.plain({kk: v for kk, v in k.items() if kk != "verbose"})}, out, m, frames, site, cat, **kw)

    for mod in (bootstrap, fast):
        patch(mod, "refine", refine)

    mirrored0 = fast.mirrored

    def mirrored(fr):
        g = mirrored0(fr)
        rec.frames[id(g)] = "mirror"
        return g

    patch(fast, "mirrored", mirrored)

    DistMap0 = fast.DistMap

    class DistMap(DistMap0):
        def __init__(self, xy, shape, q):
            super().__init__(xy, shape, q)
            rec.note("DistMap", args={"xy": rec.array(np.asarray(xy, float)), "shape": list(shape), "q": int(q)},
                     out={"H": self.H, "W": self.W, "d": rec.array(self.d, force_cache=True)})

    patch(fast, "DistMap", DistMap)

    class NumpyProxy:
        """numpy for ascal.fast, recording the pose count cubes passed to argsort(axis=None)."""

        def __getattr__(self, k):
            return getattr(np, k)

        def argsort(self, a, axis=-1, **kw):
            r = np.argsort(a, axis=axis, **kw)
            if axis is None and np.ndim(a) == 3:
                a = np.asarray(a)
                top = r[::-1][:50]
                idx = np.unravel_index(top, a.shape)
                rec.note("pose_cube", out={"cube": rec.array(a, force_cache=True), "max": int(a.max()),
                                           "top50": [[int(a[i, j, k]), int(i), int(j), int(k)] for i, j, k in zip(*idx)]})
            return r

    fast.np = NumpyProxy()

    rp0 = fast.raster_pose
    patch(fast, "raster_pose", lambda fr, site, cat, disc, **kw: rec.call(
        "raster_pose", rp0, lambda f, s, c, d, **k: {"frame": rec.frame(f), "disc": rec.plain(d), **rec.plain(k)},
        lambda o: [{"n": int(n), "model": rec.model(m)} for n, m in o], fr, site, cat, disc, **kw))

    qp0 = fast.quick_pose_fit
    patch(fast, "quick_pose_fit", lambda m, fr, site, cat: rec.call(
        "quick_pose_fit", qp0, lambda m, f, s, c: {"model": rec.model(m), "frame": rec.frame(f)},
        lambda o: {"n": int(o[0]), "model": rec.model(o[1])}, m, fr, site, cat))

    gate0 = fast.gate
    patch(fast, "gate", lambda r, fr, site, cat, margin: rec.call(
        "gate", gate0, lambda r, f, s, c, mg: {"model": rec.model(r.model), "frame": rec.frame(f), "margin": float(mg),
                                                "n_inliers": int(r.inliers.sum())},
        lambda o: {"ok": bool(o[0]), "why": o[1]}, r, fr, site, cat, margin))

    cf0 = fast.calibrate_fast
    patch(fast, "calibrate_fast", lambda frame, site, **kw: rec.call(
        "calibrate_fast", cf0, lambda f, s, **k: {"frame": rec.frame(f), "deadline_set": k.get("deadline") is not None},
        lambda o: {"model": rec.model(o[0].model), "inliers": rec.array(o[0].inliers), "log": rec.plain(o[1])},
        frame, site, **kw))

    cal0 = bootstrap.calibrate

    def calibrate(frames, site, **kw):
        def out(r):
            return {"model": rec.model(r.model), "inliers": rec.array(r.inliers), "pairs": rec.pairs(r.pairs),
                    "info": rec.plain(r.info), "summary": rec.plain(r.summary())}
        return rec.call("calibrate", cal0, lambda frs, s, **k: {"frames": [rec.frame(f) for f in frs], "site": vars(s),
                                                                 **rec.plain({kk: v for kk, v in k.items() if kk != "verbose"})},
                        out, frames, site, **kw)

    patch(bootstrap, "calibrate", calibrate)

    br0 = worker.build_result
    patch(worker, "build_result", lambda frame, result, site, **kw: rec.call(
        "build_result", br0, None, lambda o: o, frame, result, site, **kw))


# ---------------------------------------------------------------------- run

STAGES = {
    "decode": ("read_image",),
    "time": ("read_exif", "frame_time"),
    "disc": ("sky_disc", "robust_disc_candidates", "HoughCircles", "disc_hypotheses"),
    "fwhm": ("estimate_fwhm", "curve_fit"),
    "background": ("Background2D",),
    "detections": ("load_frame", "detect_stars", "DAOStarFinder", "redetect"),
    "pose": ("DistMap", "pose_cube", "raster_pose", "quick_pose_fit"),
    "refine": ("refine", "fit", "robust_fit", "associate", "unique_mutual", "gate", "sky_stars"),
    "cascade": ("calibrate_fast", "calibrate"),
}


def environment() -> Dict[str, Any]:
    def run(*cmd: str) -> str:
        try:
            return subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
        except Exception as exc:  # pragma: no cover
            return f"unavailable: {exc}"
    return {"git_describe": run("git", "describe", "--always", "--dirty", "--tags"),
            "git_commit": run("git", "rev-parse", "HEAD"),
            "pip_freeze": run(sys.executable, "-m", "pip", "freeze").splitlines(),
            "python": sys.version.split()[0],
            "threads": {k: os.environ.get(k) for k in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS")}}


def run_case(case: Dict[str, Any], out_dir: Path, cache: Path, max_time: float, images_root: Path) -> Dict[str, Any]:
    import ascal
    from ascal import config
    from ascal.bootstrap import CalibrationError, Site
    from ascal.web import worker

    rec = Recorder(cache)
    install(rec)
    from ascal import bootstrap, detect

    path = Path(case["file"])
    if not path.is_absolute():
        path = images_root / path
    site = Site(float(case["lat"]), float(case["lon"]), float(case.get("elev") or 0.0))
    t = datetime.fromisoformat(case["utc"]).replace(tzinfo=timezone.utc) if case.get("utc") else None
    opts = {"max_time": max_time, "parity": case.get("parity", "auto"), "workers": 1}
    log = io.StringIO()
    outcome: Dict[str, Any] = {}
    t0 = time.perf_counter()
    with contextlib.redirect_stdout(log), config.options(**opts):
        try:
            frame = detect.load_frame(path, time=t, tz=case.get("tz"), exposure_s=case.get("exposure"), keep_image=True,
                                      fwhm=case.get("fwhm", "auto"))
            t_det = time.perf_counter() - t0
            result = bootstrap.calibrate([frame], site, verbose=True, max_time=max_time)
            t_cal = time.perf_counter() - t0 - t_det
            frame.path = Path(path.name)
            timings = {"detection_s": round(t_det, 2), "calibration_s": round(t_cal, 2), "total_s": round(t_det + t_cal, 2)}
            res = worker.build_result(frame, result, site, timings=timings)
            outcome = {"outcome": "calibrated", "summary": rec.plain({k: v for k, v in result.summary().items()
                                                                      if k not in ("cascade",)})}
        except CalibrationError as exc:
            res = None
            outcome = {"outcome": "error", "kind": "calibration", "error_type": type(exc).__name__, "message": str(exc)}
        except (ValueError, OSError) as exc:
            res = None
            outcome = {"outcome": "error", "kind": "input", "error_type": type(exc).__name__, "message": str(exc)}
    outcome["wall_s"] = round(time.perf_counter() - t0, 2)

    d = out_dir / case["id"]
    d.mkdir(parents=True, exist_ok=True)
    for old in list(d.glob("*.json")) + list(d.glob("*.json.gz")):
        old.unlink()

    def write(name: str, obj: Any) -> None:
        data = json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()
        with open(d / (name + ".gz"), "wb") as fh, gzip.GzipFile(filename="", mode="wb", fileobj=fh, mtime=0,
                                                                   compresslevel=9) as gz:
            gz.write(data)

    write("input.json", {"case": case, "options": rec.plain(opts), "ascal_version": ascal.__version__,
                         "outcome": outcome, **environment()})
    for stage, fns in STAGES.items():
        write(f"{stage}.json", [e for e in rec.events if e["fn"] in fns])
    write("catalog.json", list(rec.catalog.values()))
    write("calls.json", [{k: e.get(k) for k in ("seq", "fn", "parent")} for e in rec.events])
    if res is not None:
        write("result.json", json.loads(json.dumps(res, default=rec.plain)))
    (d / "log.txt").write_text(log.getvalue())
    return outcome


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cases", required=True, help="JSON list of cases (id, file, lat, lon, elev, utc, exposure, tz)")
    ap.add_argument("--only", default="", help="comma-separated case ids")
    ap.add_argument("--out", default=str(ROOT / "ts" / "parity" / "golden"))
    ap.add_argument("--cache", default=str(ROOT / "ts" / "parity" / "cache"))
    ap.add_argument("--images", default="", help="directory the relative file names refer to (default: next to --cases)")
    ap.add_argument("--max-time", type=float, default=1e6)
    a = ap.parse_args()
    cases_path = Path(a.cases)
    cases = json.loads(cases_path.read_text())
    only = set(filter(None, a.only.split(",")))
    images_root = Path(a.images) if a.images else cases_path.parent
    for case in cases:
        if only and case["id"] not in only:
            continue
        # each case in its own process: the patches and the catalogue cache start clean
        if len(cases) > 1 and not os.environ.get("ASCAL_GOLDEN_CHILD"):
            env = dict(os.environ, ASCAL_GOLDEN_CHILD="1")
            cmd = [sys.executable, __file__, "--cases", str(cases_path), "--only", case["id"], "--out", a.out,
                   "--cache", a.cache, "--max-time", str(a.max_time)] + (["--images", a.images] if a.images else [])
            rc = subprocess.run(cmd, env=env).returncode
            if rc:
                print(f"{case['id']}: child failed with code {rc}", file=sys.stderr)
            continue
        oc = run_case(case, Path(a.out), Path(a.cache), a.max_time, images_root)
        s = oc.get("summary", {})
        print(f"{case['id']}: {oc['outcome']} {s.get('n_pairs', '')} pairs, median {s.get('median_px', float('nan')):.3f} px, "
              f"{oc['wall_s']} s" if oc["outcome"] == "calibrated" else f"{case['id']}: {oc}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
