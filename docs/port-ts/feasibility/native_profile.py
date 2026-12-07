"""Per-stage timing and peak memory of ascal 1.0 (native CPython), one image per process."""
import json, sys, time, resource, os
from datetime import datetime, timezone
sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parents[3]))  # repository root
import numpy as np

path, lat, lon, elev, utc, workers = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4] or 0), sys.argv[5], sys.argv[6]
expo = float(sys.argv[7]) if len(sys.argv) > 7 and sys.argv[7] else None
T = {}
t0 = time.perf_counter()
import ascal
from ascal import config, detect
from ascal.bootstrap import Site, calibrate
T["import_s"] = time.perf_counter() - t0

# instrument the stages by wrapping
def wrap(mod, name, key):
    f = getattr(mod, name)
    def g(*a, **k):
        t = time.perf_counter()
        try:
            return f(*a, **k)
        finally:
            T[key] = T.get(key, 0.0) + time.perf_counter() - t
    setattr(mod, name, g)
wrap(detect, "read_image", "decode_s")
wrap(detect, "sky_disc", "disc_s")
wrap(detect, "estimate_fwhm", "fwhm_s")
wrap(detect, "detect_stars", "detect_stars_s")   # includes the fwhm pre-pass detections
import ascal.fast as fast
wrap(fast, "raster_pose", "raster_pose_s")
wrap(fast, "quick_pose_fit", "quick_fit_s")
wrap(fast, "refine", "refine_s")

t = datetime.fromisoformat(utc).replace(tzinfo=timezone.utc)
opts = {} if workers == "auto" else {"workers": int(workers)}
out = {"file": os.path.basename(path), "size_mb": round(os.path.getsize(path) / 1e6, 1), "workers": workers}
try:
    with config.options(**opts):
        t1 = time.perf_counter()
        fr = detect.load_frame(path, time=t, exposure_s=expo, keep_image=True)
        T["load_frame_s"] = time.perf_counter() - t1
        out.update(shape=list(fr.shape), mpx=round(fr.shape[0] * fr.shape[1] / 1e6, 1), n_det=len(fr.detections), tiles=fr.info["detect_kwargs"]["tiles"])
        t2 = time.perf_counter()
        res = calibrate([fr], Site(lat, lon, elev), verbose=False, max_time=180)
        T["calibrate_s"] = time.perf_counter() - t2
    s = res.summary()
    out.update(ok=True, n_pairs=s["n_pairs"], median_px=round(s["median_px"], 3), rms_px=round(s["rms_px"], 3),
               f=round(res.model.f, 2), psi=round(res.model.psi, 3), cx=round(res.model.cx, 2), cy=round(res.model.cy, 2),
               steps=len(res.info["cascade"]["steps"]))
except Exception as e:
    out.update(ok=False, error=f"{type(e).__name__}: {e}"[:200])
out["T"] = {k: round(v, 2) for k, v in T.items()}
ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
ruc = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024
out["peak_rss_mb"] = round(ru); out["peak_child_rss_mb"] = round(ruc)
print(json.dumps(out))
