import { defineConfig } from "@playwright/test";

// Audit specs under e2e/audit/ stay out of local `npm run test:smoke` unless explicitly named
// (such as a manual `.github/workflows/specs.yml` dispatch).
const auditNamed =
  process.argv.some((arg) => /(?:^|[\\/])audit[\\/]/.test(arg)) ||
  /(?:^|[\\/])audit[\\/]/.test(process.env.SPECS ?? "");

/** Smoke tests drive the built Electron app (`npm run test:smoke` builds it first). */
export default defineConfig({
  testDir: "e2e",
  testIgnore: auditNamed ? [] : ["audit/**"],
  timeout: 60_000,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["list"], ["./e2e/stoodStill.ts"]] : "list",
  use: { trace: "retain-on-failure" },
});
