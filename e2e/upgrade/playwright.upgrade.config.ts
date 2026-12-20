import { defineConfig } from "@playwright/test";

/**
 * The upgrade pass (upgrade.yml): files end in `.upgrade.ts`, so the smoke suite never picks them
 * up. seed and refuse run in the earlier release's checkout, open in this one; each needs its
 * checkout's test build (`npx electron-vite build --mode test`).
 */
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.upgrade\.ts$/,
  outputDir: "../../test-results/upgrade",
  timeout: 90 * 60_000,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "../../test-results/upgrade-report.json" }]],
  use: { trace: "off", actionTimeout: 60_000 },
});
