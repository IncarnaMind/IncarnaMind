import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const tmpRoot = resolve(__dirname, "../../test-results/stress-window/tmp");
mkdirSync(tmpRoot, { recursive: true });
process.env.TMPDIR = tmpRoot;

export default defineConfig({
  testDir: ".",
  testMatch: "window.stress.ts",
  timeout: 300_000,
  expect: { timeout: process.env.CI === "true" ? 15_000 : 5_000 },
  workers: 1,
  outputDir: "../../test-results/stress-window/artifacts",
  reporter: "list",
  use: { trace: "retain-on-failure" },
});
