/**
 * Opens the roundtrip data folder BACK in the earlier release (`before/`, e.g. v0.1.0-alpha.14)
 * AFTER `main` has written to it:
 * - If `main` introduced a newer storage migration, alpha.14 must refuse in plain words and leave
 *   user data files unchanged.
 * - If `main` shares the same storage migration (218 == 218), alpha.14 must either refuse in plain
 *   words without changing user data, OR open cleanly without errors, preserving all Notes,
 *   waiting changes, comments, check marks, edited Word file, Linked folder, meeting transcript,
 *   conversations, and switched-off program.
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { forceQuit, launchApp, setLanguage, setWindowSize } from "../app";
import { startLifecycleCopy } from "../lifecycle";
import { openNote, standIns } from "./agents";
import {
  DATABASE_FILE,
  manifestPath,
  profileDirs,
  SNAPSHOTS,
  UPGRADE_ROOT,
  viaCore,
} from "./layout";
import { unknownMigrations } from "./migrationState";
import { readNote } from "./notes";
import { restore } from "./restore";
import { ROUNDTRIP_PROFILE, type RoundtripAfterMainRecord } from "./roundtripHelpers";

const WORK = join(UPGRADE_ROOT, "work");
const REPORT = join(UPGRADE_ROOT, "upgrade-report.json");

async function dataHashes(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const rel = relative(folder, path).replaceAll("\\", "/");
    if (rel.startsWith("logs/") || rel.startsWith("Cache") || rel.startsWith("GPUCache")) continue;
    out.set(
      rel,
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  return out;
}

test("earlier release reopens the roundtrip folder after main wrote to it (works cleanly or refuses without changing data)", async () => {
  test.setTimeout(10 * 60_000);
  const afterMain = JSON.parse(
    await readFile(manifestPath(`after-main-${ROUNDTRIP_PROFILE}`), "utf8"),
  ) as RoundtripAfterMainRecord;
  const { seed } = afterMain;
  const base = join(WORK, ROUNDTRIP_PROFILE);
  const dirs = profileDirs(WORK, ROUNDTRIP_PROFILE);
  await restore(join(SNAPSHOTS, `migrated-${ROUNDTRIP_PROFILE}`), base);

  const refusal = await unknownMigrations(dirs.data);
  if (refusal.shouldRefuse) {
    const before = await dataHashes(dirs.data);
    const shownFile = join(UPGRADE_ROOT, `refusal-${ROUNDTRIP_PROFILE}.jsonl`);
    const stderrLog = join(UPGRADE_ROOT, `refusal-${ROUNDTRIP_PROFILE}.stderr.log`);
    await rm(shownFile, { force: true });
    await rm(stderrLog, { force: true });
    const copy = startLifecycleCopy(
      dirs.data,
      dirs.home,
      ["-r", join(__dirname, "..", "errorBoxes.cjs")],
      {
        INCARNAMIND_TEST_ERROR_BOXES: shownFile,
        INCARNAMIND_TEST_ERROR_LANGUAGE: "en",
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
      ? (raw.split("\n").map((line) => JSON.parse(line)) as { title?: string; content?: string }[])
      : [];
    const after = await dataHashes(dirs.data);
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
      (path) => before.get(path) !== after.get(path) && !path.startsWith(`${DATABASE_FILE}-`),
    );
    expect(exited).toBe("code=0 signal=null");
    expect(shown.length).toBeGreaterThan(0);
    expect(shown[0]?.title ?? "").toMatch(/Update IncarnaMind|更新 IncarnaMind/);
    expect(changed).toEqual([]);
    return;
  }

  // Same schema version (e.g. alpha.14 and main both at 218): alpha.14 opens the main-written
  // folder directly. It must open cleanly with zero page errors and lose nothing main wrote.
  const errors: string[] = [];
  const agents = await standIns(join(base, "bin-back"));
  const { app, window } = await launchApp(dirs.data, {
    home: dirs.home,
    agentApps: [join(base, "bin-back")],
    ...agents.launch,
  });
  window.on("pageerror", (error) => errors.push(`pageerror: ${error.stack ?? error.message}`));
  window.on("crash", () => errors.push("renderer crashed"));
  try {
    await setWindowSize(app, window, 1440, 900);
    await expect(window.getByTestId("sidebar-home")).toBeVisible({ timeout: 30_000 });

    // 1. Waiting-changes Note, Checked-marks Note, and Main's new waiting-changes Note.
    const waitingStateBack = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.waitingMindId,
    );
    const waitingReadBack = readNote(new Uint8Array(waitingStateBack));
    expect(waitingReadBack.comments).toEqual(afterMain.waitingReadAfterMain.comments);

    const checkedMarksStateBack = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.checkedMarksMindId,
    );
    const checkedMarksReadBack = readNote(new Uint8Array(checkedMarksStateBack));
    expect(checkedMarksReadBack.marks.filter((m) => m.name === "claimCheck")).toEqual(
      afterMain.checkedMarksReadAfterMain.marks.filter((m) => m.name === "claimCheck"),
    );

    const mainWaitingStateBack = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      afterMain.mainWaitingMindId,
    );
    expect(readNote(new Uint8Array(mainWaitingStateBack)).text).toContain(
      afterMain.mainWaitingAddedText,
    );

    // Open both waiting Notes in alpha.14's editor in EN and ZH to verify TipTap renders main's writes cleanly.
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await openNote(window, seed.waitingMindTitle);
      await expect(window.getByTestId("mind-editor")).toBeVisible({ timeout: 15_000 });
      await openNote(window, afterMain.mainWaitingMindTitle);
      await expect(window.getByTestId("mind-editor")).toContainText(
        afterMain.mainWaitingAddedText,
        {
          timeout: 15_000,
        },
      );
    }

    // 2. Edited Word Note (which main ran wordTableChangesUpgrade on and edited).
    await setLanguage(window, "en");
    await openNote(window, seed.wordMindTitle);
    const wordEditor = window.getByTestId("mind-editor");
    await expect(wordEditor).toContainText(seed.wordEditEn, { timeout: 15_000 });
    await expect(wordEditor).toContainText(seed.wordEditZh, { timeout: 15_000 });
    await expect(wordEditor).toContainText(afterMain.wordEditMain, { timeout: 15_000 });

    // 3. Half-finished / continued check Note keeps all marks from main.
    const halfStateBack = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.halfCheckedMindId,
    );
    const halfMarksBack = readNote(new Uint8Array(halfStateBack)).marks.filter(
      (m) => m.name === "claimCheck",
    ).length;
    expect(halfMarksBack).toBe(afterMain.halfCheckedMarksAfterMain);

    // 4. Linked folder, updated file, meeting transcript, both conversations, and switched-off Codex.
    const linked = await viaCore(window, (core) => core.listLinkedFolders(), null);
    expect(linked.length).toBeGreaterThanOrEqual(1);
    const changedTextBack = await viaCore(
      window,
      async (core, docId) =>
        (await core.readDocumentText(docId)).pages.map((p) => p.text).join("\n"),
      seed.changedFileId,
    );
    expect(changedTextBack).toContain("58 vessels");

    const meetings = await viaCore(window, (core) => core.listMeetings(), null);
    expect(meetings.find((m) => m.id === seed.meetingId)?.transcript?.state).toBe("saved");

    const convs = await viaCore(window, (core) => core.noteConversations(), null);
    expect(convs.some((c) => c.notes.some((n) => n.mindId === seed.claudeMindId))).toBe(true);
    expect(convs.some((c) => c.notes.some((n) => n.mindId === seed.codexMindId))).toBe(true);
    const claudeTurnsBack = (
      await viaCore(window, (core, id) => core.noteTurnsForMind(id), seed.claudeMindId)
    ).length;
    const codexTurnsBack = (
      await viaCore(window, (core, id) => core.noteTurnsForMind(id), seed.codexMindId)
    ).length;
    expect(claudeTurnsBack).toBe(afterMain.claudeTurnsAfterMain);
    expect(codexTurnsBack).toBe(afterMain.codexTurnsAfterMain);

    const noteAgentsBack = await viaCore(
      window,
      (core, id) => core.listNoteAgents(id),
      seed.claudeMindId,
    );
    expect(noteAgentsBack.some((a) => a.client === "codex")).toBe(false);
    expect(errors).toEqual([]);

    const kept = JSON.parse(await readFile(REPORT, "utf8").catch(() => "{}")) as Record<
      string,
      unknown
    >;
    kept[`${process.platform}:reopen-in-earlier-${ROUNDTRIP_PROFILE}`] = {
      reopenedCleanly: true,
      appliedMax: refusal.appliedMax,
      knownMax: refusal.knownMax,
      halfMarksBack,
      claudeTurnsBack,
      codexTurnsBack,
      errors,
    };
    await writeFile(REPORT, JSON.stringify(kept, null, 1));
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }
});
