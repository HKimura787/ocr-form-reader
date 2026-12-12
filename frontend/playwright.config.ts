import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 75_000,
  expect: { timeout: 12_000 },
  workers: 1,
  outputDir: "../output/playwright/e2e-data",
  reporter: "list",
});
