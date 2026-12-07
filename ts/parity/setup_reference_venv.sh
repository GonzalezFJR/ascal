#!/usr/bin/env bash
# Create the pinned reference environment of the port (PLAN.md §3) in ts/parity/.venv.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PYTHON="${PYTHON:-python3}"
"$PYTHON" -m venv "$HERE/.venv"
"$HERE/.venv/bin/pip" install -q --upgrade pip
"$HERE/.venv/bin/pip" install -q -r "$HERE/requirements-reference.txt"
"$HERE/.venv/bin/pip" install -q --no-deps -e "$HERE/../.."
"$HERE/.venv/bin/pip" freeze
