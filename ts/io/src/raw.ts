/**
 * Camera raw decoding with LibRaw 0.22.1 compiled to wasm (vendor/libraw/build.sh), as ascal.detect.load_gray does
 * with rawpy: postprocess(gamma=(1, 1), no_auto_bright=True, output_bps=16, use_camera_wb=False, user_wb=[1, 1, 1, 1],
 * demosaic_algorithm=LINEAR, output_color=raw), then the green channel.
 */
import type { RawModule } from "./wasm/raw.mjs";
import createModule from "./wasm/raw.mjs";

let modulePromise: Promise<RawModule> | null = null;

function rawModule(): Promise<RawModule> {
  modulePromise ??= createModule();
  return modulePromise;
}

/** LibRaw version string of the wasm build. */
export async function librawVersion(): Promise<string> {
  const m = await rawModule();
  return m.UTF8ToString(m._ar_version());
}

/** The 16-bit linear green plane of a camera raw file. */
export async function decodeRaw(bytes: Uint8Array): Promise<{ data: Uint16Array; width: number; height: number }> {
  const m = await rawModule();
  const ptr = m._malloc(bytes.length);
  if (!ptr) throw new Error("RAW: out of memory");
  try {
    m.HEAPU8.set(bytes, ptr);
    if (m._ar_process(ptr, bytes.length) !== 0) throw new Error(`RAW: ${m.UTF8ToString(m._ar_error())}`);
    const width = m._ar_width();
    const height = m._ar_height();
    const p = m._ar_pixels() >> 1;
    const data = m.HEAPU16.slice(p, p + width * height);
    m._ar_free();
    return { data, width, height };
  } finally {
    m._free(ptr);
  }
}
