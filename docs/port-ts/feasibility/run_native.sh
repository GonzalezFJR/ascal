#!/bin/bash
# Profile ascal (CPython) on the bench frames listed in cases.tsv, one process per frame.
# usage: ASCAL_BENCH_DIR=<dataset dir> PY=<python with ascal deps> ./run_native.sh <workers|auto> <out.jsonl>
set -u
D="${ASCAL_BENCH_DIR:?set ASCAL_BENCH_DIR to the folder that holds calibrable/}/calibrable"
PY="${PY:-python3}"
cd "$(dirname "$0")"
: > "$2"
while IFS=$'\t' read -r f lat lon elev utc expo; do
  "$PY" native_profile.py "$D/$f" "$lat" "$lon" "$elev" "$utc" "$1" "$expo" >> "$2" 2>> "$2.err"
done < cases.tsv
