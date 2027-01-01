/**
 * Opens the alpha.14 roundtrip data folder in this build (`main`) and exercises every interactive
 * contract: waiting AI changes of every kind can be accepted, rejected, and undone; comments and
 * check marks stay intact; the edited Word file exports cleanly to .docx; the half-finished check
 * continues or plainly reports stopped; the changed Linked-folder file updates cleanly; the
 * switched-off program stays off while its conversation remains; and both languages work.
 * Saves `migrated-roundtrip` for `roundtrip.refuse.upgrade.ts` (opening back in alpha.14).
 */

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import {
  forceQuit,
  launchApp,
  openSettings,
  pointAndClick,
  setLanguage,
  setWindowSize,
} from "../app";
import { callTool } from "../canvases";
import { installOwnAiDriverShim, writeOwnAiCheckConfig, writeOwnAiScenario } from "../ownAiStandIn";
import { askedInNote, openNote, standIns } from "./agents";
import { manifestPath, profileDirs, SNAPSHOTS, UPGRADE_ROOT, viaCore } from "./layout";
import { noteUpdate, readNote } from "./notes";
import { copyTree, restore } from "./restore";
import {
  ROUNDTRIP_PROFILE,
  type RoundtripAfterMainRecord,
  type RoundtripSeedRecord,
  readDocxDocumentXml,
} from "./roundtripHelpers";
import { checkInFront, openFile } from "./shownChecks";

const WORK = join(UPGRADE_ROOT, "work");
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

async function waitAllSettled(window: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const folders = await viaCore(window, (core) => core.listLinkedFolders(), null);
        const docs = await viaCore(window, (core) => core.listDocuments(), null);
        return (
          docs.filter((d) => !SETTLED.includes(d.status)).length +
          folders.filter((f) => f.status === "scanning").length
        );
      },
      { timeout: 120_000, intervals: [300] },
    )
    .toBe(0);
}

test("roundtrip open in main: accept/reject/undo waiting changes, export edited Word, continue half check, re-read changed file, keep switched-off program off", async () => {
  test.setTimeout(20 * 60_000);
  const seed = JSON.parse(
    await readFile(manifestPath(`clean-${ROUNDTRIP_PROFILE}`), "utf8"),
  ) as RoundtripSeedRecord;
  const base = join(WORK, ROUNDTRIP_PROFILE);
  const dirs = profileDirs(WORK, ROUNDTRIP_PROFILE);
  await restore(join(SNAPSHOTS, `clean-${ROUNDTRIP_PROFILE}`), base);

  const scenario = join(base, "scenario");
  const binNow = join(base, "bin-now");
  await rm(binNow, { recursive: true, force: true });
  await mkdir(binNow, { recursive: true });
  const claudeShim = await installOwnAiDriverShim(binNow);
  const fakeStandIns = await standIns(join(base, "bin-codex-now"));

  // Speed up check completion on main (no delay) and provide clean follow-up reply.
  const halfLines = Array.from(
    { length: seed.halfCheckedTotal },
    (_, i) => `Half-check claim ${i + 1}: Berth ${i + 1} opened in 2026.`,
  );
  await writeOwnAiCheckConfig(scenario, {
    batchDelayMs: 0,
    truth: [
      {
        match: "North Quay berth capacity was revised to 58 vessels in 2026.",
        verdict: "contradicted",
        sourceQuote: "North Quay berth capacity is 42 vessels in 2026.",
      },
      {
        match: "South Quay handles seasonal ferries only.",
        verdict: "not found",
      },
      {
        match: "New winter slipway opened after the alpha.14 check.",
        verdict: "not found",
      },
      ...halfLines.map((line) => ({ match: line, verdict: "not found" as const })),
    ],
  });
  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "reply",
    entries: [],
    reply: "Main follow-up via Claude Code succeeded.",
  });

  const startupErrors: string[] = [];
  const { app, window } = await launchApp(dirs.data, {
    home: dirs.home,
    ownAi: claudeShim,
    ownCodex: fakeStandIns.launch.ownCodex,
    agentApps: [binNow, join(base, "bin-codex-now")],
    extraEnv: {
      ...fakeStandIns.launch.extraEnv,
      INCARNAMIND_STRESS_SCENARIO_DIR: scenario,
    },
  });
  window.on("pageerror", (error) =>
    startupErrors.push(`pageerror: ${error.stack ?? error.message}`),
  );
  window.on("crash", () => startupErrors.push("renderer crashed"));

  try {
    await setWindowSize(app, window, 1440, 900);
    await waitAllSettled(window);

    // 1. Verify Linked folder and changed file updated from disk cleanly.
    const linked = await viaCore(window, (core) => core.listLinkedFolders(), null);
    expect(linked.length).toBeGreaterThanOrEqual(1);
    const changedFileTextAfterMain = await viaCore(
      window,
      async (core, docId) =>
        (await core.readDocumentText(docId)).pages.map((p) => p.text).join("\n"),
      seed.changedFileId,
    );
    expect(changedFileTextAfterMain).toContain("58 vessels");
    expect(changedFileTextAfterMain).toContain("New winter slipway opened");
    await openFile(window, seed.changedFileName);
    const changedBtn = checkInFront(window, "file");
    await expect(changedBtn).toBeVisible({ timeout: 30_000 });
    await window.keyboard.press("Escape");

    // 2. Verify switched-off program (Codex) stays OFF in Settings -> AI (both EN and ZH),
    //    while both conversations stay intact and Claude Code still answers.
    for (const lang of ["zh-CN", "en"] as const) {
      await setLanguage(window, lang);
      const aiSettings = await openSettings(window, "ai");
      const claudeRow = aiSettings.locator(
        '[data-testid="agent-program"][data-client="claude-code"]',
      );
      const codexRow = aiSettings.locator('[data-testid="agent-program"][data-client="codex"]');
      await expect(claudeRow).toHaveAttribute("data-ticked", "true", { timeout: 15_000 });
      await expect(codexRow).toHaveAttribute("data-ticked", "false", { timeout: 15_000 });
      await window.keyboard.press("Escape");
    }
    const noteAgents = await viaCore(
      window,
      (core, id) => core.listNoteAgents(id),
      seed.claudeMindId,
    );
    expect(noteAgents.some((a) => a.client === "claude-code")).toBe(true);
    expect(noteAgents.some((a) => a.client === "codex")).toBe(false);

    const conversationsBefore = await viaCore(window, (core) => core.noteConversations(), null);
    expect(
      conversationsBefore.some((c) => c.notes.some((n) => n.mindId === seed.claudeMindId)),
    ).toBe(true);
    expect(
      conversationsBefore.some((c) => c.notes.some((n) => n.mindId === seed.codexMindId)),
    ).toBe(true);

    expect(
      await askedInNote(window, seed.claudeMindId, seed.claudeMindTitle, "Confirm post-upgrade."),
    ).toMatchObject({ outcome: "landed", client: "claude-code" });
    const claudeTurnsAfterMain = (
      await viaCore(window, (core, id) => core.noteTurnsForMind(id), seed.claudeMindId)
    ).length;
    const codexTurnsAfterMain = (
      await viaCore(window, (core, id) => core.noteTurnsForMind(id), seed.codexMindId)
    ).length;
    expect(claudeTurnsAfterMain).toBeGreaterThanOrEqual(2);
    expect(codexTurnsAfterMain).toBeGreaterThanOrEqual(1);

    // 3. Verify Meeting and its transcript are intact.
    const meetings = await viaCore(window, (core) => core.listMeetings(), null);
    const keptMeeting = meetings.find((m) => m.id === seed.meetingId);
    expect(keptMeeting?.transcript?.state).toBe("saved");
    if (keptMeeting?.transcript?.documentId) {
      const text = await viaCore(
        window,
        async (core, id) => (await core.readDocumentText(id)).pages.map((p) => p.text).join("\n"),
        keptMeeting.transcript.documentId,
      );
      expect(text).toContain(seed.meetingTranscriptSnippet);
    }

    // 4. Waiting AI changes of every kind: Accept, Undo, Reject, Undo in the editor!
    await openNote(window, seed.waitingMindTitle);
    const editor = window.getByTestId("mind-editor");
    const cards = window.locator("[data-change-card]");
    await expect(cards.first()).toBeVisible({ timeout: 15_000 });
    const initialCardCount = await cards.count();
    expect(initialCardCount).toBeGreaterThanOrEqual(5);

    const bar = window.getByTestId("change-bar");
    // Exercise Accept -> Undo -> Reject -> Undo on the first 4 waiting changes (covering inline
    // rewrite, added Block, full replacement, removed Block) and the last waiting change (table).
    const indicesToExercise = [0, 1, 2, 3, Math.max(0, initialCardCount - 1)].filter(
      (v, i, a) => v < initialCardCount && a.indexOf(v) === i,
    );

    for (const idx of indicesToExercise) {
      await pointAndClick(window, cards.nth(idx).getByTestId("change-card-summary"));
      await expect(bar.getByTestId("change-accept")).toBeVisible({ timeout: 10_000 });
      await expect(bar.getByTestId("change-reject")).toBeVisible({ timeout: 10_000 });

      // Accept -> count drops by 1 -> Undo -> count returns to initialCardCount.
      await pointAndClick(window, bar.getByTestId("change-accept"));
      await expect(cards).toHaveCount(initialCardCount - 1, { timeout: 10_000 });
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(cards).toHaveCount(initialCardCount, { timeout: 10_000 });

      // Reject -> count drops by 1 -> Undo -> count returns to initialCardCount.
      await pointAndClick(window, cards.nth(idx).getByTestId("change-card-summary"));
      await expect(bar.getByTestId("change-reject")).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, bar.getByTestId("change-reject"));
      await expect(cards).toHaveCount(initialCardCount - 1, { timeout: 10_000 });
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(cards).toHaveCount(initialCardCount, { timeout: 10_000 });
    }

    // Now permanently Accept the first change and Reject the next, leaving the rest waiting!
    await pointAndClick(window, cards.nth(0).getByTestId("change-card-summary"));
    await pointAndClick(window, bar.getByTestId("change-accept"));
    await expect(cards).toHaveCount(initialCardCount - 1, { timeout: 10_000 });
    await pointAndClick(window, cards.nth(0).getByTestId("change-card-summary"));
    await pointAndClick(window, bar.getByTestId("change-reject"));
    await expect(cards).toHaveCount(initialCardCount - 2, { timeout: 10_000 });

    // Also create a small Note with a NEW waiting change written by main for Step 3 (alpha.14 reopen).
    const mainWaitingMindTitle = "Main waiting roundtrip";
    const mainWaitingAddedText = "Waiting paragraph written by main after upgrade.";
    const { mainWaitingMindId, mainLaunch } = await viaCore(
      window,
      async (core, [title, change, folderId, unfiled]) => {
        const mind = await core.createMind({ title, folderId });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.closeMind(mind.id);
        const connected = await core.connectAgent({
          name: "Main roundtrip agent",
          folderIds: [folderId, unfiled],
          propose: true,
        });
        return { mainWaitingMindId: mind.id, mainLaunch: connected.launch };
      },
      [
        mainWaitingMindTitle,
        Array.from(
          noteUpdate([
            { runs: [{ text: "Original berth line written on main." }] },
            { runs: [{ text: "Original tide line written on main." }] },
          ]),
        ),
        seed.folderId,
        NOT_IN_A_FOLDER_ID,
      ] as const,
    );
    const mainAgent = new Client({ name: "main-roundtrip-agent", version: "1.0.0" });
    await mainAgent.connect(new StdioClientTransport({ ...mainLaunch, stderr: "pipe" }));
    try {
      const read = await callTool<{ version: string }>(mainAgent, "read_mind", {
        mindId: mainWaitingMindId,
        named: true,
      });
      const proposed = await callTool<{ status: string }>(mainAgent, "propose_changes", {
        mindId: mainWaitingMindId,
        version: read.version,
        changes: [
          { paragraph: "¶1", text: mainWaitingAddedText },
          { paragraph: "¶2", text: "Second waiting paragraph written by main after upgrade." },
        ],
      });
      expect(proposed.status).toBe("waiting");
    } finally {
      await mainAgent.close();
    }

    // Verify comments on Note 1 and all 4 check marks on Checked marks Note survived!
    const waitingStateAfterMain = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.waitingMindId,
    );
    const waitingReadAfterMain = readNote(new Uint8Array(waitingStateAfterMain));
    expect(waitingReadAfterMain.comments).toEqual(seed.waitingReadBefore.comments);

    const checkedMarksStateAfterMain = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.checkedMarksMindId,
    );
    const checkedMarksReadAfterMain = readNote(new Uint8Array(checkedMarksStateAfterMain));
    expect(checkedMarksReadAfterMain.marks.filter((m) => m.name === "claimCheck")).toEqual(
      seed.checkedMarksReadBefore.marks.filter((m) => m.name === "claimCheck"),
    );

    // 5. Word file: open in main (triggers wordTableChangesUpgrade), verify edits, export .docx!
    await openNote(window, seed.wordMindTitle);
    await expect(window.getByTestId("mind-editor")).toContainText(seed.wordEditEn, {
      timeout: 15_000,
    });
    await expect(window.getByTestId("mind-editor")).toContainText(seed.wordEditZh, {
      timeout: 15_000,
    });
    for (const trackChanges of [true, false]) {
      const exportedBytes = await viaCore(
        window,
        async (core, [id, tracked]) => {
          const exported = await core.exportMind(id, { format: "docx", trackChanges: tracked });
          return Array.from(exported.data);
        },
        [seed.wordMindId, trackChanges] as const,
      );
      const xml = readDocxDocumentXml(new Uint8Array(exportedBytes));
      expect(xml).toContain("Harbour Berth Supply Agreement");
      expect(xml).toContain(seed.wordEditEn);
      expect(xml).toContain(seed.wordEditZh);
    }
    // Write one edit from main into the Word Note so Step 3 tests alpha.14 reading it back.
    const wordEditMain = "Main post-upgrade clause addition.";
    await viaCore(
      window,
      async (core, [id, change]) => {
        await core.openMind(id);
        await core.applyMindUpdate(id, new Uint8Array(change));
        await core.saveCheckpoint(id, "idle");
        await core.closeMind(id);
      },
      [seed.wordMindId, Array.from(noteUpdate([{ runs: [{ text: wordEditMain }] }]))] as const,
    );
    const wordStateAfterMain = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.wordMindId,
    );
    const wordReadAfterMain = readNote(new Uint8Array(wordStateAfterMain));
    expect(wordReadAfterMain.text).toContain(seed.wordEditEn);
    expect(wordReadAfterMain.text).toContain(seed.wordEditZh);
    expect(wordReadAfterMain.text).toContain(wordEditMain);

    // 6. Half-finished check: earlier marks stay, and Check continues cleanly to completion.
    await openNote(window, seed.halfCheckedMindTitle);
    const halfStateBeforeContinue = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.halfCheckedMindId,
    );
    const marksBeforeContinue = readNote(new Uint8Array(halfStateBeforeContinue)).marks.filter(
      (m) => m.name === "claimCheck",
    ).length;
    expect(marksBeforeContinue).toBeGreaterThanOrEqual(seed.halfCheckedDoneBefore);

    const halfBtn = checkInFront(window, "note");
    await pointAndClick(window, halfBtn);
    const againBtn = window.getByTestId("check-card").getByTestId("check-card-again");
    if (await againBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await pointAndClick(window, againBtn);
    }
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 90_000 });
    await expect(halfBtn).not.toHaveAttribute("data-state", "checking", { timeout: 90_000 });
    const halfStateAfterMain = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      seed.halfCheckedMindId,
    );
    const halfCheckedMarksAfterMain = readNote(new Uint8Array(halfStateAfterMain)).marks.filter(
      (m) => m.name === "claimCheck",
    ).length;
    expect(halfCheckedMarksAfterMain).toBeGreaterThanOrEqual(marksBeforeContinue);

    expect(startupErrors).toEqual([]);

    const afterMain: RoundtripAfterMainRecord = {
      seed,
      waitingReadAfterMain,
      checkedMarksReadAfterMain,
      mainWaitingMindId,
      mainWaitingMindTitle,
      wordReadAfterMain,
      wordEditMain,
      halfCheckedMarksAfterMain,
      changedFileTextAfterMain,
      claudeTurnsAfterMain,
      codexTurnsAfterMain,
      mainWaitingAddedText,
    };
    await writeFile(
      manifestPath(`after-main-${ROUNDTRIP_PROFILE}`),
      JSON.stringify(afterMain, null, 1),
    );
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }

  await copyTree(base, join(SNAPSHOTS, `migrated-${ROUNDTRIP_PROFILE}`));
});
