"""Reference planes of camera raw samples (any LibRaw format) for ts/parity/src/raw_samples.ts.

    ts/parity/.venv/bin/python ts/parity/raw_samples.py DIR [OUT.json]

For every file in DIR: the float32 plane ascal.detect.read_image returns (rawpy postprocess, green channel) with the
file's extension added to RAW_EXT (monkeypatched here; Python only accepts .nef .cr2 .cr3 .arw .dng .raf .orf .rw2
.pef .srw), as shape and sha256, or the exception rawpy raises. The samples are not committed (raw.pixls.us files are
CC0, but large).
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

import ascal.detect as det


def main():
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else src / "expected.json"
    res = {}
    for p in sorted(src.iterdir()):
        if p.suffix.lower() in (".json", ".html", ".txt", ".png") or not p.is_file():
            continue
        saved = det.RAW_EXT
        det.RAW_EXT = saved + (p.suffix.lower(),)
        try:
            g = det.read_image(p)
            res[p.name] = {"shape": list(g.shape),
                           "sha256": hashlib.sha256(np.ascontiguousarray(g, np.float32).tobytes()).hexdigest(),
                           "mean": float(g.mean())}
        except Exception as e:  # noqa: BLE001 - the error is the expected outcome
            res[p.name] = {"error": f"{type(e).__name__}: {e}"}
        finally:
            det.RAW_EXT = saved
        print(p.name, res[p.name], flush=True)
    out.write_text(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
