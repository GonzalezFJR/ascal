"""Cases JSON for make_golden.py from the multi-camera test set (``$ASCAL_BENCH_DIR/manifest.csv``).

    python ts/parity/bench_cases.py "$ASCAL_BENCH_DIR" > ts/parity/cases/bench.local.json

The manifest was not available when this script was written (it lives on Xuan's laptop), so the column names are
matched loosely: id/name/system, file/path/image, lat/latitude, lon/longitude, elev/elevation/alt_m, utc/time_utc/
datetime_utc (start of exposure, UTC), exposure/exposure_s/exptime, tz (optional). Files are looked up as given, then
in calibrable/ and unsuitable/ (also with ':' replaced by '_', as FAT copies write them). Unknown layouts fail loudly: adapt ALIASES instead of guessing.
"""
import csv
import json
import sys
from pathlib import Path

ALIASES = {
    "id": ("id", "name", "system", "camera"),
    "file": ("file", "path", "image", "filename"),
    "lat": ("lat", "latitude", "lat_deg"),
    "lon": ("lon", "longitude", "lon_deg"),
    "elev": ("elev", "elevation", "elev_m", "alt_m", "height_m"),
    "utc": ("utc", "time_utc", "datetime_utc", "utc_start", "date_obs"),
    "exposure": ("exposure", "exposure_s", "exptime", "exp_s"),
    "tz": ("tz", "timezone"),
}
REQUIRED = ("id", "file", "lat", "lon")


def main(root: str) -> int:
    base = Path(root)
    rows = list(csv.DictReader(open(base / "manifest.csv", newline="")))
    cols = {c.strip().lower(): c for c in rows[0]} if rows else {}
    pick = {k: next((cols[a] for a in al if a in cols), None) for k, al in ALIASES.items()}
    missing = [k for k in REQUIRED if pick[k] is None]
    if missing:
        sys.exit(f"manifest.csv: no column for {missing}; columns are {list(cols.values())}. Edit ALIASES.")
    cases = []
    for r in rows:
        f = r[pick["file"]].strip()
        # FAT/exFAT copies replace ':' (not allowed in file names) with '_'
        names = (f, f.replace(":", "_"))
        p = next((q for n in names for q in (base / n, base / "calibrable" / n, base / "unsuitable" / n) if q.exists()),
                 None)
        if p is None:
            sys.exit(f"manifest.csv: file not found: {f}")
        c = {"id": r[pick["id"]].strip().replace(" ", "_"), "file": str(p.relative_to(base)),
             "lat": float(r[pick["lat"]]), "lon": float(r[pick["lon"]])}
        for k in ("elev", "exposure"):
            if pick[k] and r[pick[k]].strip():
                c[k] = float(r[pick[k]])
        for k in ("utc", "tz"):
            if pick[k] and r[pick[k]].strip():
                c[k] = r[pick[k]].strip().replace("Z", "")
        c["suitable"] = "unsuitable" not in str(p.relative_to(base))
        cases.append(c)
    json.dump(cases, sys.stdout, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
