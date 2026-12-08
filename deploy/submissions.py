"""Usage record of the public web app (ASCAL_WEB_LOG): how many uploads there were and whether they worked.

    python deploy/submissions.py --host HOST [--since 2026-10-20]

The record only holds, per upload, the time, the job id and the outcome (calibrated, or failed with the kind of
failure: calibration, input or internal), plus the HTTP status of submissions rejected before running. It is not
served over HTTP: it lives in the ``ascal-web-log`` volume of the container and is read through SSH. A local copy is
kept in ``~/.ascal-web/submissions.jsonl``.
"""
import argparse
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

LOCAL = Path.home() / ".ascal-web" / "submissions.jsonl"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", help="SSH host that runs the container (required unless --offline)")
    ap.add_argument("--since", default="", help="only events from this UTC date or time on, e.g. 2026-10-20")
    ap.add_argument("--offline", action="store_true", help="use the local copy only")
    a = ap.parse_args()
    if not a.offline and not a.host:
        ap.error("--host is required unless --offline")
    if not a.offline:
        cmd = ["ssh", a.host, "docker exec ascal-web sh -c 'cat /log/submissions.jsonl 2>/dev/null || true'"]
        text = subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=60).stdout
        LOCAL.parent.mkdir(parents=True, exist_ok=True)
        if text.strip() or not LOCAL.exists():
            LOCAL.write_text(text)
    events = [json.loads(l) for l in (LOCAL.read_text().splitlines() if LOCAL.exists() else []) if l.strip()]
    events = [e for e in events if e.get("ts", "") >= a.since]

    jobs = {}                                       # id -> [submitted time, outcome]
    rejected = []
    for e in events:
        if e["event"] == "submitted":
            jobs[e["id"]] = [e["ts"], "running"]
        elif e["event"] == "finished":
            jobs.setdefault(e["id"], [e["ts"], ""])[1] = (
                "calibrated" if e["outcome"] == "success" else f"failed ({e.get('error_kind')})")
        elif e["event"] == "rejected":
            rejected.append((e["ts"], f"rejected (HTTP {e.get('status')})"))
    rows = sorted([(t, o) for t, o in jobs.values()] + rejected)
    if not rows:
        print("No uploads recorded" + (f" since {a.since}" if a.since else "") + ".")
        return 0
    for t, o in rows:
        print(f"{t[:19].replace('T', ' ')} UTC  {o}")
    c = Counter(o.split(" (")[0] for _, o in rows)
    print(f"\n{len(rows)} uploads: " + ", ".join(f"{n} {k}" for k, n in c.most_common()) + f". Local copy: {LOCAL}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
