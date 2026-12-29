/**
 * The earlier release, opened on a profile the newer version has brought up to date, must refuse
 * in plain words (see upgrade.yml): run in that release's checkout. This check proves the final
 * state after refusal (no user data file differs and the write-ahead file ends at 0 bytes), not
 * that nothing was written in between.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { startLifecycleCopy } from "../lifecycle";
import { CHECKED_PROFILES } from "./checkedLibrary";
import { topLevelEntries } from "./inspect";
import {
  DATABASE_FILE,
  LANGUAGES,
  PROFILES,
  type ProfileName,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
} from "./layout";
import { unknownMigrations } from "./migrationState";
import { restore } from "./restore";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");

/**
 * Every top-level file or folder under `data/` that holds the User's own content, settings or
 * stored artifacts (checked against `src/main/` and `src/core/`). Matched case-insensitively so a
 * case difference can never route user data into `runtimeChanged`.
 */
const USER_DATA_ENTRIES = new Set(
  [
    DATABASE_FILE,
    "secrets.json",
    "appearance.json",
    "background.json",
    "pickers.json",
    "conversation-files-dirs.json",
    "Notes",
    "Sources",
    "Saved text",
    "Transcripts",
    "Web pages",
    "meetings",
    "skills",
    "Canvases",
    "Cited pages",
    "Cited page slices",
    "Word imports",
    "Handed files",
    "Kept decks",
    "Documents",
    "documents",
    "converted",
    "deck-proposal-undos",
    "models",
    "runs",
    "Own AI conversations",
    "runtimes",
    "Examples",
    "示例文档",
    "Example papers",
    "示例论文",
    "Example reports",
    "示例报告",
    "Example contracts",
    "示例合同",
    "Example meeting",
    "示例会议",
  ].map((name) => name.toLowerCase()),
);

/** Whether a path under `base` is the User's own data or IncarnaMind's stored content (not logs or Chromium cache). */
function isUserDataPath(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  if (!norm.startsWith("data/")) return true;
  const top = norm.slice("data/".length).split("/")[0] ?? "";
  return USER_DATA_ENTRIES.has(top.toLowerCase());
}

async function hashes(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out.set(
      relative(folder, path).replaceAll("\\", "/"),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  return out;
}

const REFUSED = [
  ...(Object.keys(PROFILES) as ProfileName[]).map((name) => [name, LANGUAGES[name]] as const),
  ...(["en", "zh-CN"] as const).map((language) => [CHECKED_PROFILES[language], language] as const),
];

for (const [profile, language] of REFUSED) {
  test(`the earlier release refuses the data this version brought up to date, ${profile}`, async () => {
    test.setTimeout(5 * 60_000);
    const base = join(WORK, profile);
    await restore(join(SNAPSHOTS, `migrated-${profile}`), base);
    const dirs = profileDirs(WORK, profile);
    if (!existsSync(join(dirs.data, DATABASE_FILE))) {
      throw new Error(
        `Missing migrated database for ${profile}: ${join(dirs.data, DATABASE_FILE)}`,
      );
    }
    const refusal = await unknownMigrations(dirs.data);
    if (!refusal.shouldRefuse) {
      const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
        string,
        unknown
      >;
      kept[`${process.platform}:refused-${profile}`] = {
        skipped: true,
        reason: `no schema migration beyond earlier release (migrated at ${refusal.appliedMax}, earlier release knows up to ${refusal.knownMax})`,
        appliedMax: refusal.appliedMax,
        knownMax: refusal.knownMax,
      };
      await writeFile(REPORT, JSON.stringify(kept, null, 1));
      return;
    }
    const walPath = join(dirs.data, `${DATABASE_FILE}-wal`);
    const walSize = async () => (await stat(walPath).catch(() => null))?.size ?? 0;
    const topLevelDataBefore = await topLevelEntries(dirs.data);
    const before = await hashes(base);
    const walSizeBefore = await walSize();
    const shownFile = join(UPGRADE_ROOT, `refusal-${profile}.jsonl`);
    const stderrLog = join(UPGRADE_ROOT, `refusal-${profile}.stderr.log`);
    await rm(shownFile, { force: true });
    await rm(stderrLog, { force: true });
    const copy = startLifecycleCopy(
      dirs.data,
      dirs.home,
      ["-r", join(__dirname, "..", "errorBoxes.cjs")],
      {
        INCARNAMIND_TEST_ERROR_BOXES: shownFile,
        INCARNAMIND_TEST_ERROR_LANGUAGE: language,
      },
      stderrLog,
    );
    let exited: string;
    try {
      exited = await Promise.race([
        new Promise<string>((resolve) =>
          copy.once("exit", (code, signal) => resolve(`code=${code} signal=${signal}`)),
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve("timed-out"), 90_000)),
      ]);
    } finally {
      if (copy.exitCode === null && copy.signalCode === null) copy.kill("SIGKILL");
    }
    const raw = existsSync(shownFile) ? (await readFile(shownFile, "utf8")).trim() : "";
    const shown = raw
      ? (raw.split("\n").map((line) => JSON.parse(line)) as {
          title?: string;
          content?: string;
          buttons?: string[];
          ready?: boolean;
        }[])
      : [];
    // Wait briefly if SQLite is still releasing its transient -wal/-shm files as Electron exits.
    await expect
      .poll(
        () =>
          [`${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`].every(
            (file) => before.has(`data/${file}`) || !existsSync(join(dirs.data, file)),
          ),
        { timeout: 10_000, intervals: [100] },
      )
      .toBe(true)
      .catch(() => undefined);
    const topLevelDataAfter = await topLevelEntries(dirs.data);
    const after = await hashes(base);
    const walSizeAfter = await walSize();
    const walFinalStateClean =
      (walSizeBefore === 0 && walSizeAfter === 0) ||
      (walSizeAfter === walSizeBefore &&
        after.get(`data/${DATABASE_FILE}-wal`) === before.get(`data/${DATABASE_FILE}-wal`));
    const allChanged = [...new Set([...before.keys(), ...after.keys()])].filter(
      (path) => before.get(path) !== after.get(path),
    );
    const changed = allChanged.filter(isUserDataPath);
    const runtimeChanged = allChanged.filter((path) => !isUserDataPath(path));
    const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
      string,
      unknown
    >;
    kept[`${process.platform}:refused-${profile}`] = {
      proves:
        "Final state after refusal only (no user data file differs and the write-ahead file ends at 0 bytes), not that nothing was written in between.",
      exited,
      shown,
      topLevelDataBefore,
      topLevelDataAfter,
      changed,
      walSizeBefore,
      walSizeAfter,
      walFinalStateClean,
      runtimeChanged,
    };
    await writeFile(REPORT, JSON.stringify(kept, null, 1));
    expect(exited).toBe("code=0 signal=null");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown[0]?.title ?? "").toMatch(/Update IncarnaMind|更新 IncarnaMind/);
    expect(shown[0]?.content ?? "").not.toBe("");
    expect(changed).toEqual([]);
    expect(walFinalStateClean).toBe(true);
  });
}
