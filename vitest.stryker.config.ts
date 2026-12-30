import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    exclude: [
      "tests/architecture/**",
      "tests/adversarial/perf-65p-167floats-gate.test.ts",
      "e2e/**",
      "node_modules/**",
      "dist/**",
      "test-results/**",
    ],
  },
});
