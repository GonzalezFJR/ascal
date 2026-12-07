/** Emscripten module built by ts/io/vendor/libjpeg-turbo/build.sh. */
export interface JpegModule {
  HEAPU8: Uint8Array;
  UTF8ToString(ptr: number): string;
  _malloc(n: number): number;
  _free(ptr: number): void;
  _aj_decode(ptr: number, size: number): number;
  _aj_error(): number;
  _aj_pixels(): number;
  _aj_width(): number;
  _aj_height(): number;
  _aj_channels(): number;
  _aj_free(): void;
  _aj_encode(ptr: number, width: number, height: number, channels: number, quality: number): number;
  _aj_enc_out(): number;
  _aj_enc_size(): number;
  _aj_enc_free(): void;
}
export default function createModule(moduleArg?: object): Promise<JpegModule>;
