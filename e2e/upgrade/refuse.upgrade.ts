/**
 * The earlier release, opened on a profile the newer version has brought up to date, must refuse
 * in plain words and change nothing (see upgrade.yml): run in that release's checkout.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { launchApp } from "../app";
import { PROFILES, type ProfileName, profileDirs, SNAPSHOTS, UPGRADE_ROOT } from "./layout";
import { restore } from "./restore";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");

async function hashes(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out.set(
      relative(folder, path),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  return out;
}

for (const profile of Object.keys(PROFILES) as ProfileName[]) {
  test(`the earlier release refuses the data this version brought up to date, ${profile}`, async () => {
    test.setTimeout(10 * 60_000);
    const base = join(WORK, profile);
    await restore(join(SNAPSHOTS, `migrated-${profile}`), base);
    const dirs = profileDirs(WORK, profile);
    const before = await hashes(base);
    const shownFile = join(UPGRADE_ROOT, `refusal-${profile}.json`);
    const launched = await Promise.race([
      launchApp(dirs.data, {
        home: dirs.home,
        extraEnv: {
          NODE_OPTIONS: `--require ${JSON.stringify(join(__dirname, "dialogStandIn.cjs"))}`,
          INCARNAMIND_UPGRADE_DIALOG_FILE: shownFile,
        },
      }).then(
        async ({ app }) => {
          await app.close();
          return "opened";
        },
        (error: unknown) => `did not open: ${String(error).split("\n")[0]}`,
      ),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("still running after 2 minutes"), 120_000),
      ),
    ]);
    await expect.poll(() => existsSync(shownFile), { timeout: 60_000 }).toBe(true);
    const shown = JSON.parse(await readFile(shownFile, "utf8")) as {
      message?: string;
      detail?: string;
      buttons?: string[];
    }[];
    const after = await hashes(base);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (path) => before.get(path) !== after.get(path),
    );
    const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
      string,
      unknown
    >;
    kept[`${process.platform}:refused-${profile}`] = { launched, shown, changed };
    await writeFile(REPORT, JSON.stringify(kept, null, 1));
    expect(launched).not.toBe("opened");
    expect(shown[0]?.message ?? "").not.toBe("");
    expect(changed).toEqual([]);
  });
}
