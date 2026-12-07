import { defineConfig } from "vite";

// Relative base: the built folder works from any sub-path (and from python3 -m http.server).
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // the wasm codecs are loaded by their Emscripten glue through new URL(..., import.meta.url)
  assetsInclude: ["**/*.wasm"],
});
