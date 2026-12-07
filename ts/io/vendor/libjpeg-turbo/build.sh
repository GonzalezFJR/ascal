#!/usr/bin/env bash
# Builds ts/io/src/wasm/jpeg.{mjs,wasm} from libjpeg-turbo (the version bundled in opencv-python-headless 5.0.0.93,
# see `cv2.getBuildInformation()`), without SIMD (the C and SIMD paths of libjpeg-turbo give identical output for
# ISLOW and fancy upsampling).
#
#   ts/io/vendor/libjpeg-turbo/build.sh            # with Docker (emscripten/emsdk image)
#   EMSDK=~/emsdk ts/io/vendor/libjpeg-turbo/build.sh   # with a local emsdk (needs cmake on PATH)
set -euo pipefail
VERSION=3.1.2
SHA256=8f0012234b464ce50890c490f18194f913a7b1f4e6a03d6644179fa0f867d0cf
EMSCRIPTEN_VERSION=7.0.3
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/../../src/wasm"
WORK="${WORK:-$(mktemp -d)}"

if [ -z "${EMSDK:-}" ] && [ -z "${INSIDE_DOCKER:-}" ]; then
  exec docker run --rm -u "$(id -u):$(id -g)" -e INSIDE_DOCKER=1 -v "$HERE/../..:/io" -w /io \
    "emscripten/emsdk:$EMSCRIPTEN_VERSION" bash vendor/libjpeg-turbo/build.sh
fi
if [ -n "${EMSDK:-}" ]; then export PATH="$EMSDK/upstream/emscripten:$PATH"; fi

cd "$WORK"
curl -sL "https://github.com/libjpeg-turbo/libjpeg-turbo/releases/download/$VERSION/libjpeg-turbo-$VERSION.tar.gz" -o ljt.tar.gz
echo "$SHA256  ljt.tar.gz" | sha256sum -c -
tar xzf ljt.tar.gz
emcmake cmake -S "libjpeg-turbo-$VERSION" -B build -DCMAKE_BUILD_TYPE=Release -DENABLE_SHARED=OFF -DENABLE_STATIC=ON \
  -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF -DWITH_TESTS=OFF > cmake.log
cmake --build build --target jpeg-static -j 4 > build.log
mkdir -p "$OUT"
emcc -O3 "$HERE/ascal_jpeg.c" -Ibuild -I"libjpeg-turbo-$VERSION/src" build/libjpeg.a -o "$OUT/jpeg.mjs" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=4GB \
  -sFILESYSTEM=0 -sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString \
  -sEXPORTED_FUNCTIONS=_aj_decode,_aj_error,_aj_pixels,_aj_width,_aj_height,_aj_channels,_aj_free,_aj_encode,_aj_enc_out,_aj_enc_size,_aj_enc_free,_malloc,_free
cp "libjpeg-turbo-$VERSION/LICENSE.md" "$OUT/jpeg.LICENSE.md"
cp "libjpeg-turbo-$VERSION/README.ijg" "$OUT/jpeg.README.ijg"
echo "built $OUT/jpeg.mjs and jpeg.wasm (libjpeg-turbo $VERSION)"
