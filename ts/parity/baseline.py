"""Baseline table of the reference (PLAN.md Phase 0 task 4) from the dumps, as Markdown.

    python ts/parity/baseline.py ts/parity/golden [ts/parity/golden-local]

Columns: outcome, accepted cascade step, pairs, median residual, f, psi, tilt, Python time; then the dependencies
(Hough disc, redetection, pre-smoothing) and whether a tie in the pose count cube could change the accepted pose.
"""
import gzip
import json
import sys
from pathlib import Path


def load(d: Path, name: str):
    p = d / f"{name}.json.gz"
    if not p.exists():
        return None
    with gzip.open(p, "rt") as fh:
        return json.load(fh)


def ties(pose) -> str:
    """Raster candidates whose count ties with the first rejected cell of the same cube (top 3 per focal scale)."""
    cubes = [e for e in pose if e["fn"] == "pose_cube"]
    n = 0
    for e in cubes:
        top = e["out"]["top50"]
        if len(top) > 3 and top[2][0] == top[3][0]:
            n += 1
    return f"{n}/{len(cubes)} cubes"


def row(d: Path) -> str:
    inp = load(d, "input")
    oc = inp["outcome"]
    cas = load(d, "cascade") or []
    det = load(d, "detections") or []
    disc = load(d, "disc") or []
    pose = load(d, "pose") or []
    lf = next((e for e in det if e["fn"] == "load_frame"), None)
    info = lf["out"]["info"] if lf and "out" in lf else {}
    shape = lf["out"]["frame"]["shape"] if lf and "out" in lf else None
    mpx = f"{shape[0] * shape[1] / 1e6:.1f}" if shape else "?"
    redet = [e["args"]["fwhm"] for e in det if e["fn"] == "redetect"]
    cal = next((e for e in cas if e["fn"] == "calibrate"), None)
    cf = next((e for e in cas if e["fn"] == "calibrate_fast"), None)
    log = cf["out"]["log"] if cf and "out" in cf else {}
    acc = log.get("accepted") or {}
    step = f"{acc.get('disc')} / {acc.get('detection')} / {acc.get('parity')} / {log.get('radial_prior')}" if acc else "-"
    hough = "yes" if str(acc.get("disc", "")).startswith("hough") else "no"
    deps = f"hough: {hough}; redetect: {redet or 'no'}; presmooth σ: {info.get('presmooth_sigma')}"
    if oc["outcome"] == "calibrated":
        m = cal["out"]["model"]
        s = oc["summary"]
        import math
        tilt = math.degrees(math.acos(math.cos(math.radians(m["tau_x"])) * math.cos(math.radians(m["tau_y"]))))
        vals = f"{s['n_pairs']} | {s['median_px']:.3f} | {m['f']:.2f} | {m['psi']:.3f} | {tilt:.3f}"
    else:
        vals = " | ".join(["-"] * 5)
        step = f"{oc.get('kind')}: {oc.get('message', '')[:60]}"
    return (f"| {d.name} | {mpx} | {oc['outcome']} | {step} | {vals} | {oc['wall_s']} | {info.get('fwhm_measured')} → "
            f"{info.get('fwhm')} | {deps} | {ties(pose)} |")


def main(*dirs: str) -> int:
    print("| Frame | Mpx | Outcome | Accepted step (disc / detection level / parity / prior) | Pairs | Median px | "
          "f px/rad | ψ ° | Tilt ° | Python time s | FWHM measured → kernel | Depends on | Tie at the top-3 cut |")
    print("|" + "---|" * 14)
    for root in dirs:
        for d in sorted(p for p in Path(root).iterdir() if p.is_dir()):
            print(row(d))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
