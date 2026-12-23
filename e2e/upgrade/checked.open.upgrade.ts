/**
 * Opens the profiles checked.seed.upgrade.ts left with this build, as a person who has pressed
 * Check for a month does after the update: what the window says of every result, before and after.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { forceQuit, launchApp, setWindowSize } from "../app";
import { installOwnAiDriverShim, writeOwnAiCheckConfig } from "../ownAiStandIn";
import { betterScanScript, CHECKED_PROFILES, truthOf } from "./checkedLibrary";
import { manifestPath, profileDirs, SNAPSHOTS, UPGRADE_ROOT, viaCore } from "./layout";
import { type Manifest, takeManifest } from "./manifest";
import { restore } from "./restore";
import { type ShownChecks, type ShownItem, seeAll, seeHome, seeItem } from "./shownChecks";

const WORK = join(UPGRADE_ROOT, "work");
const STILLS = process.env.INCARNAMIND_SCREENSHOTS;

const unread = (window: Page) =>
  viaCore(
    window,
    async (core) =>
      (await core.listDocuments())
        .filter((each) => !["ready", "failed", "no-text", "unreadable"].includes(each.status))
        .map((each) => `${each.name}: ${each.status}`),
    null,
  );

for (const language of ["en", "zh-CN"] as const) {
  const profile = CHECKED_PROFILES[language];
  test(`the morning after, ${profile}`, async () => {
    test.setTimeout(20 * 60_000);
    await restore(join(SNAPSHOTS, profile, profile), join(WORK, profile));
    const base = join(WORK, profile);
    const dirs = profileDirs(WORK, profile);
    const scenario = join(base, "scenario");
    const { shown: before } = JSON.parse(await readFile(manifestPath(profile), "utf8")) as {
      shown: ShownChecks;
      manifest: Manifest;
    };
    const claude = await installOwnAiDriverShim(join(base, "bin"));
    await writeOwnAiCheckConfig(scenario, { truth: truthOf(language) });
    await writeFile(join(base, "better.json"), JSON.stringify(betterScanScript(language)));
    const started = Date.now();
    const { app, window } = await launchApp(dirs.data, {
      home: dirs.home,
      scans: join(base, "better.json"),
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    const still = async (name: string) => {
      if (!STILLS) return;
      await mkdir(STILLS, { recursive: true });
      await window.screenshot({ path: join(STILLS, `after-${profile}-${name}.png`) });
    };
    try {
      await expect(window.getByTestId("sidebar-home")).toBeVisible();
      const usableMs = Date.now() - started;
      await setWindowSize(app, window, 1440, 900);
      const atFirst = await unread(window);
      const unsent = await window
        .locator('[data-testid="note-ask-input"]:visible')
        .allTextContents();
      await still("first");
      await expect
        .poll(() => unread(window), { timeout: 5 * 60_000, intervals: [250] })
        .toEqual([]);
      const readyMs = Date.now() - started;
      await still("read");
      const items: ShownItem[] = [];
      for (const { name, kind, id } of before.items)
        items.push(await seeItem(window, { name, kind, id }, still));
      const all = await seeAll(window);
      await still("all");
      const home = await seeHome(window);
      await still("home");
      const manifest = await takeManifest(window);
      await writeFile(
        manifestPath(`after-${profile}`),
        JSON.stringify(
          { usableMs, readyMs, atFirst, unsent, manifest, shown: { home, all, items } },
          null,
          1,
        ),
      );
      await app.close();
    } catch (error) {
      await still("failed").catch(() => undefined);
      await forceQuit(app).catch(() => undefined);
      throw error;
    }
  });
}
