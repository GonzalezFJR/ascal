#!/usr/bin/env python3
"""Summary of the usage record of ascal.allandestars.com (DynamoDB table ascal_usage, see README.md).

    python3 deploy/aws/usage_report.py                 # current month
    python3 deploy/aws/usage_report.py 2026-12 2027-01 # given months
    python3 deploy/aws/usage_report.py --all --jsonl   # every record, one JSON per line

Uses the AWS CLI (profile AS unless AWS_PROFILE is set); no Python dependencies.
"""
import json
import os
import statistics
import subprocess
import sys
from collections import Counter
from datetime import datetime, timezone

TABLE, REGION = "ascal_usage", "eu-north-1"
os.environ.setdefault("AWS_PROFILE", "AS")


def aws(*args):
    out = subprocess.run(["aws", "--region", REGION, "--output", "json", *args], check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


def plain(item):
    rec = {}
    for k, v in item.items():
        (t, x), = v.items()
        rec[k] = float(x) if t == "N" else x
    return rec


def records(months):
    if months is None:
        return [plain(i) for i in aws("dynamodb", "scan", "--table-name", TABLE)["Items"]]
    out = []
    for m in months:
        out += [plain(i) for i in aws("dynamodb", "query", "--table-name", TABLE, "--key-condition-expression", "#m = :m",
                                      "--expression-attribute-names", '{"#m":"month"}',
                                      "--expression-attribute-values", json.dumps({":m": {"S": m}}))["Items"]]
    return out


def med(xs):
    xs = [x for x in xs if isinstance(x, float)]
    return f"{statistics.median(xs):.2f}" if xs else "-"


def main(argv):
    months = None if "--all" in argv else ([a for a in argv if not a.startswith("--")]
                                           or [datetime.now(timezone.utc).strftime("%Y-%m")])
    recs = sorted(records(months), key=lambda r: r["ts"])
    if "--jsonl" in argv:
        for r in recs:
            print(json.dumps(r, ensure_ascii=False))
        return
    print(f"{len(recs)} jobs ({'all months' if months is None else ', '.join(months)})")
    for label, keep in (("own frames", lambda r: not r.get("example")), ("examples", lambda r: r.get("example"))):
        rs = [r for r in recs if keep(r)]
        if not rs:
            continue
        out = Counter(r.get("outcome") for r in rs)
        ok = [r for r in rs if r.get("outcome") == "success"]
        print(f"\n{label}: {len(rs)} jobs, {sum(int(r.get('n_frames', 1)) for r in rs)} frames; "
              + ", ".join(f"{k} {v}" for k, v in out.most_common()))
        errs = Counter(r.get("error_kind") for r in rs if r.get("outcome") == "error")
        if errs:
            print("  errors: " + ", ".join(f"{k} {v}" for k, v in errs.most_common()))
        if ok:
            print(f"  successful: median {med([r.get('median_px') for r in ok])} px, {med([r.get('n_pairs') for r in ok])} pairs, "
                  f"{med([r.get('mpx') for r in ok])} Mpx, total {med([r.get('total_s') for r in ok])} s "
                  f"(detection {med([r.get('detection_s') for r in ok])} s)")
        print("  formats: " + ", ".join(f"{k} {v}" for k, v in Counter(r.get("format") for r in rs).most_common()))
        print("  browsers: " + ", ".join(f"{k}{' (mobile)' if m else ''} {v}" for (k, m), v in
                                         Counter((r.get("browser"), r.get("mobile")) for r in rs).most_common()))


if __name__ == "__main__":
    main(sys.argv[1:])
