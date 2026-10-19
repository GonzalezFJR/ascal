"""Read the submission record of the public web app (ASCAL_WEB_LOG), from your own computer.

    python deploy/submissions.py [--host minibox] [--since 2026-10-20] [--html report.html] [--raw]

The record is never served over HTTP: it lives in the ``ascal-web-log`` volume of the container and is read through
SSH (``docker exec ascal-web cat /log/submissions.jsonl``). A local copy is kept in ``~/.ascal-web/submissions.jsonl``.
Each upload gives a ``submitted`` and a ``finished`` event with the same id (merged into one row here); submissions
rejected before running (bad values, unsupported format, rate limit) give a ``rejected`` event.
"""
import argparse
import html
import json
import subprocess
import sys
from pathlib import Path

LOCAL = Path.home() / ".ascal-web" / "submissions.jsonl"


def fetch(host: str) -> str:
    cmd = ["ssh", host, "docker exec ascal-web sh -c 'cat /log/submissions.jsonl 2>/dev/null || true'"]
    return subprocess.run(cmd, check=True, capture_output=True, text=True, timeout=60).stdout


def rows(lines):
    jobs, out = {}, []
    for line in lines:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e["event"] == "rejected":
            out.append({**e, "outcome": f"rejected {e.get('status')}", "detail": e.get("reason")})
        elif e["event"] == "submitted":
            jobs[e["id"]] = {**e, "outcome": "running"}
            out.append(jobs[e["id"]])
        elif e["event"] == "finished":
            r = jobs.get(e["id"])
            if r is None:
                r = {"ts": e["ts"], "id": e["id"], "name": e.get("name")}
                out.append(r)
            r.update({k: v for k, v in e.items() if k not in ("ts", "event")})
            r["finished"] = e["ts"]
            if e["outcome"] == "success":
                r["detail"] = f"{e.get('n_pairs')} stars, median {e.get('median_px', 0):.2f} px, image {e.get('image')}"
            else:
                r["detail"] = f"{e.get('error_kind')}: {e.get('error')}"
    return out


def fmt(v, nd=4):
    return "" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def table(rs):
    head = ["time (UTC)", "outcome", "file", "lat", "lon", "elev", "utc entered", "exp", "ip", "detail"]
    body = [[r.get("ts", "")[:19].replace("T", " "), r.get("outcome", ""), r.get("name") or "", fmt(r.get("lat")),
             fmt(r.get("lon")), fmt(r.get("elev"), 0), r.get("utc", ""), fmt(r.get("exposure"), 1), r.get("ip", ""),
             (r.get("detail") or "")[:90]] for r in rs]
    return head, body


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="minibox", help="SSH host that runs the container (default: minibox)")
    ap.add_argument("--since", default="", help="only events from this UTC date or time on, e.g. 2026-10-20")
    ap.add_argument("--html", help="also write an HTML report to this file")
    ap.add_argument("--raw", action="store_true", help="print the raw JSON lines")
    ap.add_argument("--offline", action="store_true", help="use the local copy only")
    a = ap.parse_args()
    if not a.offline:
        text = fetch(a.host)
        LOCAL.parent.mkdir(parents=True, exist_ok=True)
        if text.strip() or not LOCAL.exists():
            LOCAL.write_text(text)
    lines = [l for l in (LOCAL.read_text().splitlines() if LOCAL.exists() else []) if l.strip()]
    lines = [l for l in lines if json.loads(l).get("ts", "") >= a.since]
    if a.raw:
        print("\n".join(lines))
        return 0
    rs = rows(lines)
    head, body = table(rs)
    if not body:
        print("No submissions recorded" + (f" since {a.since}" if a.since else "") + ".")
    else:
        w = [max(len(str(x)) for x in col) for col in zip(head, *body)]
        print("  ".join(h.ljust(n) for h, n in zip(head, w)))
        for b in body:
            print("  ".join(str(x).ljust(n) for x, n in zip(b, w)))
        n_ok = sum(r.get("outcome") == "success" for r in rs)
        n_err = sum(r.get("outcome") == "error" for r in rs)
        n_rej = sum(str(r.get("outcome", "")).startswith("rejected") for r in rs)
        print(f"\n{len(rs)} submissions: {n_ok} calibrated, {n_err} failed, {n_rej} rejected, "
              f"{len(rs) - n_ok - n_err - n_rej} running. Local copy: {LOCAL}")
    if a.html:
        cells = lambda xs, t: "".join(f"<{t}>{html.escape(str(x))}</{t}>" for x in xs)
        cls = lambda r: {"success": "ok", "error": "err"}.get(r.get("outcome"), "rej")
        trs = "".join(f'<tr class="{cls(r)}">{cells(b, "td")}</tr>' for r, b in zip(rs, body))
        Path(a.html).write_text(
            "<!doctype html><meta charset=utf-8><title>ascal web submissions</title><style>"
            "body{font:13px system-ui;margin:16px;background:#fff;color:#111}table{border-collapse:collapse}"
            "td,th{border:1px solid #ccc;padding:3px 6px;text-align:left}.ok td:nth-child(2){color:#167a2e}"
            ".err td:nth-child(2){color:#b3261e}.rej td:nth-child(2){color:#8a6d00}</style>"
            f"<h1>ascal web submissions</h1><table><tr>{cells(head, 'th')}</tr>{trs}</table>")
        print(f"HTML report: {a.html}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
