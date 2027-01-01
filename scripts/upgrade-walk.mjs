#!/usr/bin/env node
/**
 * One-command replay of a seeded random walk across an upgrade from an earlier release tag
 * (`--from v0.1.0-alpha.14`) to the current checkout.
 *
 * Usage:
 *   npm run upgrade:walk -- --seed 1 [--from v0.1.0-alpha.14] [--steps 200] [--after-steps 50]
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const readArg = (name, fallback) => {
  const idx = args.indexOf(name);
  if (idx === -1) return fallback;
  const value = args[idx + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${name}`);
  }
  return value;
};

const seed = readArg("--seed", args.find((a) => !a.startsWith("--")) ?? "1");
const from = readArg("--from", "v0.1.0-alpha.14");
const steps = readArg("--steps", "200");
const afterSteps = readArg("--after-steps", "50");
const beforeDirArg = readArg("--before", "");
const keepWorktree = args.includes("--keep-before");

if (!/^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/.test(from)) {
  throw new Error(`Invalid release tag: ${from}`);
}

const nowDir = resolve(process.cwd());
const upgradeRoot =
  process.env.INCARNAMIND_UPGRADE_ROOT ||
  join(tmpdir(), `incarnamind-upgrade-walk-${seed}-${Date.now()}`);
const config = "e2e/upgrade/playwright.upgrade.config.ts";
const sharedEnv = {
  ...process.env,
  FROM: from,
  INCARNAMIND_UPGRADE_ROOT: upgradeRoot,
  UPGRADE_WALK_SEEDS: String(seed),
  UPGRADE_WALK_STEPS: String(steps),
  UPGRADE_WALK_AFTER_STEPS: String(afterSteps),
};

const run = (command, commandArgs, cwd, env = sharedEnv) => {
  const result = spawnSync(command, commandArgs, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${commandArgs.join(" ")} failed in ${cwd} (${result.status})`);
  }
};

let tempRoot = "";
let beforeDir = beforeDirArg ? resolve(beforeDirArg) : "";

try {
  if (!beforeDir) {
    tempRoot = mkdtempSync(join(tmpdir(), "incarnamind-upgrade-before-"));
    beforeDir = join(tempRoot, "before");
    run("git", ["worktree", "add", "--detach", beforeDir, from], nowDir);
    run("npm", ["ci"], beforeDir);
  }

  rmSync(join(beforeDir, "e2e", "upgrade"), { recursive: true, force: true });
  cpSync(join(nowDir, "e2e", "upgrade"), join(beforeDir, "e2e", "upgrade"), { recursive: true });
  for (const file of [
    "walkEngine.ts",
    "noteOwnAiDriver.mjs",
    "checkDriverHelper.mjs",
    "meetingDriverHelpers.mjs",
  ]) {
    cpSync(join(nowDir, "e2e", "stress", file), join(beforeDir, "e2e", "stress", file));
  }
  for (const file of ["a11yAudit.ts", "interfaceLanguageDetector.ts"]) {
    cpSync(join(nowDir, "e2e", file), join(beforeDir, "e2e", file));
  }
  cpSync(
    join(nowDir, "tests", "helpers", "fakeCalendars.ts"),
    join(beforeDir, "tests", "helpers", "fakeCalendars.ts"),
  );

  run("npx", ["--no-install", "electron-vite", "build", "--mode", "test"], beforeDir);
  run("npx", ["--no-install", "electron-vite", "build", "--mode", "test"], nowDir);
  run(
    "npx",
    ["--no-install", "playwright", "test", "-c", config, "randomWalk.before.upgrade.ts"],
    beforeDir,
  );
  run(
    "npx",
    ["--no-install", "playwright", "test", "-c", config, "randomWalk.after.upgrade.ts"],
    nowDir,
  );

  const reportFile = join(upgradeRoot, "walk", `report-seed-${seed}.json`);
  if (existsSync(reportFile)) {
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    console.log(
      `\nUpgrade walk seed ${seed} (${report.language}, ${report.ending}) passed. Report: ${reportFile}`,
    );
  }
} finally {
  if (tempRoot && !keepWorktree) {
    spawnSync("git", ["worktree", "remove", "--force", beforeDir], {
      cwd: nowDir,
      stdio: "ignore",
    });
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
