import { defineConfig } from "@playwright/test";

/**
 * Stress pass Playwright config (#4226): files end in `.stress.ts` so the smoke
 * suite (`playwright.config.ts`, `*.spec.ts`) never picks them up.
 * Requires a test build (`npx electron-vite build --mode test`).
 *
 *   npm run stress:library
 *   npm run stress:note
 */
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.stress\.ts$/,
  outputDir: "../../test-results/stress-playwright-artifacts",
  timeout: 10 * 60_000,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { trace: "off", actionTimeout: 30_000 },
});
