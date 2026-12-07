/** Emscripten module built by ts/io/vendor/libraw/build.sh. */
export interface RawModule {
  HEAPU8: Uint8Array;
  HEAPU16: Uint16Array;
  UTF8ToString(ptr: number): string;
  _malloc(n: number): number;
  _free(ptr: number): void;
  _ar_process(ptr: number, size: number): number;
  _ar_error(): number;
  _ar_pixels(): number;
  _ar_width(): number;
  _ar_height(): number;
  _ar_free(): void;
  _ar_version(): number;
}
export default function createModule(moduleArg?: object): Promise<RawModule>;
