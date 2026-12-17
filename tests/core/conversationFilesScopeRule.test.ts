/**
 * Scope-reach parity tests for mirrored conversation files (`#4392`, comment 7721300067):
 * verifies that every Note conversation's `library/` layout (Documents and other Notes) and
 * `INDEX.txt` scope line match the effective scope shown in the Note's box across all 8 scope
 * cases in English and Simplified Chinese, when scope changes between turns, and when the switch
 * is off.
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import {
  ALL_SHARED_ID,
  type NoteRequestStart,
  type NoteTurnEvent,
  type SearchScope,
} from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createFakeCloud } from "../../src/core/transcription/fakeCloud";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { mindScopeOf, setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import {
  inProcessTranscriber,
  NO_TRANSCRIPTION_FILES,
  stoppedMeeting,
  transcriptRead,
  until,
} from "../helpers/transcription";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent, got ${start.kind}`);
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function listRelFiles(dir: string, prefix = ""): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await listRelFiles(join(dir, entry.name), rel)));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

async function addDoc(core: Core, filePath: string, folderId: string | null) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  if (folderId !== null) await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

async function createFilledNote(
  core: Core,
  title: string,
  text: string,
  folderId: string | null,
  savedScope?: SearchScope | null,
) {
  const created = await core.createMind({ title, ...(folderId !== null && { folderId }) });
  const client = await connectToMind(core, created.id);
  writeMind(client, [note(text)]);
  if (savedScope !== undefined) setMindScope(client.doc, savedScope);
  await client.settled();
  return created;
}

async function updateNoteScope(core: Core, mindId: string, scope: SearchScope | null) {
  const client = await connectToMind(core, mindId);
  setMindScope(client.doc, scope);
  await client.settled();
}

interface TurnSnapshot {
  index: string;
  files: string[];
  libraryDir: string;
}

async function setupHarness(options: { conversationFiles?: boolean; examples?: boolean } = {}) {
  const conversationFiles = options.conversationFiles ?? true;
  const conversationsDir = await createTempDataFolder();
  const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const snapshots: TurnSnapshot[] = [];
  const clock = manualClock();
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const { transcriber } = inProcessTranscriber(
    {},
    undefined,
    createFakeCloud({ voices: 1, lines: ["The harbour timetable moves up by fifteen minutes."] }),
  );
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request: RunRequest) {
      const dir = request.conversation
        ? await folderFor(request.conversation.key)
        : conversationsDir;
      const libraryDir = join(dir, CONVERSATION_LIBRARY_DIR);
      const indexPath = join(libraryDir, CONVERSATION_INDEX_FILE);
      const index = existsSync(indexPath) ? await readFile(indexPath, "utf8") : "";
      const files = (await listRelFiles(libraryDir)).filter((f) => f !== CONVERSATION_INDEX_FILE);
      snapshots.push({ index, files, libraryDir });
      return { kind: "finished", reply: "Checked." };
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
  });
  const started = await startAgentsCore(
    checkingModel({}),
    {
      now: clock.now,
      ownAi: runner,
      audioCapture: capture,
      transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
      ...(conversationFiles && { conversationFiles: true }),
      ...(options.examples && {
        paths: { examples: resolve(__dirname, "../../resources/examples") },
      }),
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  started.core.on(
    "consent.requested",
    (req) => void started.core.respondToConsent(req.requestId, true),
  );
  await started.core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  started.core.on("agents.noteTurn", (event) => events.push(event));

  const askAndRead = async (
    mindId: string,
    pairingId: string,
    conversationId?: string,
  ): Promise<{ snapshot: TurnSnapshot; conversationId: string }> => {
    const before = snapshots.length;
    const start = await started.core.askInNote({
      mindId,
      pairingId,
      ...(conversationId && { conversationId }),
      words: "What is in scope?",
    });
    const ended = await waitTurnEnded(started.core, start, events);
    expect(ended.state).toBe("landed");
    expect(snapshots.length).toBe(before + 1);
    const snapshot = snapshots[snapshots.length - 1];
    if (!snapshot) throw new Error("Missing snapshot");
    const convId = start.kind === "started" || start.kind === "sent" ? start.conversationId : "";
    return { snapshot, conversationId: convId };
  };

  const pushAudio = (millis: number, quiet = false) => {
    for (let i = 0; i < millis; i += 500) {
      clock.advance(500);
      capture.push("system", 500, quiet);
    }
  };

  return { ...started, askAndRead, pushAudio };
}

describe("Note conversation files follow the Note box effective scope (#4392)", () => {
  it("matches every scope case for Documents, other Notes, and INDEX.txt scope line in English and Simplified Chinese", async () => {
    const env = await setupHarness({ conversationFiles: true });
    try {
      expect((await env.core.getAgents()).conversationFiles).toBe(true);

      const folderA = await env.core.createLibraryGroup({ name: "Project A", description: "" });
      const subA = await env.core.createLibraryGroup({
        name: "Sub A",
        description: "",
        parentId: folderA.id,
      });
      const folderB = await env.core.createLibraryGroup({ name: "Project B", description: "" });
      const emptyFolder = await env.core.createLibraryGroup({
        name: "Empty Folder",
        description: "",
      });
      const wall = await env.core.createLibraryGroup({
        name: "Client Wall",
        description: "",
        keepInside: true,
      });
      const wallSub = await env.core.createLibraryGroup({
        name: "Wall Sub",
        description: "",
        parentId: wall.id,
      });
      const wallOtherSub = await env.core.createLibraryGroup({
        name: "Wall Sibling",
        description: "",
        parentId: wall.id,
      });

      const sources = await createSourceFolder();
      const docA = await addDoc(
        env.core,
        await writeSourceFile(sources, "AlphaSpec.txt", "Alpha specification content."),
        folderA.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "SubAlphaSpec.txt", "Sub Alpha specification content."),
        subA.id,
      );
      const docB = await addDoc(
        env.core,
        await writeSourceFile(sources, "BetaSpec.txt", "Beta specification content."),
        folderB.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallBrief.txt", "Confidential client wall brief."),
        wall.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallSubDetail.txt", "Wall sub-folder detail."),
        wallSub.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallSiblingNote.txt", "Wall sibling detail."),
        wallOtherSub.id,
      );

      // Other Notes across Folders to verify Note mirroring follows Document scope.
      await createFilledNote(env.core, "Peer Note A", "Peer note in Project A.", folderA.id);
      await createFilledNote(env.core, "Peer Note Sub A", "Peer note in Sub A.", subA.id);
      await createFilledNote(env.core, "Peer Note B", "Peer note in Project B.", folderB.id);
      await createFilledNote(env.core, "Peer Note Wall", "Peer note in Client Wall.", wall.id);
      await createFilledNote(
        env.core,
        "Peer Note Wall Sibling",
        "Peer note in Wall Sibling.",
        wallOtherSub.id,
      );

      // Target Notes for each of the 8 cases.
      const noteInFolderWithDocs = await createFilledNote(
        env.core,
        "Working Note A",
        "Working inside Project A.",
        folderA.id,
      );
      const noteInEmptyFolder = await createFilledNote(
        env.core,
        "Empty Folder Note",
        "Working inside an empty Folder.",
        emptyFolder.id,
      );
      const topLevelNote = await createFilledNote(
        env.core,
        "Top Level Note",
        "Working at top level.",
        null,
      );
      const noteInWall = await createFilledNote(
        env.core,
        "Walled Root Note",
        "Working inside Client Wall.",
        wall.id,
      );
      const noteInWallSub = await createFilledNote(
        env.core,
        "Walled Sub Note",
        "Working inside Wall Sub.",
        wallSub.id,
      );
      const noteFromChosenDocs = await createFilledNote(
        env.core,
        "Chosen Docs Note",
        "Drafted from two chosen Documents.",
        null,
        { folderIds: [], tagIds: [], documentIds: [docA.id, docB.id] },
      );
      const noteSavedFolder = await createFilledNote(
        env.core,
        "Saved Folder Note",
        "Filed in A, saved scope is Project B.",
        folderA.id,
        { folderIds: [folderB.id], tagIds: [], documentIds: [] },
      );

      // Unfiled meeting Note with its own ready Transcript.
      await env.core.setTranscriptionKey({
        route: "soniox",
        apiKey: "soniox-test-key-0123456789",
      });
      await env.core.updateSettings({
        device: { meetingNoticeAccepted: true, transcriptionRoute: "soniox" },
      });
      const meeting = await env.core.createMeeting({ folderId: null });
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (m) => m.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushAudio(4_500, false);
      await until(env.core, meeting.id, (m) => m.lines > 0);
      const stopped = await stoppedMeeting(env.core, env.dataDir, meeting.id);
      const transcriptDoc = stopped.document;
      expect(transcriptDoc.status).toBe("ready");

      // Connect two pairings: one sharing All Documents (unwalled), one sharing the walled Folder.
      const { pairing: allPairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const { pairing: wallPairing } = await env.core.connectAgent({
        name: "Claude Wall",
        client: "claude-code",
        folderIds: [wall.id],
      });

      const namesIn = (snapshot: TurnSnapshot) => snapshot.files.join("\n");

      // Case 1: Note in Folder with Documents (EN)
      const case1 = await env.askAndRead(noteInFolderWithDocs.id, allPairing.id);
      expect(case1.snapshot.index).toContain(
        "Scope: Folder “Project A” (only these files are laid out here; the User can widen the scope in the Note’s box).",
      );
      expect(namesIn(case1.snapshot)).toContain("AlphaSpec");
      expect(namesIn(case1.snapshot)).toContain("SubAlphaSpec");
      expect(namesIn(case1.snapshot)).toContain("Peer Note A");
      expect(namesIn(case1.snapshot)).toContain("Peer Note Sub A");
      expect(namesIn(case1.snapshot)).not.toContain("BetaSpec");
      expect(namesIn(case1.snapshot)).not.toContain("Peer Note B");
      expect(namesIn(case1.snapshot)).not.toContain("WallBrief");

      // Case 2: Note in empty Folder (EN) -> widens to All Documents + all shared Notes
      const case2 = await env.askAndRead(noteInEmptyFolder.id, allPairing.id);
      expect(case2.snapshot.index).toContain(
        "Scope: All Documents (every Document and other Note shared with this program is laid out here).",
      );
      expect(namesIn(case2.snapshot)).toContain("AlphaSpec");
      expect(namesIn(case2.snapshot)).toContain("BetaSpec");
      expect(namesIn(case2.snapshot)).toContain("Peer Note A");
      expect(namesIn(case2.snapshot)).toContain("Peer Note B");
      expect(namesIn(case2.snapshot)).not.toContain("WallBrief");

      // Case 3: Note at top level (EN) -> All Documents + all shared Notes
      const case3 = await env.askAndRead(topLevelNote.id, allPairing.id);
      expect(case3.snapshot.index).toContain(
        "Scope: All Documents (every Document and other Note shared with this program is laid out here).",
      );
      expect(namesIn(case3.snapshot)).toContain("AlphaSpec");
      expect(namesIn(case3.snapshot)).toContain("BetaSpec");
      expect(namesIn(case3.snapshot)).toContain("Peer Note A");
      expect(namesIn(case3.snapshot)).toContain("Peer Note B");

      // Case 4: Note in walled Folder (EN)
      const case4 = await env.askAndRead(noteInWall.id, wallPairing.id);
      expect(case4.snapshot.index).toContain(
        "Scope: Folder “Client Wall” (kept inside this Folder; only its files are laid out here).",
      );
      expect(namesIn(case4.snapshot)).toContain("WallBrief");
      expect(namesIn(case4.snapshot)).toContain("WallSubDetail");
      expect(namesIn(case4.snapshot)).toContain("WallSiblingNote");
      expect(namesIn(case4.snapshot)).toContain("Peer Note Wall");
      expect(namesIn(case4.snapshot)).toContain("Peer Note Wall Sibling");
      expect(namesIn(case4.snapshot)).not.toContain("AlphaSpec");
      expect(namesIn(case4.snapshot)).not.toContain("Peer Note A");

      // Case 5: Note in sub-Folder of walled Folder (EN) -> entire walled Folder
      const case5 = await env.askAndRead(noteInWallSub.id, wallPairing.id);
      expect(case5.snapshot.index).toContain(
        "Scope: Folder “Client Wall” (kept inside this Folder; only its files are laid out here).",
      );
      expect(namesIn(case5.snapshot)).toContain("WallBrief");
      expect(namesIn(case5.snapshot)).toContain("WallSubDetail");
      expect(namesIn(case5.snapshot)).toContain("WallSiblingNote");
      expect(namesIn(case5.snapshot)).toContain("Peer Note Wall");
      expect(namesIn(case5.snapshot)).toContain("Peer Note Wall Sibling");
      expect(namesIn(case5.snapshot)).not.toContain("AlphaSpec");

      // Case 6: Unfiled meeting Note (EN) -> ONLY its own Transcript (listed apart), 0 other Notes
      const case6 = await env.askAndRead(meeting.mindId, allPairing.id);
      expect(case6.snapshot.index).toContain(
        `Scope: Document “${transcriptDoc.name}” (only these files are laid out here; the User can widen the scope in the Note’s box).`,
      );
      expect(case6.snapshot.index).toContain("This meeting's Transcript:");
      expect(case6.snapshot.index).not.toContain("Documents (");
      expect(case6.snapshot.files).toHaveLength(1);
      expect(namesIn(case6.snapshot)).not.toContain("AlphaSpec");
      expect(namesIn(case6.snapshot)).not.toContain("Peer Note");

      // Case 7: Note made from chosen Documents (EN) -> ONLY those 2 Docs, 0 other Notes
      const case7 = await env.askAndRead(noteFromChosenDocs.id, allPairing.id);
      expect(case7.snapshot.index).toContain(
        "Scope: 2 Documents (only these files are laid out here; the User can widen the scope in the Note’s box).",
      );
      expect(namesIn(case7.snapshot)).toContain("AlphaSpec");
      expect(namesIn(case7.snapshot)).toContain("BetaSpec");
      expect(namesIn(case7.snapshot)).not.toContain("SubAlphaSpec");
      expect(namesIn(case7.snapshot)).not.toContain("Peer Note");

      // Case 8: Note with saved Folder scope (EN) -> Project B's Docs & Notes only
      const case8 = await env.askAndRead(noteSavedFolder.id, allPairing.id);
      expect(case8.snapshot.index).toContain(
        "Scope: Folder “Project B” (only these files are laid out here; the User can widen the scope in the Note’s box).",
      );
      expect(namesIn(case8.snapshot)).toContain("BetaSpec");
      expect(namesIn(case8.snapshot)).toContain("Peer Note B");
      expect(namesIn(case8.snapshot)).not.toContain("AlphaSpec");
      expect(namesIn(case8.snapshot)).not.toContain("Peer Note A");

      // Simplified Chinese INDEX.txt scope lines across narrow, all, walled, multi-doc, and meeting
      await env.core.updateSettings({ user: { language: "zh-CN" } });
      const zhFolder = await env.askAndRead(noteInFolderWithDocs.id, allPairing.id);
      expect(zhFolder.snapshot.index).toContain(
        "当前范围：文件夹“Project A”（这里只列出该范围的文件；用户可在笔记输入框中扩大范围）。",
      );
      const zhAll = await env.askAndRead(topLevelNote.id, allPairing.id);
      expect(zhAll.snapshot.index).toContain(
        "当前范围：全部文档（已共享给此程序的全部文档和其他笔记均列在此处）。",
      );
      const zhWall = await env.askAndRead(noteInWallSub.id, wallPairing.id);
      expect(zhWall.snapshot.index).toContain(
        "当前范围：文件夹“Client Wall”（仅在本文件夹内工作；这里只列出该文件夹的文件）。",
      );
      const zhDocs = await env.askAndRead(noteFromChosenDocs.id, allPairing.id);
      expect(zhDocs.snapshot.index).toContain(
        "当前范围：2 个文档（这里只列出该范围的文件；用户可在笔记输入框中扩大范围）。",
      );
      const zhMeeting = await env.askAndRead(meeting.mindId, allPairing.id);
      expect(zhMeeting.snapshot.index).toContain(
        `当前范围：文档“${transcriptDoc.name}”（这里只列出该范围的文件；用户可在笔记输入框中扩大范围）。`,
      );
    } finally {
      await env.core.close();
    }
  });

  it("updates library/ on the next turn when scope widens or narrows, removing departed files", async () => {
    const env = await setupHarness({ conversationFiles: true });
    try {
      const folderA = await env.core.createLibraryGroup({ name: "Folder A", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "Folder B", description: "" });
      const sources = await createSourceFolder();
      const docA = await addDoc(
        env.core,
        await writeSourceFile(sources, "ReportA.txt", "Report A text."),
        folderA.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "ReportB.txt", "Report B text."),
        folderB.id,
      );
      await createFilledNote(env.core, "Other Note A", "Other note in Folder A.", folderA.id);
      await createFilledNote(env.core, "Other Note B", "Other note in Folder B.", folderB.id);
      const workingNote = await createFilledNote(
        env.core,
        "Active Note",
        "Working note in Folder A.",
        folderA.id,
      );
      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });

      // Turn 1: default Folder A scope -> ReportA + Other Note A only.
      const turn1 = await env.askAndRead(workingNote.id, pairing.id);
      expect(turn1.snapshot.files.join("\n")).toContain("ReportA");
      expect(turn1.snapshot.files.join("\n")).toContain("Other Note A");
      expect(turn1.snapshot.files.join("\n")).not.toContain("ReportB");
      expect(turn1.snapshot.files.join("\n")).not.toContain("Other Note B");

      // Turn 2: User removes Folder chip -> saves NO_SCOPE -> widens to All Documents + all Notes.
      await updateNoteScope(env.core, workingNote.id, NO_SCOPE);
      const turn2 = await env.askAndRead(workingNote.id, pairing.id, turn1.conversationId);
      expect(turn2.snapshot.files.join("\n")).toContain("ReportA");
      expect(turn2.snapshot.files.join("\n")).toContain("ReportB");
      expect(turn2.snapshot.files.join("\n")).toContain("Other Note A");
      expect(turn2.snapshot.files.join("\n")).toContain("Other Note B");
      expect(turn2.snapshot.index).toContain("Scope: All Documents");

      // Turn 3: User narrows scope to [docA] -> ReportB and both Other Notes are removed from disk.
      await updateNoteScope(env.core, workingNote.id, {
        folderIds: [],
        tagIds: [],
        documentIds: [docA.id],
      });
      const turn3 = await env.askAndRead(workingNote.id, pairing.id, turn1.conversationId);
      expect(turn3.snapshot.files).toHaveLength(1);
      expect(turn3.snapshot.files.join("\n")).toContain("ReportA");
      expect(turn3.snapshot.files.join("\n")).not.toContain("ReportB");
      expect(turn3.snapshot.files.join("\n")).not.toContain("Other Note A");
      expect(turn3.snapshot.files.join("\n")).not.toContain("Other Note B");
      expect(turn3.snapshot.index).toContain("Scope: Document “ReportA”");

      // Verify on disk that departed files were actually deleted from library/.
      const remainingOnDisk = (await listRelFiles(turn3.snapshot.libraryDir)).filter(
        (f) => f !== CONVERSATION_INDEX_FILE,
      );
      expect(remainingOnDisk).toHaveLength(1);
      expect(remainingOnDisk[0]).toContain("ReportA");

      // Unfiled meeting Note widened by removing its Transcript chip keeps its own Transcript and gains all shared Docs & Notes.
      await env.core.setTranscriptionKey({
        route: "soniox",
        apiKey: "soniox-test-key-0123456789",
      });
      await env.core.updateSettings({
        device: { meetingNoticeAccepted: true, transcriptionRoute: "soniox" },
      });
      const meeting = await env.core.createMeeting({ folderId: null });
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (m) => m.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushAudio(4_500, false);
      await until(env.core, meeting.id, (m) => m.lines > 0);
      await env.core.stopMeeting(meeting.id);
      const { documentId: mDocId } = await until(
        env.core,
        meeting.id,
        (m) => m.documentId !== null,
      );
      if (!mDocId) throw new Error("Missing transcript documentId");
      await transcriptRead(env.core, env.dataDir, meeting.id, mDocId);

      const mTurn1 = await env.askAndRead(meeting.mindId, pairing.id);
      expect(mTurn1.snapshot.files, `index was:\n${mTurn1.snapshot.index}`).toHaveLength(1);
      expect(mTurn1.snapshot.index).toContain("This meeting's Transcript:");

      await updateNoteScope(env.core, meeting.mindId, NO_SCOPE);
      const mTurn2 = await env.askAndRead(meeting.mindId, pairing.id, mTurn1.conversationId);
      expect(mTurn2.snapshot.files.join("\n")).toContain("ReportA");
      expect(mTurn2.snapshot.files.join("\n")).toContain("ReportB");
      expect(mTurn2.snapshot.files.join("\n")).toContain("Other Note A");
      expect(mTurn2.snapshot.files.join("\n")).toContain(mTurn1.snapshot.files[0]);
      expect(mTurn2.snapshot.index).toContain("Scope: All Documents");
    } finally {
      await env.core.close();
    }
  });

  it("always lays out a meeting Note's own Transcript apart from the scope when narrowed elsewhere or moved (#4392)", async () => {
    const env = await setupHarness({ conversationFiles: true });
    try {
      const harbor = await env.core.createLibraryGroup({ name: "Harbor", description: "" });
      const desert = await env.core.createLibraryGroup({ name: "Desert", description: "" });
      const sources = await createSourceFolder();
      await addDoc(
        env.core,
        await writeSourceFile(
          sources,
          "Harbor-log.txt",
          "The north pier beacon flashes every six seconds.",
        ),
        harbor.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(
          sources,
          "Desert-log.txt",
          "Solar panels power the desert relay station.",
        ),
        desert.id,
      );

      await env.core.setTranscriptionKey({
        route: "soniox",
        apiKey: "soniox-test-key-0123456789",
      });
      await env.core.updateSettings({
        device: { meetingNoticeAccepted: true, transcriptionRoute: "soniox" },
      });
      const meeting = await env.core.createMeeting({ folderId: harbor.id });
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (m) => m.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushAudio(4_500, false);
      await until(env.core, meeting.id, (m) => m.lines > 0);
      await stoppedMeeting(env.core, env.dataDir, meeting.id);
      await env.core.renameMind(meeting.mindId, "Dredging sync");

      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });

      // (a) Narrow the meeting Note's saved Search scope to Folder Desert (elsewhere).
      await updateNoteScope(env.core, meeting.mindId, {
        folderIds: [desert.id],
        tagIds: [],
        documentIds: [],
      });
      const narrowed = await env.askAndRead(meeting.mindId, pairing.id);
      expect(narrowed.snapshot.index).toContain(
        "Scope: Folder “Desert” (only these files are laid out here; the User can widen the scope in the Note’s box).",
      );
      expect(narrowed.snapshot.index).toContain("This meeting's Transcript:");
      expect(narrowed.snapshot.index).toContain("Transcript · Dredging sync");
      expect(narrowed.snapshot.index).toContain("Documents (1):");
      expect(narrowed.snapshot.files.join("\n")).toContain("Desert-log");
      expect(narrowed.snapshot.files.join("\n")).toContain("Harbor/Transcript · Dredging sync");
      expect(narrowed.snapshot.files.join("\n")).not.toContain("Unfiled");
      expect(narrowed.snapshot.files.join("\n")).not.toContain("Harbor-log");
      expect(narrowed.snapshot.files).toHaveLength(2);

      // (b) Clear saved scope and move the meeting Note into Folder Desert (which holds Desert-log).
      await updateNoteScope(env.core, meeting.mindId, null);
      await env.core.moveToFolder({
        documentIds: [],
        mindIds: [meeting.mindId],
        folderId: desert.id,
      });
      const moved = await env.askAndRead(meeting.mindId, pairing.id, narrowed.conversationId);
      expect(moved.snapshot.index).toContain(
        "Scope: Folder “Desert” (only these files are laid out here; the User can widen the scope in the Note’s box).",
      );
      expect(moved.snapshot.index).toContain("This meeting's Transcript:");
      expect(moved.snapshot.index).toContain("Folder: Desert");
      expect(moved.snapshot.index).not.toContain("Unfiled");
      expect(moved.snapshot.index).toContain("Documents (1):");
      expect(moved.snapshot.files.join("\n")).toContain("Desert-log");
      expect(moved.snapshot.files.join("\n")).toContain("Desert/Transcript · Dredging sync");
      expect(moved.snapshot.files.join("\n")).not.toContain("Harbor-log");
      expect(moved.snapshot.files).toHaveLength(2);
    } finally {
      await env.core.close();
    }
  });

  it("widens library/ for one request on Search all Documents (single-sentence and whole-Note check) without changing saved scope (#4392)", async () => {
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const folderFor = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const seenIndices: string[] = [];
    const seenFiles: string[][] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      async run(request: RunRequest) {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        const libraryDir = join(dir, CONVERSATION_LIBRARY_DIR);
        const indexPath = join(libraryDir, CONVERSATION_INDEX_FILE);
        const index = existsSync(indexPath) ? await readFile(indexPath, "utf8") : "";
        const files = (await listRelFiles(libraryDir)).filter((f) => f !== CONVERSATION_INDEX_FILE);
        seenIndices.push(index);
        seenFiles.push(files);
        const effectivePrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const match = effectivePrompt.match(
          /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
        );
        if (match?.[1]) {
          const offer = JSON.parse(match[1]) as {
            mindId: string;
            task: string;
            sentences: { n: number; text: string }[];
          };
          const glacierPath = [...index.matchAll(/^- (library\/[^\s|]+Glaciers[^\s|]*)/gm)][0]?.[1];
          const tidePath = [...index.matchAll(/^- (library\/[^\s|]+Tides[^\s|]*)/gm)][0]?.[1];
          const agent = await connectLegacyAgent(request.server);
          try {
            const results = offer.sentences.map((s) =>
              s.text.includes("Alpine glaciers") && glacierPath
                ? {
                    n: s.n,
                    verdict: "supported",
                    cites: [{ file: glacierPath, quote: "Alpine glaciers retreat fastest" }],
                  }
                : tidePath
                  ? {
                      n: s.n,
                      verdict: "supported",
                      cites: [{ file: tidePath, quote: "Spring tides happen twice a month" }],
                    }
                  : { n: s.n, verdict: "not found", explanation: "Not in scope." },
            );
            const raw = (await agent.callTool({
              name: "report_check",
              arguments: { mindId: offer.mindId, task: offer.task, results },
            })) as { isError?: boolean; content?: { text?: string }[] };
            expect(raw.isError ?? false, raw.content?.[0]?.text).toBe(false);
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: "Done." };
      },
    };
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
      stateFile,
    });
    const started = await startAgentsCore(
      checkingModel({}),
      { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
      { modelSetUp: false },
    );
    started.core.on(
      "consent.requested",
      (req) => void started.core.respondToConsent(req.requestId, true),
    );
    const events: NoteTurnEvent[] = [];
    started.core.on("agents.noteTurn", (ev) => events.push(ev));
    try {
      const coast = await started.core.createLibraryGroup({ name: "Coast", description: "" });
      const ice = await started.core.createLibraryGroup({ name: "Ice", description: "" });
      const sources = await createSourceFolder();
      await addDoc(
        started.core,
        await writeSourceFile(sources, "Tides.txt", "Spring tides happen twice a month."),
        coast.id,
      );
      await addDoc(
        started.core,
        await writeSourceFile(sources, "Glaciers.txt", "Alpine glaciers retreat fastest in July."),
        ice.id,
      );
      const SPRING = "Spring tides happen twice a month.";
      const ALPINE = "Alpine glaciers retreat fastest.";
      const created = await started.core.createMind({ title: "Field note", folderId: coast.id });
      const client = await connectToMind(started.core, created.id);
      writeMind(client, [note(SPRING), note(ALPINE)]);
      await client.settled();
      const ids = client.blocks
        .toArray()
        .map((each) => (each instanceof Y.XmlElement ? String(each.getAttribute("id") ?? "") : ""))
        .filter(Boolean);
      const [b0, b1] = ids;
      if (!b0 || !b1) throw new Error("Missing block ids");

      await started.core.setOwnAiProgram("antigravity", true);
      await started.core.chooseNoteMode(created.id, null, "auto");

      // 1. Single-sentence check WITHOUT allDocuments -> scoped to Coast (Tides only).
      const r1 = await started.core.checkSentences({
        requestId: "files-narrow-1",
        mindId: created.id,
        from: { blockId: b0, offset: 0 },
        to: { blockId: b0, offset: SPRING.length },
        action: "check-against-documents",
      });
      expect(r1).toMatchObject({ kind: "checked", checked: 1 });
      expect(seenIndices[0]).toContain("Scope: Folder “Coast”");
      expect(seenFiles[0]?.join("\n")).toContain("Tides");
      expect(seenFiles[0]?.join("\n")).not.toContain("Glaciers");

      // 2. Single-sentence "Search all Documents" -> widens library/ to include Glaciers and resolves file+quote!
      const r2 = await started.core.checkSentences({
        requestId: "files-narrow-2",
        mindId: created.id,
        from: { blockId: b1, offset: 0 },
        to: { blockId: b1, offset: ALPINE.length },
        action: "check-against-documents",
        allDocuments: true,
      });
      expect(r2).toMatchObject({ kind: "checked", checked: 1 });
      expect(seenIndices[1]).toContain(
        "Scope: All Documents (every Document and other Note shared with this program is laid out here).",
      );
      expect(seenFiles[1]?.join("\n")).toContain("Tides");
      expect(seenFiles[1]?.join("\n")).toContain("Glaciers");
      // Saved scope on the Note is untouched (still null -> defaults to Folder Coast).
      expect(mindScopeOf(client.doc)).toBeNull();

      // 3. Whole-Note checkItem with allDocuments: true on ACP also widens for that one request.
      const wholeStart = await started.core.checkItem({
        item: { kind: "note", mindId: created.id },
        again: true,
        allDocuments: true,
      });
      expect(wholeStart.kind).toBe("own-ai");
      if (wholeStart.kind === "own-ai" && wholeStart.start.kind === "started") {
        await waitTurnEnded(
          started.core,
          {
            kind: "started",
            pairing: wholeStart.start.pairing,
            conversationId: wholeStart.start.conversationId ?? "",
            turnId: wholeStart.start.turnId ?? "",
            model: null,
          },
          events,
        );
      }
      expect(seenIndices[2]).toContain(
        "Scope: All Documents (every Document and other Note shared with this program is laid out here).",
      );
      expect(seenFiles[2]?.join("\n")).toContain("Glaciers");
      expect(mindScopeOf(client.doc)).toBeNull();
      // Verify the check engine itself widened to Glaciers (not only library/), landing a supported
      // verdict citing Glaciers on the Alpine sentence (Major review finding on #4466).
      const afterWhole = await started.core.openMind(created.id);
      const checkDoc = new Y.Doc();
      Y.applyUpdate(checkDoc, afterWhole.state);
      const xml = checkDoc.getXmlFragment("blocks").toString();
      expect(xml).toContain("supported");
      expect(xml).toContain("Alpine glaciers retreat fastest");

      // 4. Subsequent normal request in the Note's box is still scoped to Folder Coast (Glaciers gone).
      const pairing = (await started.core.getAgents()).pairings.find(
        (each) => each.client === "antigravity",
      );
      if (!pairing) throw new Error("Missing antigravity pairing");
      const normalStart = await started.core.askInNote({
        mindId: created.id,
        pairingId: pairing.id,
        words: "Check scope after widened check.",
      });
      await waitTurnEnded(started.core, normalStart, events);
      expect(seenIndices[3]).toContain("Scope: Folder “Coast”");
      expect(seenFiles[3]?.join("\n")).toContain("Tides");
      expect(seenFiles[3]?.join("\n")).not.toContain("Glaciers");
    } finally {
      await started.core.close();
    }
  });

  it("clamps saved scopes across a work wall in both directions (Scope line and library/ agree, saved scope untouched) (#4392)", async () => {
    const env = await setupHarness({ conversationFiles: true });
    try {
      const sources = await createSourceFolder();
      const folderA = await env.core.createLibraryGroup({ name: "Project A", description: "" });
      const folderB = await env.core.createLibraryGroup({ name: "Project B", description: "" });
      const wall = await env.core.createLibraryGroup({
        name: "Client Wall",
        description: "",
        keepInside: true,
      });
      const wallSub = await env.core.createLibraryGroup({
        name: "Wall Sub",
        description: "",
        parentId: wall.id,
      });

      await addDoc(
        env.core,
        await writeSourceFile(sources, "Alpha.txt", "Alpha outside doc."),
        folderA.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "Beta.txt", "Beta outside doc."),
        folderB.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallRoot.txt", "Wall root doc."),
        wall.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallSubDoc.txt", "Wall sub doc."),
        wallSub.id,
      );

      const { pairing: outsidePairing } = await env.core.connectAgent({
        name: "Outside AI",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const { pairing: wallPairing } = await env.core.connectAgent({
        name: "Wall AI",
        client: "claude-code",
        folderIds: [wall.id],
      });

      // Direction 1: Note behind wall with saved outside Folder "Project B" -> INDEX.txt and library/ both use "Client Wall"; saved scope untouched.
      const walledNote = await env.core.createMind({
        title: "Moved into wall",
        folderId: wall.id,
      });
      const outsideScope = { folderIds: [folderB.id], tagIds: [], documentIds: [] };
      await updateNoteScope(env.core, walledNote.id, outsideScope);
      const walledAsk = await env.askAndRead(walledNote.id, wallPairing.id);
      expect(walledAsk.snapshot.index).toContain("Scope: Folder “Client Wall”");
      expect(walledAsk.snapshot.index).not.toContain("Project B");
      expect(walledAsk.snapshot.files.join("\n")).toContain("WallRoot");
      expect(walledAsk.snapshot.files.join("\n")).toContain("WallSubDoc");
      expect(walledAsk.snapshot.files.join("\n")).not.toContain("Beta");
      const walledOpen = await env.core.openMind(walledNote.id);
      const walledDoc = new Y.Doc();
      Y.applyUpdate(walledDoc, walledOpen.state);
      expect(mindScopeOf(walledDoc)).toEqual(outsideScope);

      // Direction 2: Outside Note (in Project A and top-level) with saved walled sub-Folder "Wall Sub" -> "Wall Sub" never appears in INDEX.txt or library/; saved scope untouched.
      const movedOutNote = await env.core.createMind({
        title: "Moved out of wall",
        folderId: folderA.id,
      });
      const walledSubScope = { folderIds: [wallSub.id], tagIds: [], documentIds: [] };
      await updateNoteScope(env.core, movedOutNote.id, walledSubScope);
      const outA = await env.askAndRead(movedOutNote.id, outsidePairing.id);
      expect(outA.snapshot.index).toContain("Scope: Folder “Project A”");
      expect(outA.snapshot.index).not.toContain("Wall Sub");
      expect(outA.snapshot.index).not.toContain("Client Wall");
      expect(outA.snapshot.files.join("\n")).toContain("Alpha");
      expect(outA.snapshot.files.join("\n")).not.toContain("WallSubDoc");
      const outOpen = await env.core.openMind(movedOutNote.id);
      const outDoc = new Y.Doc();
      Y.applyUpdate(outDoc, outOpen.state);
      expect(mindScopeOf(outDoc)).toEqual(walledSubScope);

      const topMovedOut = await env.core.createMind({ title: "Top moved out" });
      await updateNoteScope(env.core, topMovedOut.id, walledSubScope);
      const outTop = await env.askAndRead(topMovedOut.id, outsidePairing.id);
      expect(outTop.snapshot.index).toContain("Scope: All Documents");
      expect(outTop.snapshot.index).not.toContain("Wall Sub");
      expect(outTop.snapshot.files.join("\n")).toContain("Alpha");
      expect(outTop.snapshot.files.join("\n")).toContain("Beta");
      expect(outTop.snapshot.files.join("\n")).not.toContain("WallSubDoc");

      // Walled sub-Folder Note cleared with NO_SCOPE: library/ and INDEX.txt agree on Client Wall (including WallRoot, not only WallSubDoc).
      const wallSubNote = await env.core.createMind({
        title: "Sub-folder cleared note",
        folderId: wallSub.id,
      });
      await updateNoteScope(env.core, wallSubNote.id, {
        folderIds: [],
        tagIds: [],
        documentIds: [],
      });
      const clearedSub = await env.askAndRead(wallSubNote.id, wallPairing.id);
      expect(clearedSub.snapshot.index).toContain("Scope: Folder “Client Wall”");
      expect(clearedSub.snapshot.files.join("\n")).toContain("WallRoot");
      expect(clearedSub.snapshot.files.join("\n")).toContain("WallSubDoc");
    } finally {
      await env.core.close();
    }
  });

  it("keeps a lent example Note scoped to its example Documents on the files path (#4392)", async () => {
    const env = await setupHarness({ conversationFiles: true, examples: true });
    try {
      const sources = await createSourceFolder();
      const unrelated = await env.core.createLibraryGroup({ name: "Unrelated", description: "" });
      await addDoc(
        env.core,
        await writeSourceFile(sources, "Unrelated.txt", "Unrelated folder document."),
        unrelated.id,
      );
      await env.core.createMind({ title: "Unrelated note", folderId: unrelated.id });

      const examples = await env.core.createExamples();
      expect(examples.mindId).not.toBeNull();
      const exampleMindId = examples.mindId ?? "";
      await vi.waitFor(
        async () => {
          const read = await env.core.listDocuments({
            linkedFolderId: examples.linkedFolderId ?? "",
          });
          expect(read.length).toBeGreaterThan(0);
          expect(read.every((each) => each.status === "ready")).toBe(true);
        },
        { timeout: 30_000 },
      );
      const exampleDocs = await env.core.listDocuments({
        linkedFolderId: examples.linkedFolderId ?? "",
      });

      // Pairing sharing only an unrelated Folder still gets the lent example's Documents alone.
      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [unrelated.id],
      });
      const asked = await env.askAndRead(exampleMindId, pairing.id);
      expect(asked.snapshot.files.length).toBe(exampleDocs.length);
      expect(asked.snapshot.files.join("\n")).not.toContain("Unrelated");
      expect(asked.snapshot.index).not.toContain("Unrelated note");
    } finally {
      await env.core.close();
    }
  });

  // protects=Search all Documents (single-sentence checkSentences and whole-Note checkItem) inside a walled Folder or sub-Folder stays clamped to the walled Folder's exact Scope line and files in EN and zh-CN (#4392); fails_when=allDocuments drops walledFolderId clamping to NO_SCOPE (Scope: All Documents) or describeConversationScope loses isWalled (narrow widen wording instead of kept inside this Folder)
  it("keeps Search all Documents clamped to the walled Folder Scope line in EN and zh-CN (#4392)", async () => {
    const conversationsDir = await createTempDataFolder();
    const stateFile = join(await createTempDataFolder(), "conversation-files-dirs.json");
    const folderFor = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const seenIndices: string[] = [];
    const seenFiles: string[][] = [];
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      async run(request: RunRequest) {
        const dir = request.conversation
          ? await folderFor(request.conversation.key)
          : conversationsDir;
        const libraryDir = join(dir, CONVERSATION_LIBRARY_DIR);
        const indexPath = join(libraryDir, CONVERSATION_INDEX_FILE);
        const index = existsSync(indexPath) ? await readFile(indexPath, "utf8") : "";
        const files = (await listRelFiles(libraryDir)).filter((f) => f !== CONVERSATION_INDEX_FILE);
        seenIndices.push(index);
        seenFiles.push(files);
        const effectivePrompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        const match = effectivePrompt.match(
          /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
        );
        if (match?.[1]) {
          const offer = JSON.parse(match[1]) as {
            mindId: string;
            task: string;
            sentences: { n: number; text: string }[];
          };
          const rootPath = [
            ...index.matchAll(/^- (library\/[^\n|]+WallRoot[^\n|]*)/gm),
          ][0]?.[1]?.trim();
          const agent = await connectLegacyAgent(request.server);
          try {
            const raw = (await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: offer.mindId,
                task: offer.task,
                results: offer.sentences.map((s) =>
                  rootPath
                    ? {
                        n: s.n,
                        verdict: "supported",
                        cites: [
                          {
                            file: rootPath,
                            quote: "Wall root clause caps liability at ten million",
                          },
                        ],
                      }
                    : { n: s.n, verdict: "not found", explanation: "Not in scope." },
                ),
              },
            })) as { isError?: boolean; content?: { text?: string }[] };
            expect(raw.isError ?? false, raw.content?.[0]?.text).toBe(false);
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: "Done." };
      },
    };
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
      stateFile,
    });
    const started = await startAgentsCore(
      checkingModel({}),
      { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
      { modelSetUp: false },
    );
    started.core.on(
      "consent.requested",
      (req) => void started.core.respondToConsent(req.requestId, true),
    );
    const events: NoteTurnEvent[] = [];
    started.core.on("agents.noteTurn", (ev) => events.push(ev));
    try {
      const outside = await started.core.createLibraryGroup({ name: "Outside", description: "" });
      const wall = await started.core.createLibraryGroup({
        name: "Client Wall",
        description: "",
        keepInside: true,
      });
      const wallSub = await started.core.createLibraryGroup({
        name: "Wall Sub",
        description: "",
        parentId: wall.id,
      });
      const sources = await createSourceFolder();
      await addDoc(
        started.core,
        await writeSourceFile(sources, "Outside.txt", "Outside document never crosses the wall."),
        outside.id,
      );
      await addDoc(
        started.core,
        await writeSourceFile(
          sources,
          "WallRoot.txt",
          "Wall root clause caps liability at ten million.",
        ),
        wall.id,
      );
      await addDoc(
        started.core,
        await writeSourceFile(sources, "WallSubDoc.txt", "Wall sub-folder addendum."),
        wallSub.id,
      );

      const CLAIM = "Wall root clause caps liability at ten million.";
      const subNote = await started.core.createMind({
        title: "Walled sub note",
        folderId: wallSub.id,
      });
      const client = await connectToMind(started.core, subNote.id);
      writeMind(client, [note(CLAIM)]);
      setMindScope(client.doc, { folderIds: [wallSub.id], tagIds: [], documentIds: [] });
      await client.settled();
      const blockId = client.blocks
        .toArray()
        .map((each) => (each instanceof Y.XmlElement ? String(each.getAttribute("id") ?? "") : ""))
        .find(Boolean);
      if (!blockId) throw new Error("Missing block id");

      await started.core.setOwnAiProgram("antigravity", true);
      const pairing = (await started.core.getAgents()).pairings.find(
        (each) => each.client === "antigravity",
      );
      if (!pairing) throw new Error("Missing antigravity pairing");
      await started.core.updateAgent(pairing.id, { folderIds: [wall.id] });
      await started.core.chooseNoteMode(subNote.id, null, "auto");

      const EN_WALLED =
        "Scope: Folder “Client Wall” (kept inside this Folder; only its files are laid out here).";
      const ZH_WALLED =
        "当前范围：文件夹“Client Wall”（仅在本文件夹内工作；这里只列出该文件夹的文件）。";

      // 1. Single-sentence "Search all Documents" in EN inside walled sub-Folder.
      const r1 = await started.core.checkSentences({
        requestId: "wall-all-en-1",
        mindId: subNote.id,
        from: { blockId, offset: 0 },
        to: { blockId, offset: CLAIM.length },
        action: "check-against-documents",
        allDocuments: true,
      });
      expect(r1).toMatchObject({ kind: "checked", checked: 1 });
      expect(seenIndices[0]).toContain(EN_WALLED);
      expect(seenIndices[0]).not.toContain("Scope: All Documents");
      expect(seenIndices[0]).not.toContain("the User can widen the scope");
      expect(seenFiles[0]?.join("\n")).toContain("WallRoot");
      expect(seenFiles[0]?.join("\n")).toContain("WallSubDoc");
      expect(seenFiles[0]?.join("\n")).not.toContain("Outside");

      // 2. Whole-Note checkItem with allDocuments: true in EN inside walled sub-Folder.
      const wholeEn = await started.core.checkItem({
        item: { kind: "note", mindId: subNote.id },
        again: true,
        allDocuments: true,
      });
      expect(wholeEn.kind).toBe("own-ai");
      if (wholeEn.kind === "own-ai" && wholeEn.start.kind === "started") {
        await waitTurnEnded(
          started.core,
          {
            kind: "started",
            pairing: wholeEn.start.pairing,
            conversationId: wholeEn.start.conversationId ?? "",
            turnId: wholeEn.start.turnId ?? "",
            model: null,
          },
          events,
        );
      }
      expect(seenIndices[1]).toContain(EN_WALLED);
      expect(seenIndices[1]).not.toContain("Scope: All Documents");
      expect(seenIndices[1]).not.toContain("the User can widen the scope");
      expect(seenFiles[1]?.join("\n")).toContain("WallRoot");
      expect(seenFiles[1]?.join("\n")).not.toContain("Outside");

      // 3. Same whole-Note checkItem with allDocuments: true in zh-CN.
      await started.core.updateSettings({ user: { language: "zh-CN" } });
      const wholeZh = await started.core.checkItem({
        item: { kind: "note", mindId: subNote.id },
        again: true,
        allDocuments: true,
      });
      expect(wholeZh.kind).toBe("own-ai");
      if (wholeZh.kind === "own-ai" && wholeZh.start.kind === "started") {
        await waitTurnEnded(
          started.core,
          {
            kind: "started",
            pairing: wholeZh.start.pairing,
            conversationId: wholeZh.start.conversationId ?? "",
            turnId: wholeZh.start.turnId ?? "",
            model: null,
          },
          events,
        );
      }
      expect(seenIndices[2]).toContain(ZH_WALLED);
      expect(seenIndices[2]).not.toContain("当前范围：全部文档");
      expect(seenIndices[2]).not.toContain("用户可在笔记输入框中扩大范围");
      expect(seenFiles[2]?.join("\n")).toContain("WallRoot");
      expect(seenFiles[2]?.join("\n")).not.toContain("Outside");
      expect(mindScopeOf(client.doc)).toEqual({
        folderIds: [wallSub.id],
        tagIds: [],
        documentIds: [],
      });
    } finally {
      await started.core.close();
    }
  });

  it("leaves getAgents().conversationFiles unset when the switch is off", async () => {
    const env = await setupHarness({ conversationFiles: false });
    try {
      expect((await env.core.getAgents()).conversationFiles).toBeUndefined();
    } finally {
      await env.core.close();
    }
  });
});
