/**
 * Opens copies of the profiles left by `walk.seed.upgrade.ts` with this build, compares every
 * item against the pre-upgrade Manifest (allowing only the named exceptions in `compare.ts`),
 * verifies every Citation, and continues the random walk for 50 steps on the new version with
 * all of the walk's own checks.
 */

import { mkdirSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Document } from "../../src/core/api";
import { createFakeCalendars } from "../../tests/helpers/fakeCalendars";
import { forceQuit } from "../app";
import {
  calendarsOf,
  type Language,
  languageOf,
  launch,
  type Places,
  Walk,
} from "../stress/walkEngine";
import {
  citationsMissing,
  compareUpgradeManifests,
  redrawnManifest,
  UPGRADE_EXCEPTIONS,
} from "./compare";
import { viaCore } from "./layout";
import { attachCheckpoints, countsOf, type Manifest } from "./manifest";
import { restore } from "./restore";
import {
  parseWalkSeeds,
  type WalkSeedRecord,
  walkReportPath,
  walkSeedDirs,
  walkSeedRecordPath,
  walkSnapshotDir,
} from "./walkLayout";

const SEEDS = parseWalkSeeds(process.env.UPGRADE_WALK_SEEDS, "1");
const AFTER_STEPS = Number(process.env.UPGRADE_WALK_AFTER_STEPS || 50);
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

async function waitUpgradeSettled(window: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const folders = await viaCore(window, (core) => core.listLinkedFolders(), null);
        const documents: Document[] = await viaCore(window, (core) => core.listDocuments(), null);
        return (
          documents.filter((document) => !SETTLED.includes(document.status)).length +
          folders.filter((folder) => folder.status === "scanning").length
        );
      },
      { timeout: 15 * 60_000, intervals: [500] },
    )
    .toBe(0);
}

for (const seed of SEEDS) {
  test(`upgrade walk open seed ${seed} (+${AFTER_STEPS} steps on new)`, async () => {
    test.setTimeout(25 * 60_000 + AFTER_STEPS * 5_000);
    const seedRecord = JSON.parse(
      await readFile(walkSeedRecordPath(seed), "utf8"),
    ) as WalkSeedRecord;
    const dirs = walkSeedDirs(seed);
    await restore(walkSnapshotDir(seed), dirs.base);

    const binNow = join(dirs.base, "bin-now");
    const scriptNow = join(dirs.base, "script-now");
    await rm(binNow, { recursive: true, force: true });
    await rm(scriptNow, { recursive: true, force: true });
    await mkdir(binNow, { recursive: true });
    await mkdir(scriptNow, { recursive: true });

    const resultsDir = join(__dirname, "../../test-results/upgrade-walk");
    mkdirSync(resultsDir, { recursive: true });

    const fake = await createFakeCalendars(calendarsOf());
    const places: Places = {
      data: dirs.data,
      sources: dirs.sources,
      home: dirs.home,
      bin: binNow,
      script: scriptNow,
      out: dirs.out,
      calendars: fake.origin,
    };

    try {
      const startupErrors: string[] = [];
      let afterManifest: Manifest;
      let missingCitations: string[];

      const { app, window } = await launch(places);
      window.on("pageerror", (error) =>
        startupErrors.push(`pageerror: ${error.stack ?? error.message}`),
      );
      window.on("crash", () => startupErrors.push("window crashed during upgrade open"));
      try {
        await waitUpgradeSettled(window);
        afterManifest = await redrawnManifest(window);
        missingCitations = await citationsMissing(window, afterManifest);
        await app.close();
      } catch (error) {
        await forceQuit(app).catch(() => undefined);
        throw error;
      }

      await attachCheckpoints(afterManifest, dirs.data);

      const comparison = compareUpgradeManifests(seedRecord.manifest, afterManifest, {
        killed: seedRecord.ending === "kill",
        readingDocumentIds: new Set(seedRecord.readingDocumentIds),
        workingConversationIds: new Set(seedRecord.workingConversationIds),
        recordingMeetingIds: new Set(seedRecord.recordingMeetingIds),
      });

      const activeLang: Language =
        afterManifest.settings.language === "zh-CN"
          ? "zh-CN"
          : afterManifest.settings.language === "en"
            ? "en"
            : languageOf(seed);

      const walk = new Walk(places, activeLang, `upgrade-after-seed-${seed}`, resultsDir, {
        languageSwitchedBefore: seedRecord.language !== activeLang,
      });
      await walk.random(seed * 1_009 + 7, AFTER_STEPS);
      const walkFaults = [...walk.faults].map(([key, fault]) => ({ key, ...fault }));

      const report = {
        seed,
        platform: process.platform,
        from: seedRecord.from,
        language: seedRecord.language,
        activeLanguageAfterUpgrade: activeLang,
        ending: seedRecord.ending,
        beforeSteps: seedRecord.steps,
        afterSteps: AFTER_STEPS,
        replayCommand: `npm run upgrade:walk -- --seed ${seed} --from ${seedRecord.from} --steps ${seedRecord.steps} --after-steps ${AFTER_STEPS}`,
        knownExceptions: UPGRADE_EXCEPTIONS,
        skippedOnOld: seedRecord.skippedOnOld,
        appliedExceptions: comparison.appliedExceptions,
        countsBefore: seedRecord.counts,
        countsAfter: countsOf(afterManifest),
        upgradeDifferences: comparison.differences,
        citationsMissing: missingCitations,
        startupErrors,
        walkFaults,
        beforeFaultCount: seedRecord.beforeFaults.length,
        walkedAfter: walk.said,
      };
      const payload = JSON.stringify(report, null, 1);
      await writeFile(walkReportPath(seed), payload);
      await writeFile(join(resultsDir, `seed-${seed}.json`), payload);

      const problems: string[] = [];
      for (const diff of comparison.differences) problems.push(`[upgrade diff] ${diff}`);
      for (const miss of missingCitations) problems.push(`[citation missing] ${miss}`);
      for (const err of startupErrors) problems.push(`[startup error] ${err}`);
      for (const fault of walkFaults) {
        problems.push(
          [
            `[post-upgrade walk step ${fault.step}] ${fault.key}`,
            `  ${fault.text}`,
            fault.picture ? `  Picture: ${basename(fault.picture)}` : "",
            `  Last steps:\n    ${fault.said.join("\n    ")}`,
          ]
            .filter(Boolean)
            .join("\n"),
        );
      }

      expect(
        problems,
        `Seed ${seed} (${seedRecord.language}, ${seedRecord.ending}) failed.\nReplay: ${report.replayCommand}\n\n${problems.join("\n\n")}\n`,
      ).toEqual([]);
    } finally {
      await fake.close();
    }
  });
}
