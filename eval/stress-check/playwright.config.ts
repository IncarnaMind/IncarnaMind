import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

// Keep every temporary data/home folder inside the worktree's ignored eval/results/tmp folder,
// never in /tmp (stress pass rule #4226).
const tmpDir = resolve(__dirname, "..", "results", "tmp");
mkdirSync(tmpDir, { recursive: true });
process.env.TMPDIR = tmpDir;

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.stress.spec.ts",
  timeout: 300_000,
  workers: 1,
  reporter: "list",
  use: { trace: "retain-on-failure" },
});
