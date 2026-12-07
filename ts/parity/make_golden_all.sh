#!/usr/bin/env bash
# Reference dumps for the 3 committed examples and, when ASCAL_BENCH_DIR is set, for the multi-camera test set.
#
#   ts/parity/make_golden_all.sh            # examples -> ts/parity/golden/ (committed)
#   ASCAL_BENCH_DIR=... ts/parity/make_golden_all.sh   # + test set -> ts/parity/golden-local/ (never committed)
#
# Single-threaded BLAS/OpenMP so that the reference is deterministic (PLAN.md §3).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="${PY:-$HERE/.venv/bin/python}"
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1 PYTHONWARNINGS=ignore
"$PY" "$HERE/make_golden.py" --cases "$HERE/cases/examples.json" --out "$HERE/golden" "$@"
if [[ -n "${ASCAL_BENCH_DIR:-}" ]]; then
  "$PY" "$HERE/bench_cases.py" "$ASCAL_BENCH_DIR" > "$HERE/cases/bench.local.json"
  "$PY" "$HERE/make_golden.py" --cases "$HERE/cases/bench.local.json" --images "$ASCAL_BENCH_DIR" \
      --out "$HERE/golden-local" "$@"
fi
