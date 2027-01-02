/**
 * Seeds one realistic alpha.14 data folder covering what the standard upgrade pass does not yet
 * exercise interactively: waiting AI changes of every kind, comments, check marks, a half-finished
 * check, a checked file modified on disk before upgrade, an imported & edited (unexported) Word
 * file with tracked table changes, a Linked folder, a meeting with its transcript, conversations
 * with two programs (one switched off), and both English and Chinese.
 *
 * Runs in the earlier release's checkout (`before/`, e.g. v0.1.0-alpha.14).
 */

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import { wordImportProgressOf } from "../../src/shared/wordFiles";
import { wordLookOf } from "../../src/shared/wordLook";
import {
  acceptPlainTextKeys,
  claudeCodeInHome,
  dismissChatSetup,
  forceQuit,
  launchApp,
  pointAndClick,
  recordMeeting,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "../app";
import { callTool } from "../canvases";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { askedInNote, openNote, standIns } from "./agents";
import { manifestPath, profileDirs, SNAPSHOTS, UPGRADE_ROOT, viaCore } from "./layout";
import { noteUpdate, readNote } from "./notes";
import { copyTree } from "./restore";
import {
  buildCheckedMarksNoteUpdate,
  buildRoundtripWordDocx,
  buildWaitingSeedNoteUpdate,
  ROUNDTRIP_PROFILE,
  type RoundtripSeedRecord,
} from "./roundtripHelpers";
import { checkInFront, openFile } from "./shownChecks";

const WORK = join(UPGRADE_ROOT, "work");
const SETTLED = ["ready", "failed", "no-text", "unreadable"];

async function waitDocumentsSettled(window: Page, expectedMin: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const docs = await viaCore(window, (core) => core.listDocuments(), null);
        const reading = docs.filter((d) => !SETTLED.includes(d.status)).length;
        return docs.length >= expectedMin && reading === 0;
      },
      { timeout: 90_000, intervals: [300] },
    )
    .toBe(true);
}

test("roundtrip seed from earlier release (waiting changes, Word edit, half check, changed file, meeting, two programs with one off, EN & ZH)", async () => {
  test.setTimeout(20 * 60_000);
  const base = join(WORK, ROUNDTRIP_PROFILE);
  const dirs = profileDirs(WORK, ROUNDTRIP_PROFILE);
  const scenario = join(base, "scenario");
  const bin = join(base, "bin");
  await rm(base, { recursive: true, force: true });
  for (const dir of [dirs.home, dirs.data, dirs.added, dirs.linked[0], scenario, bin]) {
    await mkdir(dir, { recursive: true });
  }

  const factsPath = join(dirs.added, "HarbourFacts.md");
  await writeFile(
    factsPath,
    [
      "# Harbour Facts",
      "",
      "North Quay berth capacity is 42 vessels in 2026.",
      "Dredging depth at Kestrel Bay is 11.5 metres.",
      "港口北码头在 2026 年可停靠 42 艘船只。",
    ].join("\n"),
  );

  const changedFileName = "HarbourMemo";
  const changedFilePath = join(dirs.linked[0], `${changedFileName}.md`);
  await writeFile(
    changedFilePath,
    [
      "# Harbour Memo",
      "",
      "North Quay berth capacity is 42 vessels in 2026.",
      "South Quay handles seasonal ferries only.",
    ].join("\n"),
  );
  await writeFile(
    join(dirs.linked[0], "港口纪要.md"),
    "# 港口纪要\n\n港口北码头在 2026 年可停靠 42 艘船只。\n",
  );

  // Scripted Claude Code (supports Note ask + Check) and Codex stand-in (for second program).
  const claudeShim = await installOwnAiDriverShim(bin);
  const fakeStandIns = await standIns(join(base, "bin-codex"));
  await claudeCodeInHome(dirs.home);
  await mkdir(join(dirs.home, ".codex"), { recursive: true });
  await writeFile(join(dirs.home, ".codex", "config.toml"), "");

  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "reply",
    entries: [],
    reply: "Claude confirms North Quay berth capacity is 42 vessels in 2026.",
  });
  const halfLines = Array.from(
    { length: 20 },
    (_, i) => `Half-check claim ${i + 1}: Berth ${i + 1} opened in 2026.`,
  );
  await writeOwnAiCheckConfig(scenario, {
    truth: [
      {
        match: "North Quay berth capacity is 42 vessels in 2026.",
        verdict: "supported",
        sourceQuote: "North Quay berth capacity is 42 vessels in 2026.",
      },
      {
        match: "South Quay handles seasonal ferries only.",
        verdict: "not found",
      },
      ...halfLines.map((line) => ({ match: line, verdict: "not found" as const })),
    ],
  });

  const { app, window } = await launchApp(dirs.data, {
    home: dirs.home,
    ownAi: claudeShim,
    ownCodex: fakeStandIns.launch.ownCodex,
    agentApps: [bin, join(base, "bin-codex")],
    extraEnv: {
      ...fakeStandIns.launch.extraEnv,
      INCARNAMIND_STRESS_SCENARIO_DIR: scenario,
    },
  });

  let record: RoundtripSeedRecord;
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setLanguage(window, "en");
    await connectOwnAiStandIn(window);

    // Add source Document and Linked folder.
    await viaCore(window, (core, p) => core.addDocuments([p]), factsPath);
    await viaCore(window, (core, f) => core.addLinkedFolder(f), dirs.linked[0]);
    await waitDocumentsSettled(window, 3);

    const changedFileId = await viaCore(
      window,
      async (core, wanted) => (await core.listDocuments()).find((d) => d.name === wanted)?.id ?? "",
      changedFileName,
    );
    expect(changedFileId).not.toBe("");

    // 1. Check the Linked folder file in alpha.14 (we will modify it on disk after closing!).
    await openFile(window, changedFileName);
    const fileBtn = checkInFront(window, "file");
    await expect(fileBtn).toHaveAttribute("data-state", "check", { timeout: 30_000 });
    await pointAndClick(window, fileBtn);
    await expect(fileBtn).not.toHaveAttribute("data-state", /^(check|checking)$/, {
      timeout: 90_000,
    });
    await window.keyboard.press("Escape");

    // 2. Cite one passage for check-mark evidence, then create Note 1 with waiting changes of every kind.
    const evidence = await viaCore(
      window,
      async (core) => {
        const hit = (await core.searchPassages("North Quay berth capacity")).find((p) =>
          p.text.includes("North Quay berth capacity is 42 vessels in 2026."),
        );
        if (!hit) return null;
        return core.citePassage({
          passageId: hit.passageId,
          text: "North Quay berth capacity is 42 vessels in 2026.",
        });
      },
      null,
    );

    const waitingMindTitle = "Waiting changes roundtrip";
    const initialUpdate = Array.from(buildWaitingSeedNoteUpdate());
    const checkedMarksMindTitle = "Checked marks roundtrip";
    const checkedMarksUpdate = Array.from(buildCheckedMarksNoteUpdate(evidence));
    const { folderId, waitingMindId, checkedMarksMindId, launch } = await viaCore(
      window,
      async (core, [title, change, checkedTitle, checkedChange, unfiled]) => {
        const folder = await core.createLibraryGroup({ name: "Roundtrip Folder", description: "" });
        const mind = await core.createMind({ title, folderId: folder.id });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.closeMind(mind.id);
        const checkedMind = await core.createMind({ title: checkedTitle, folderId: folder.id });
        await core.applyMindUpdate(checkedMind.id, new Uint8Array(checkedChange));
        await core.closeMind(checkedMind.id);
        await core.setAgentsEnabled(true);
        const connected = await core.connectAgent({
          name: "Roundtrip outside agent",
          folderIds: [folder.id, unfiled],
          propose: true,
        });
        return {
          folderId: folder.id,
          waitingMindId: mind.id,
          checkedMarksMindId: checkedMind.id,
          launch: connected.launch,
        };
      },
      [
        waitingMindTitle,
        initialUpdate,
        checkedMarksMindTitle,
        checkedMarksUpdate,
        NOT_IN_A_FOLDER_ID,
      ] as const,
    );

    // Propose waiting AI changes of every kind via MCP on the User-created Note.
    const agent = new Client({ name: "roundtrip-seeder", version: "1.0.0" });
    await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
    try {
      const read = await callTool<{ version: string; markdown?: string; text?: string }>(
        agent,
        "read_mind",
        { mindId: waitingMindId, named: true },
      );
      const body = read.markdown ?? read.text ?? "";
      const lines = body.split("\n");
      const paraNameOf = (needle: string): string => {
        const line = lines.find((each) => each.includes(needle));
        const match = line ? /(¶\d+)/.exec(line) : null;
        if (!match?.[1]) {
          throw new Error(`Could not find named paragraph containing "${needle}" in:\n${body}`);
        }
        return match[1];
      };
      const p1 = paraNameOf("Tides rise twice a day");
      const p2 = paraNameOf("harbour master posts");
      const p3 = paraNameOf("Obsolete winter notice");
      const taskP = paraNameOf("Inspect north buoy");
      const tableMatch = /^(¶\d+) \(table, \d+ rows\)$/m.exec(body);
      if (!tableMatch?.[1]) throw new Error(`Could not find named table in:\n${body}`);
      const tableP = tableMatch[1];

      const proposed = await callTool<{ status: string; waiting?: number }>(
        agent,
        "propose_changes",
        {
          mindId: waitingMindId,
          version: read.version,
          changes: [
            { paragraph: p1, text: "Tides rise and fall twice a day at Kestrel Bay." },
            { paragraph: `${p1}+`, text: "Added whole paragraph proposed in alpha.14." },
            {
              paragraph: p2,
              text: "Port staff update the digital noticeboard each Monday morning.",
            },
            { paragraph: p3, remove: true },
            { paragraph: taskP, text: "- [x] Inspect north buoy and beacon" },
            {
              paragraph: tableP,
              text: [
                "| Year | Calls |",
                "| --- | --- |",
                "| 2025 | 128 |",
                "| 2026 | 140 |",
                "| 2027 | 155 |",
              ].join("\n"),
            },
          ],
        },
      );
      expect(proposed.status).toBe("waiting");
    } finally {
      await agent.close();
    }

    const waitingStateBefore = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      waitingMindId,
    );
    const waitingReadBefore = readNote(new Uint8Array(waitingStateBefore));
    const checkedMarksStateBefore = await viaCore(
      window,
      async (core, id) => {
        const opened = await core.openMind(id);
        await core.closeMind(id);
        return Array.from(opened.state);
      },
      checkedMarksMindId,
    );
    const checkedMarksReadBefore = readNote(new Uint8Array(checkedMarksStateBefore));

    // 3. Half-finished check on a 20-sentence Note: stop once >= 1 sentence is checked and < 20.
    await writeOwnAiCheckConfig(scenario, {
      batchDelayMs: 2_500,
      truth: halfLines.map((line) => ({ match: line, verdict: "not found" as const })),
    });
    const halfCheckedMindTitle = "Half-finished check roundtrip";
    const halfCheckedMindId = await viaCore(
      window,
      async (core, [title, change]) => {
        const mind = await core.createMind({ title });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.saveCheckpoint(mind.id, "idle");
        await core.closeMind(mind.id);
        return mind.id;
      },
      [
        halfCheckedMindTitle,
        Array.from(noteUpdate(halfLines.map((text) => ({ runs: [{ text }] })))),
      ] as const,
    );
    await openNote(window, halfCheckedMindTitle);
    const noteBtn = checkInFront(window, "note");
    await expect(noteBtn).toHaveAttribute("data-state", "check", { timeout: 30_000 });
    await pointAndClick(window, noteBtn);
    let halfCheckedDoneBefore = 0;
    await expect
      .poll(
        async () => {
          const states = await viaCore(
            window,
            (core, id) => core.checkStates([{ kind: "note", mindId: id }]),
            halfCheckedMindId,
          );
          halfCheckedDoneBefore = states[0]?.done ?? 0;
          return halfCheckedDoneBefore;
        },
        { timeout: 60_000, intervals: [250] },
      )
      .toBeGreaterThan(0);
    await pointAndClick(window, window.getByTestId("note-check-stop").first());
    await expect(window.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 30_000 });
    expect(halfCheckedDoneBefore).toBeLessThan(halfLines.length);

    // 4. Word file imported, edited in alpha.14, and NOT yet exported.
    const docxPath = join(dirs.home, "HarbourBerthContract.docx");
    await writeFile(docxPath, buildRoundtripWordDocx());
    const wordMindId = await viaCore(
      window,
      async (core, given) => {
        const result = await core.importWordFile({ path: given, origin: "own" });
        if (!result.ok) throw new Error(`Word import refused: ${result.refusal}`);
        return result.mind.id;
      },
      docxPath,
    );
    await expect
      .poll(async () => {
        const state = await viaCore(
          window,
          async (core, id) => {
            const opened = await core.openMind(id);
            await core.closeMind(id);
            return Array.from(opened.state);
          },
          wordMindId,
        );
        const doc = new Y.Doc();
        Y.applyUpdate(doc, new Uint8Array(state));
        return wordLookOf(doc) !== null && wordImportProgressOf(doc) === null;
      })
      .toBe(true);
    const wordEditEn = "Alpha14 local edit before upgrade.";
    const wordEditZh = "升级前在 alpha.14 补充的条款。";
    const wordEditUpdate = Array.from(
      noteUpdate([{ runs: [{ text: wordEditEn }] }, { runs: [{ text: wordEditZh }] }]),
    );
    await viaCore(
      window,
      async (core, [id, change]) => {
        await core.openMind(id);
        await core.applyMindUpdate(id, new Uint8Array(change));
        await core.saveCheckpoint(id, "idle");
        await core.closeMind(id);
      },
      [wordMindId, wordEditUpdate] as const,
    );
    const wordMindTitle = await viaCore(
      window,
      async (core, id) => (await core.listMinds()).find((m) => m.id === id)?.title ?? "",
      wordMindId,
    );

    // 5. Meeting with its transcript.
    await recordMeeting(window);
    await expect
      .poll(
        async () =>
          (await viaCore(window, (core) => core.listMeetings(), null))[0]?.transcript?.lines ?? 0,
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(4);
    await stopMeeting(window);
    await expect
      .poll(
        async () =>
          (await viaCore(window, (core) => core.listMeetings(), null))[0]?.transcript?.state,
        { timeout: 60_000 },
      )
      .toBe("saved");
    const [meeting] = await viaCore(window, (core) => core.listMeetings(), null);
    if (!meeting?.transcript?.documentId) throw new Error("Meeting transcript not saved.");
    const meetingTranscriptText = await viaCore(
      window,
      async (core, docId) =>
        (await core.readDocumentText(docId)).pages.map((p) => p.text).join("\n"),
      meeting.transcript.documentId,
    );
    const meetingTranscriptSnippet = meetingTranscriptText.trim().slice(0, 40);
    expect(meetingTranscriptSnippet.length).toBeGreaterThan(5);

    // 6. Conversations with two programs (Claude Code in EN, Codex in ZH), then switch Codex OFF.
    const claudeMindTitle = "Claude English roundtrip";
    const claudeMindId = await viaCore(
      window,
      async (core, [title, change]) => {
        const mind = await core.createMind({ title });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.closeMind(mind.id);
        return mind.id;
      },
      [
        claudeMindTitle,
        Array.from(noteUpdate([{ runs: [{ text: "Summary for Claude Code in English." }] }])),
      ] as const,
    );
    const claudePairingId = await viaCore(
      window,
      async (core) =>
        (await core.getAgents()).pairings.find((p) => p.client === "claude-code")?.id ?? "",
      null,
    );
    expect(claudePairingId).not.toBe("");
    expect(
      await askedInNote(
        window,
        claudeMindId,
        claudeMindTitle,
        "How many vessels fit at North Quay?",
        {
          pairingId: claudePairingId,
        },
      ),
    ).toMatchObject({ outcome: "landed", client: "claude-code" });

    // Switch to zh-CN for the Codex conversation, then switch Codex OFF.
    await setLanguage(window, "zh-CN");
    await viaCore(window, (core) => core.setOwnAiProgram("codex", true), null);
    const codexPairingId = await viaCore(
      window,
      async (core) => (await core.getAgents()).pairings.find((p) => p.client === "codex")?.id ?? "",
      null,
    );
    expect(codexPairingId).not.toBe("");
    const codexMindTitle = "Codex 中文往返笔记";
    const codexMindId = await viaCore(
      window,
      async (core, [title, change]) => {
        const mind = await core.createMind({ title });
        await core.applyMindUpdate(mind.id, new Uint8Array(change));
        await core.closeMind(mind.id);
        return mind.id;
      },
      [
        codexMindTitle,
        Array.from(noteUpdate([{ runs: [{ text: "港口北码头停靠能力记录。" }] }])),
      ] as const,
    );
    expect(
      await askedInNote(window, codexMindId, codexMindTitle, "总结北码头的泊位情况。", {
        pairingId: codexPairingId,
      }),
    ).toMatchObject({ outcome: "landed", client: "codex" });

    // Switch Codex OFF under On this computer while leaving Claude Code ON.
    await viaCore(window, (core) => core.setOwnAiProgram("codex", false), null);
    const agentsAfterToggle = await viaCore(window, (core) => core.getAgents(), null);
    expect(agentsAfterToggle.pairings.some((p) => p.client === "claude-code")).toBe(true);

    record = {
      from: process.env.FROM || "v0.1.0-alpha.14",
      folderId,
      linkedFolderPath: dirs.linked[0],
      changedFilePath,
      changedFileId,
      changedFileName,
      waitingMindId,
      waitingMindTitle,
      waitingReadBefore,
      checkedMarksMindId,
      checkedMarksMindTitle,
      checkedMarksReadBefore,
      halfCheckedMindId,
      halfCheckedMindTitle,
      halfCheckedDoneBefore,
      halfCheckedTotal: halfLines.length,
      wordMindId,
      wordMindTitle,
      wordEditEn,
      wordEditZh,
      meetingId: meeting.id,
      meetingMindId: meeting.mindId ?? null,
      meetingTranscriptSnippet,
      claudeMindId,
      claudeMindTitle,
      codexMindId,
      codexMindTitle,
      claudePairingId,
      codexPairingId,
    };
    await app.close();
  } catch (error) {
    await forceQuit(app).catch(() => undefined);
    throw error;
  }

  // Mutate the checked Linked-folder file on disk AFTER alpha.14 closes and BEFORE main opens!
  await writeFile(
    changedFilePath,
    [
      "# Harbour Memo",
      "",
      "North Quay berth capacity was revised to 58 vessels in 2026.",
      "South Quay handles seasonal ferries only.",
      "New winter slipway opened after the alpha.14 check.",
    ].join("\n"),
  );

  await writeFile(manifestPath(`clean-${ROUNDTRIP_PROFILE}`), JSON.stringify(record, null, 1));
  await copyTree(base, join(SNAPSHOTS, `clean-${ROUNDTRIP_PROFILE}`));
});
