#!/usr/bin/env bash
# Builds ts/io/src/wasm/raw.{mjs,wasm} from LibRaw 0.22.1, the version bundled in rawpy 0.27.1 (its
# external/LibRaw is byte-identical to the release tarball), with ascal_raw.cpp on top.
#
# Build options follow rawpy's Linux wheel (LibRaw-cmake): every src/*.cpp except the *_ph.cpp stubs, zlib (deflate
# DNG), libjpeg (lossy DNG and Kodak JPEG raws; libjpeg-turbo 3.1.3 with the jpeg8 API, the library rawpy 0.27.1
# bundles, built without SIMD: same output), X3F tools and Raspberry Pi support. Not included: OpenMP (no effect on
# the output), LCMS (not used with output_color=raw) and JasPer (RED cine files fail with an error).
#
#   ts/io/vendor/libraw/build.sh            # with Docker (emscripten/emsdk image)
#   EMSDK=~/emsdk ts/io/vendor/libraw/build.sh   # with a local emsdk
set -euo pipefail
VERSION=0.22.1
SHA256=a789dc4e2409e2901d93793a4e0b80c7b49d0d97cf6ad71c850eb7616acfd786
LJT_VERSION=3.1.3
LJT_SHA256=075920b826834ac4ddf97661cc73491047855859affd671d52079c6867c1c6c0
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
curl -sL "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/$LJT_VERSION/libjpeg-turbo-$LJT_VERSION.tar.gz" \
  -o ljt.tar.gz
echo "$LJT_SHA256  ljt.tar.gz" | sha256sum -c -
tar xzf ljt.tar.gz
emcmake cmake -S "libjpeg-turbo-$LJT_VERSION" -B ljt -DCMAKE_BUILD_TYPE=Release -DENABLE_SHARED=OFF -DENABLE_STATIC=ON \
  -DWITH_JPEG8=ON -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF > ljt-cmake.log
cmake --build ljt --target jpeg-static -j 4 > ljt-build.log
FLAGS=(-O3 -DNDEBUG -DLIBRAW_NOTHREADS -DLIBRAW_NODLL -DUSE_ZLIB -DUSE_JPEG -DUSE_X3FTOOLS -DUSE_6BY9RPI
  -sUSE_ZLIB=1 -I"$SRC" -Iljt -I"libjpeg-turbo-$LJT_VERSION/src" -w)
mkdir -p obj
find "$SRC/src" -name '*.cpp' ! -name '*_ph.cpp' | sort > sources.txt
while read -r f; do
  echo "em++ ${FLAGS[*]} -c $f -o obj/$(echo "${f#"$SRC"/src/}" | tr / _).o"
done < sources.txt > compile.sh
xargs -P "$(nproc)" -I{} sh -c '{}' < compile.sh
em++ "${FLAGS[@]}" -c "$HERE/ascal_raw.cpp" -o ascal_raw.o
mkdir -p "$OUT"
em++ -O3 ascal_raw.o obj/*.o ljt/libjpeg.a -o "$OUT/raw.mjs" -sUSE_ZLIB=1 \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB \
  -sFILESYSTEM=0 -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU16,UTF8ToString \
  -sEXPORTED_FUNCTIONS=_ar_process,_ar_error,_ar_pixels,_ar_width,_ar_height,_ar_free,_ar_version,_malloc,_free
cp "$SRC/LICENSE.LGPL" "$OUT/raw.LICENSE.LGPL"
cp "$SRC/LICENSE.CDDL" "$OUT/raw.LICENSE.CDDL"
cp "$SRC/COPYRIGHT" "$OUT/raw.COPYRIGHT"
cp "libjpeg-turbo-$LJT_VERSION/LICENSE.md" "$OUT/raw.libjpeg-turbo.LICENSE.md"
echo "built $OUT/raw.mjs and raw.wasm (LibRaw $VERSION, libjpeg-turbo $LJT_VERSION)"
