import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // As suítes de banco rodam só em `pnpm test:integration`.
    exclude: [...configDefaults.exclude, "test/**/*.integration.test.ts"],
    coverage: {
      // Advisory only (see CONTRIBUTING.md): report, never a threshold gate.
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportsDirectory: "./coverage",
    },
  },
});
