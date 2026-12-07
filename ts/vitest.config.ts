import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["core/test/**/*.test.ts", "io/test/**/*.test.ts", "parity/test/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
