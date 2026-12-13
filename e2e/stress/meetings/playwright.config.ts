import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const repoRoot = resolve(__dirname, "../../..");
const stressTmp = resolve(repoRoot, "eval/results/stress-meetings-tmp");
mkdirSync(stressTmp, { recursive: true });
process.env.TMPDIR = stressTmp;
process.env.TMP = stressTmp;
process.env.TEMP = stressTmp;
process.env.INCARNAMIND_TEST_NO_FOCUS = "1";

export default defineConfig({
  testDir: __dirname,
  testMatch: "**/*.stress.ts",
  timeout: 20 * 60_000,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { trace: "off" },
});
