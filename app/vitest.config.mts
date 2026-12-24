import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@shared": resolve(__dirname, "src/shared") } },
  // Git- and process-heavy tests (temp repos, the fake claude) run several times slower on CI runners than locally.
  // Locally, cap the test processes: by default Vitest starts one per CPU thread (23 on a 24-thread PC), and several
  // checks at once (commander + workers) loaded this PC's memory hard enough to expose unstable RAM. CI keeps the
  // default. Override with LOOMWORK_TEST_WORKERS (the old GREENLIGHT_TEST_WORKERS still works).
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    ...(process.env.CI ? {} : { maxWorkers: Number(process.env.LOOMWORK_TEST_WORKERS || process.env.GREENLIGHT_TEST_WORKERS) || 4 /* same rule as testWorkers() in src/shared/envNames.ts */ }),
  },
});
