import { defineConfig } from "vite";

// Relative base: the built folder works from any sub-path (and from python3 -m http.server).
export default defineConfig({
  base: "./",
  // anonymous usage record (src/usage.ts): only builds made with ASCAL_USAGE_ENDPOINT send it
  define: { __USAGE_ENDPOINT__: JSON.stringify(process.env.ASCAL_USAGE_ENDPOINT ?? "") },
  worker: { format: "es" },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  // the wasm codecs are loaded by their Emscripten glue through new URL(..., import.meta.url)
  assetsInclude: ["**/*.wasm"],
});
