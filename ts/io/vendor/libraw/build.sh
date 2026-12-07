#!/usr/bin/env bash
# Builds ts/io/src/wasm/raw.{mjs,wasm} from LibRaw 0.22.1, the version bundled in rawpy 0.27.1 (its
# external/LibRaw is byte-identical to the release tarball), with ascal_raw.cpp on top.
#
# Build options follow rawpy's Linux wheel (LibRaw-cmake): every src/*.cpp except the *_ph.cpp stubs, zlib (deflate
# DNG), X3F tools and Raspberry Pi support. Not included: OpenMP (no effect on the output), LCMS (not used with
# output_color=raw), JasPer (RED cine) and libjpeg (lossy DNG and old Kodak JPEG raws: these fail with an error).
#
#   ts/io/vendor/libraw/build.sh            # with Docker (emscripten/emsdk image)
#   EMSDK=~/emsdk ts/io/vendor/libraw/build.sh   # with a local emsdk
set -euo pipefail
VERSION=0.22.1
SHA256=a789dc4e2409e2901d93793a4e0b80c7b49d0d97cf6ad71c850eb7616acfd786
EMSCRIPTEN_VERSION=7.0.3
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../src/wasm"
WORK="${WORK:-$(mktemp -d)}"

if [ -z "${EMSDK:-}" ] && [ -z "${INSIDE_DOCKER:-}" ]; then
  exec docker run --rm -u "$(id -u):$(id -g)" -e INSIDE_DOCKER=1 -v "$HERE/../..:/io" -w /io \
    "emscripten/emsdk:$EMSCRIPTEN_VERSION" bash vendor/libraw/build.sh
fi
if [ -n "${EMSDK:-}" ]; then export PATH="$EMSDK/upstream/emscripten:$PATH"; fi

cd "$WORK"
curl -sL "https://www.libraw.org/data/LibRaw-$VERSION.tar.gz" -o libraw.tar.gz
echo "$SHA256  libraw.tar.gz" | sha256sum -c -
tar xzf libraw.tar.gz
SRC="LibRaw-$VERSION"
FLAGS=(-O3 -DNDEBUG -DLIBRAW_NOTHREADS -DLIBRAW_NODLL -DUSE_ZLIB -DUSE_X3FTOOLS -DUSE_6BY9RPI -sUSE_ZLIB=1
  -I"$SRC" -w)
mkdir -p obj
find "$SRC/src" -name '*.cpp' ! -name '*_ph.cpp' | sort > sources.txt
while read -r f; do
  echo "em++ ${FLAGS[*]} -c $f -o obj/$(echo "${f#"$SRC"/src/}" | tr / _).o"
done < sources.txt > compile.sh
xargs -P "$(nproc)" -I{} sh -c '{}' < compile.sh
em++ "${FLAGS[@]}" -c "$HERE/ascal_raw.cpp" -o ascal_raw.o
mkdir -p "$OUT"
em++ -O3 ascal_raw.o obj/*.o -o "$OUT/raw.mjs" -sUSE_ZLIB=1 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB \
  -sFILESYSTEM=0 -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU16,UTF8ToString \
  -sEXPORTED_FUNCTIONS=_ar_process,_ar_error,_ar_pixels,_ar_width,_ar_height,_ar_free,_ar_version,_malloc,_free
cp "$SRC/LICENSE.LGPL" "$OUT/raw.LICENSE.LGPL"
cp "$SRC/LICENSE.CDDL" "$OUT/raw.LICENSE.CDDL"
cp "$SRC/COPYRIGHT" "$OUT/raw.COPYRIGHT"
echo "built $OUT/raw.mjs and raw.wasm (LibRaw $VERSION)"
