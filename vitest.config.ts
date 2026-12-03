import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/unit/**/*.test.ts", "test/contract/**/*.test.ts"],
    env: { CACHE_DRIVER: "memory", RATE_LIMIT_PER_MIN: "100000", NODE_NO_WARNINGS: "1" },
    setupFiles: ["test/setup.ts"],
    testTimeout: 15000,
  },
});
