import { defineConfig } from "@playwright/test";

/**
 * End-to-end stress suite for Note with the User's own AI (#4226).
 * Files end in `.stress.ts` so the smoke suite (`playwright.config.ts`, `*.spec.ts`) never runs them.
 * Requires a test build (`npx electron-vite build --mode test`).
 */
export default defineConfig({
  testDir: ".",
  testMatch: /.*\.stress\.ts$/,
  timeout: 6 * 60_000,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { trace: "retain-on-failure" },
});
