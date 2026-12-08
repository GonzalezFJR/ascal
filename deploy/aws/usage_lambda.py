"""Usage record of the static web app (ascal.allandestars.com): one item per finished calibration job.

Called by CloudFront (POST /api/usage, signed with origin access control) with the JSON built by
ts/web/src/usage.ts. Only the fields below are kept, after checking their type and range; anything else is
dropped, and a malformed record is ignored. Nothing about the client is stored: the request headers (IP, user
agent) are never read or logged, and the event is never printed.

Item: month (partition key, "YYYY-MM"), ts (sort key, server time + random suffix) and the fields.
This file is inlined into usage-stack.yaml by deploy.sh; keep it under 4 KB.
"""
import json
import os
import secrets
from datetime import datetime, timezone
from decimal import Decimal

import boto3

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE"])
ENUMS = {
    "mode": {"single", "joint"},
    "outcome": {"success", "error", "cancelled"},
    "error_kind": {"calibration", "input", "internal"},
    "format": {"jpeg", "png", "tiff", "fits", "fits-fz", "raw", "other", "mixed"},
    "browser": {"chrome", "firefox", "safari", "edge", "other"},
}
INTS = {"v": (1, 100), "n_frames": (1, 1000), "n_detections": (0, 10**7), "n_pairs": (0, 10**6), "cores": (1, 256)}
NUMS = {"mpx": (0, 2000), "median_px": (0, 1000), "rms_px": (0, 1000), "within_1px": (0, 1),
        "detection_s": (0, 86400), "calibration_s": (0, 86400), "total_s": (0, 86400), "wall_s": (0, 86400)}
BOOLS = {"example", "mobile"}


def clean(rec):
    out = {}
    for k, allowed in ENUMS.items():
        if rec.get(k) in allowed:
            out[k] = rec[k]
    for k, (lo, hi) in INTS.items():
        v = rec.get(k)
        if isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi:
            out[k] = v
    for k, (lo, hi) in NUMS.items():
        v = rec.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and lo <= v <= hi:
            out[k] = Decimal(str(round(float(v), 4)))
    for k in BOOLS:
        if isinstance(rec.get(k), bool):
            out[k] = rec[k]
    app = rec.get("app")
    if isinstance(app, str) and 0 < len(app) <= 16 and all(c.isalnum() or c in ".-+" for c in app):
        out["app"] = app
    return out


def handler(event, context):
    method = event.get("requestContext", {}).get("http", {}).get("method")
    body = event.get("body") or ""
    if method != "POST" or event.get("isBase64Encoded") or len(body) > 2048:
        return {"statusCode": 400}
    try:
        rec = json.loads(body)
    except ValueError:
        return {"statusCode": 400}
    if not isinstance(rec, dict):
        return {"statusCode": 400}
    item = clean(rec)
    if "outcome" not in item or "mode" not in item:
        return {"statusCode": 400}
    now = datetime.now(timezone.utc)
    item["month"] = now.strftime("%Y-%m")
    item["ts"] = now.isoformat(timespec="milliseconds") + "#" + secrets.token_hex(3)
    TABLE.put_item(Item=item)
    return {"statusCode": 204}
