"""Reference for the calibrate paths that the per-frame dumps do not cover (PLAN.md Phase 6): several frames with
decentering, an initial model (direct and mirrored) and evaluate. Uses the committed examples only.

    OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 ts/parity/.venv/bin/python ts/parity/make_extra.py

Writes ts/parity/golden/extra.json.gz (committed).
"""
import gzip
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from ascal import config, detect
from ascal.bootstrap import Site, calibrate, evaluate
from ascal.fast import mirrored

HERE = Path(__file__).resolve().parent


def summary(res):
    d = res.residual_px[res.inliers]
    m = {k: v for k, v in res.model.to_dict().items() if k != "derived"}
    return {"model": m, "n_inliers": int(res.inliers.sum()), "n_pairs": len(res.pairs), "median_px": float(np.median(d)),
            "rms_px": float(np.sqrt(np.mean(d * d))), "accepted": (res.info.get("cascade") or {}).get("accepted"),
            "parity": (res.info.get("cascade") or {}).get("parity"), "n_detections": res.info.get("n_detections"),
            "fwhm": res.info.get("fwhm")}


def pairs(p):
    return {f: np.asarray(getattr(p, f)).tolist() for f in ("x", "y", "hip", "frame")}


def main():
    cases = {c["id"]: c for c in json.load(open(HERE / "cases" / "examples.json"))}
    frames = {}
    for cid, c in cases.items():
        t = datetime.fromisoformat(c["utc"]).replace(tzinfo=timezone.utc)
        frames[cid] = detect.load_frame((HERE / "cases" / c["file"]).resolve(), time=t, exposure_s=c["exposure"],
                                        keep_image=True)
    c = cases["zro_0708"]
    site = Site(c["lat"], c["lon"], c["elev"])
    out = {}
    with config.options(max_time=1e6, workers=1):
        a = calibrate([frames["zro_0708"], frames["zro_0809"]], site, decentering=True, verbose=False)
        out["multi_decentering"] = summary(a)
        b = calibrate([frames["zro_0728"]], site, initial=a.model, verbose=False)
        out["initial"] = summary(b)
        cm = calibrate([mirrored(frames["zro_0728"])], site, initial=a.model.copy(mirror=True), verbose=False)
        out["initial_mirror"] = summary(cm)
        out["evaluate"] = pairs(evaluate(a.model, [frames["zro_0728"]], site))
        out["evaluate_nogate"] = pairs(evaluate(a.model, [frames["zro_0728"]], site, photometric_gate=False))
    with gzip.open(HERE / "golden" / "extra.json.gz", "wt") as f:
        json.dump(out, f)
    for k, v in out.items():
        print(k, {kk: vv for kk, vv in v.items() if kk in ("n_inliers", "median_px", "accepted", "parity")} if "model" in v
              else len(v["x"]))


if __name__ == "__main__":
    main()
