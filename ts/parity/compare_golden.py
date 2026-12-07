"""Compare two directories of reference dumps (determinism check of PLAN.md §3, Phase 0 task 3).

    python ts/parity/compare_golden.py DIR_A DIR_B

Timings (keys ending in ``_s``, ``wall_s``, ``elapsed_s``), the environment block of input.json and the free text of the
verbose log are ignored; everything else must be identical, including array hashes. Prints the first differences per
file and exits with 1 when any file differs.
"""
import gzip
import json
import sys
from pathlib import Path

IGNORE = {"pip_freeze", "git_describe", "git_commit", "python", "threads"}


def load(p: Path):
    with gzip.open(p, "rt") as fh:
        return json.load(fh)


def strip(o):
    if isinstance(o, dict):
        return {k: strip(v) for k, v in o.items() if not k.endswith("_s") and k not in IGNORE}
    if isinstance(o, list):
        return [strip(v) for v in o]
    if isinstance(o, str) and o.endswith(" s") and o.replace(".", "", 1)[:-2].isdigit():
        return "<time>"
    return o


def diff(a, b, path="", out=None, limit=8):
    out = [] if out is None else out
    if len(out) >= limit:
        return out
    if type(a) is not type(b):
        out.append(f"{path}: {type(a).__name__} vs {type(b).__name__}")
    elif isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                out.append(f"{path}/{k}: only in {'B' if k not in a else 'A'}")
            else:
                diff(a[k], b[k], f"{path}/{k}", out, limit)
    elif isinstance(a, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} vs {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out, limit)
    elif a != b:
        out.append(f"{path}: {str(a)[:80]} vs {str(b)[:80]}")
    return out


def main(a: str, b: str) -> int:
    bad = 0
    for case in sorted(p.name for p in Path(a).iterdir() if p.is_dir()):
        for f in sorted((Path(a) / case).glob("*.json.gz")):
            g = Path(b) / case / f.name
            if not g.exists():
                print(f"{case}/{f.name}: missing in B")
                bad += 1
                continue
            d = diff(strip(load(f)), strip(load(g)))
            if d:
                bad += 1
                print(f"{case}/{f.name}: DIFFERENT")
                for line in d:
                    print("   ", line)
        print(f"{case}: {'identical' if not bad else 'see above'}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
