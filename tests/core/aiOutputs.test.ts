import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { MIND_CONTENT_FIELD, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { plainDeck } from "../helpers/pptx";

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const CANVAS_HTML_V1 =
  "<!doctype html><html><body><h1>Harbour dashboard</h1><p>Version one: 212,000</p></body></html>";
const CANVAS_HTML_V2 =
  "<!doctype html><html><body><h1>Harbour dashboard (updated)</h1><p>Version two: 218,500</p></body></html>";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { text?: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as ToolResult;
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const convOf = (start: NoteRequestStart) =>
  start.kind === "started" || start.kind === "sent" ? start.conversationId : "";

const snapshotText = (bytes: Uint8Array): string => {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    return doc.getXmlFragment(MIND_CONTENT_FIELD).toString();
  } finally {
    doc.destroy();
  }
};

const tempFolders: string[] = [];

function makeRunner(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  folders: string,
): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    folder: async (key: string) => join(folders, key),
    choosesModes: () => false,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const folder = join(folders, request.conversation?.key ?? "");
      await mkdir(folder, { recursive: true });
      return act(await connectLegacyAgent(request.server), request, folder);
    },
  };
}

async function setup(act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>) {
  const folders = await realpath(await mkdtemp(join(tmpdir(), "ai-outputs-")));
  tempFolders.push(folders);
  const canvasRoot = await createTempDataFolder();
  tempFolders.push(canvasRoot);
  const canvasFiles = createCanvasFiles(join(canvasRoot, "Canvases"));
  const documents = await createSourceFolder();
  tempFolders.push(documents);
  const model = checkingModel({ [FERRY]: { verdict: "supported", quote: FERRY } }, []);
  const started = await startAgentsCore(
    model,
    {
      canvasFiles,
      ownAi: makeRunner(act, folders),
      paths: { documents },
    },
    { modelSetUp: false },
  );
  const { core } = started;
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const sources = await createSourceFolder();
  tempFolders.push(sources);
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
  ]);
  if (!report) throw new Error("Report was not added.");
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.setAgentsEnabled(true);
  const claude = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [harbour.id],
    propose: true,
  });
  const codex = await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [harbour.id],
    propose: true,
  });
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  const mind = await core.createMind({ title: "Harbour brief", folderId: harbour.id });
  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  const ended = async (count = 1) => {
    await vi.waitFor(() => {
      expect(turns.filter((event) => event.state !== "working").length).toBeGreaterThanOrEqual(
        count,
      );
    });
    return turns.filter((event) => event.state !== "working")[count - 1];
  };
  return { core, dataFolder: started.dataDir, harbour, mind, claude, codex, ended };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

afterEach(async () => {
  while (tempFolders.length > 0) {
    const dir = tempFolders.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("AI outputs list through CoreApi", () => {
  it("groups multiple turns/versions into one row per Note, Canvas, Word file and handed file, sorted newest first, with per-version snapshots", async () => {
    let createdMindId = "";
    let canvasId = "";
    let wordFileId = "";
    let handedFileId = "";
    let changedEvents = 0;
    let actError: unknown = null;
    let turnNumber = 0;

    const { core, harbour, mind, claude, codex, ended } = await setup(
      async (agent, req, folder) => {
        try {
          turnNumber += 1;
          req.progress?.({ kind: "model", model: "claude-sonnet-5-5" });
          if (turnNumber === 1) {
            const read = structured<{ version: string }>(
              await agent.callTool({
                name: "read_mind",
                arguments: { mindId: mind.id, named: true },
              }),
            );
            structured(
              await agent.callTool({
                name: "propose_changes",
                arguments: {
                  mindId: mind.id,
                  version: read.version,
                  changes: [{ paragraph: "¶0+", text: "Brief opening line." }],
                },
              }),
            );
            const created = structured<{ mindId: string }>(
              await agent.callTool({
                name: "create_mind",
                arguments: {
                  title: "Ferry summary",
                  markdown: `# Ferry summary\n\nFirst turn draft: ${FERRY}`,
                  folderId: harbour.id,
                },
              }),
            );
            createdMindId = created.mindId;

            const published = structured<{ canvasId: string }>(
              await agent.callTool({
                name: "publish_canvas",
                arguments: {
                  title: "Harbour dashboard",
                  html: CANVAS_HTML_V1,
                  folderId: harbour.id,
                },
              }),
            );
            canvasId = published.canvasId;

            const saved = structured<{ fileId: string }>(
              await agent.callTool({
                name: "save_as_word",
                arguments: { mindId: createdMindId },
              }),
            );
            wordFileId = saved.fileId;

            const deckPath = join(folder, "Board deck.pptx");
            await writeFile(deckPath, plainDeck([{ title: "Board deck v1" }, { lines: [FERRY] }]));
            const handed = structured<{ fileId: string }>(
              await agent.callTool({
                name: "hand_over_file",
                arguments: { path: deckPath },
              }),
            );
            handedFileId = handed.fileId;
            return {
              kind: "finished",
              reply: "Updated your brief and made the summary, page, Word file and deck.",
            };
          }

          if (turnNumber === 2) {
            const readCreated = structured<{ version: string }>(
              await agent.callTool({
                name: "read_mind",
                arguments: { mindId: createdMindId, named: true },
              }),
            );
            structured(
              await agent.callTool({
                name: "propose_changes",
                arguments: {
                  mindId: createdMindId,
                  version: readCreated.version,
                  changes: [
                    { paragraph: "¶1+", text: "Second turn note: morning freight delays." },
                  ],
                },
              }),
            );
            structured(
              await agent.callTool({
                name: "update_canvas",
                arguments: {
                  canvasId,
                  version: 1,
                  title: "Harbour dashboard v2",
                  html: CANVAS_HTML_V2,
                },
              }),
            );
            const deckPath = join(folder, "Board deck.pptx");
            await writeFile(
              deckPath,
              plainDeck([
                { title: "Board deck v2" },
                { lines: [FERRY, "Morning freight vans add 15 minutes on weekdays."] },
                { lines: ["Third slide with extra detail for a larger version 2 file size."] },
              ]),
            );
            structured(
              await agent.callTool({
                name: "hand_over_file",
                arguments: { path: deckPath },
              }),
            );
            return {
              kind: "finished",
              reply: "Added the morning delay note and updated the page and deck to version 2.",
            };
          }

          // Turn 3 edits Ferry summary a third time.
          const readCreated = structured<{ version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: createdMindId, named: true },
            }),
          );
          structured(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: createdMindId,
                version: readCreated.version,
                changes: [{ paragraph: "¶2+", text: "Third turn note: pier two opens in May." }],
              },
            }),
          );
          return { kind: "finished", reply: "Added the pier two opening date." };
        } catch (error) {
          actError = error;
          throw error;
        }
      },
    );

    core.on("aiOutputs.changed", () => {
      changedEvents += 1;
    });

    expect(await core.listAiOutputs()).toEqual([]);

    // Turn 1
    const start1 = await core.askInNote({
      mindId: mind.id,
      words: "Prepare the harbour package",
      pairingId: claude.pairing.id,
    });
    const conversationId = convOf(start1);
    expect(conversationId).not.toBe("");
    const turn1 = await ended(1);
    if (actError) throw actError;
    expect(turn1?.state).toBe("landed");

    // Turn 2 (edits Note again, updates Canvas to v2, updates handed deck to v2)
    await core.askInNote({
      mindId: mind.id,
      words: "Add morning freight delays and refresh the page and deck",
      conversationId,
      pairingId: claude.pairing.id,
    });
    const turn2 = await ended(2);
    if (actError) throw actError;
    expect(turn2?.state).toBe("landed");

    // Turn 3 (edits the same Note a third time)
    await core.askInNote({
      mindId: mind.id,
      words: "Add the pier two opening date",
      conversationId,
      pairingId: claude.pairing.id,
    });
    const turn3 = await ended(3);
    if (actError) throw actError;
    expect(turn3?.state).toBe("landed");
    expect(changedEvents).toBeGreaterThan(0);

    // Codex publishes a Canvas outside a Note conversation, then publishes version 2 of it.
    const codexAgent = await connectLegacyAgent(codex.launch);
    const codexCanvas = structured<{ canvasId: string }>(
      await codexAgent.callTool({
        name: "publish_canvas",
        arguments: {
          title: "Codex chart",
          html: "<!doctype html><html><body><p>Codex v1</p></body></html>",
          folderId: harbour.id,
        },
      }),
    );
    structured(
      await codexAgent.callTool({
        name: "update_canvas",
        arguments: {
          canvasId: codexCanvas.canvasId,
          version: 1,
          title: "Codex chart v2",
          html: "<!doctype html><html><body><p>Codex v2</p></body></html>",
        },
      }),
    );

    const listed = await core.listAiOutputs();

    // One row per thing (NOT 3 rows for Ferry summary, NOT 2 rows per Canvas or deck!).
    expect(
      listed.filter((item) => item.kind === "note" && item.note?.mindId === createdMindId),
    ).toHaveLength(1);
    expect(
      listed.filter((item) => item.kind === "canvas" && item.canvas?.canvasId === canvasId),
    ).toHaveLength(1);
    expect(
      listed.filter(
        (item) => item.kind === "canvas" && item.canvas?.canvasId === codexCanvas.canvasId,
      ),
    ).toHaveLength(1);
    expect(
      listed.filter((item) => item.kind === "file" && item.file?.fileId === handedFileId),
    ).toHaveLength(1);

    const editedNote = listed.find((item) => item.kind === "note" && item.note?.mindId === mind.id);
    const madeNote = listed.find(
      (item) => item.kind === "note" && item.note?.mindId === createdMindId,
    );
    const claudeCanvasRow = listed.find(
      (item) => item.kind === "canvas" && item.canvas?.canvasId === canvasId,
    );
    const codexCanvasRow = listed.find(
      (item) => item.kind === "canvas" && item.canvas?.canvasId === codexCanvas.canvasId,
    );
    const wordRow = listed.find((item) => item.kind === "word" && item.file?.fileId === wordFileId);
    const handedRow = listed.find(
      (item) => item.kind === "file" && item.file?.fileId === handedFileId,
    );

    // Note changed by 3 turns -> 1 row with 3 versions, each with its own read-only snapshot.
    expect(madeNote?.versions).toHaveLength(3);
    expect(madeNote?.versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(madeNote?.versions.map((v) => v.turnId)).toEqual([
      turn1?.turnId,
      turn2?.turnId,
      turn3?.turnId,
    ]);
    expect(madeNote?.createdAt).toBe(madeNote?.versions[2]?.createdAt);
    expect(madeNote?.note?.firstBlockId).toBeTruthy();
    expect(editedNote?.versions).toHaveLength(1);

    const snap1 = await core.readAiOutputNoteSnapshot(madeNote?.versions[0]?.id ?? "");
    const snap2 = await core.readAiOutputNoteSnapshot(madeNote?.versions[1]?.id ?? "");
    const snap3 = await core.readAiOutputNoteSnapshot(madeNote?.versions[2]?.id ?? "");
    expect(snap1).not.toBeNull();
    expect(snap2).not.toBeNull();
    expect(snap3).not.toBeNull();
    const text1 = snap1 ? snapshotText(snap1) : "";
    const text2 = snap2 ? snapshotText(snap2) : "";
    const text3 = snap3 ? snapshotText(snap3) : "";
    expect(text1).toContain("First turn draft");
    expect(text1).not.toContain("Second turn note");
    expect(text2).toContain("Second turn note");
    expect(text2).not.toContain("Third turn note");
    expect(text3).toContain("Third turn note");

    // Canvas published + updated -> 1 row with 2 versions from canvas_versions.
    expect(claudeCanvasRow?.versions).toHaveLength(2);
    expect(claudeCanvasRow?.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(claudeCanvasRow?.versions[0]).toMatchObject({
      name: "Harbour dashboard",
      turnId: turn1?.turnId,
      canvas: { canvasId, versionNumber: 1 },
    });
    expect(claudeCanvasRow?.versions[1]).toMatchObject({
      name: "Harbour dashboard v2",
      turnId: turn2?.turnId,
      canvas: { canvasId, versionNumber: 2 },
    });

    expect(codexCanvasRow?.versions).toHaveLength(2);
    expect(codexCanvasRow?.program).toBe("Codex");
    expect(codexCanvasRow?.conversation).toBeNull();

    // Handed deck updated -> 1 row with 2 versions from agent_file_versions with distinct sizes.
    expect(handedRow?.versions).toHaveLength(2);
    expect(handedRow?.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(handedRow?.versions[0]?.file?.size).toBeGreaterThan(0);
    expect(handedRow?.versions[1]?.file?.size).toBeGreaterThan(0);
    expect(handedRow?.versions[1]?.file?.size).not.toBe(handedRow?.versions[0]?.file?.size);
    expect(handedRow?.file?.mindId).toBeTruthy();
    expect(handedRow?.file?.needsCheck).toBe(true);

    // List sorts newest last change first.
    for (let i = 1; i < listed.length; i += 1) {
      const prev = listed[i - 1];
      const curr = listed[i];
      if (prev && curr) expect(prev.createdAt >= curr.createdAt).toBe(true);
    }

    expect(wordRow?.versions).toHaveLength(1);
    expect(wordRow?.file?.mindId).toBeTruthy();
    expect(wordRow?.file?.needsCheck).toBe(true);

    // Renaming a Note after turn 3 updates its list row name, while version 3 of 3 keeps its saved title.
    await core.renameMind(createdMindId, "Ferry executive summary");
    const afterRename = await core.listAiOutputs();
    const renamedNote = afterRename.find(
      (item) => item.kind === "note" && item.note?.mindId === createdMindId,
    );
    expect(renamedNote?.name).toBe("Ferry executive summary");
    expect(renamedNote?.versions).toHaveLength(3);
    expect(renamedNote?.versions[2]?.name).toBe("Ferry summary");

    // Deleting a Note keeps its row with deleted: true and hides its snapshot until restored.
    const madeV1Id = madeNote?.versions[0]?.id ?? "";
    await core.deleteMind(createdMindId);
    const afterDelete = await core.listAiOutputs();
    expect(
      afterDelete.find((item) => item.kind === "note" && item.note?.mindId === createdMindId),
    ).toMatchObject({
      kind: "note",
      name: "Ferry summary",
      deleted: true,
    });
    expect(await core.readAiOutputNoteSnapshot(madeV1Id)).toBeNull();

    await core.restore([{ kind: "mind", id: createdMindId }]);
    const afterRestore = await core.listAiOutputs();
    expect(
      afterRestore.find((item) => item.kind === "note" && item.note?.mindId === createdMindId),
    ).toMatchObject({
      name: "Ferry executive summary",
      deleted: false,
    });
    expect(await core.readAiOutputNoteSnapshot(madeV1Id)).not.toBeNull();

    // Permanently deleting a Note scrubs its stored snapshot BLOBs even while its conversation remains.
    await core.deleteMind(createdMindId);
    await core.deletePermanently([{ kind: "mind", id: createdMindId }]);
    const afterPurge = await core.listAiOutputs();
    const purgedNote = afterPurge.find(
      (item) => item.kind === "note" && item.note?.mindId === createdMindId,
    );
    expect(purgedNote?.deleted).toBe(true);
    expect(purgedNote?.versions.every((v) => v.note?.hasSnapshot === false)).toBe(true);
    expect(await core.readAiOutputNoteSnapshot(madeV1Id)).toBeNull();

    // Deleting the conversation removes its Note rows and detaches conversation links from Canvas/files.
    await core.deleteNoteConversation(conversationId);
    const afterConvDelete = await core.listAiOutputs();
    expect(afterConvDelete.filter((item) => item.kind === "note")).toEqual([]);
    expect(
      afterConvDelete.find((item) => item.kind === "canvas" && item.canvas?.canvasId === canvasId)
        ?.conversation,
    ).toBeNull();
    expect(
      afterConvDelete.find((item) => item.kind === "word" && item.file?.fileId === wordFileId)
        ?.conversation,
    ).toBeNull();
  }, 60_000);

  // protects=listAiOutputs indexes every Note recorded in own_ai_turns.note_changes (including a separate Note created by an older #4084 turn with changed_count = 0, another Note with waiting proposals, and a restored-draft zero-net entry), and new turns record every Note in noteChanges in ai_outputs; fails_when=older #4084 created/other Notes or restored-draft Note cards are missing from listAiOutputs so their Preview has nothing to open
  it("indexes every Note recorded in saved own_ai_turns.note_changes including separate created Notes", async () => {
    let actError: unknown = null;
    const { core, dataFolder, harbour, mind, claude, ended } = await setup(async (agent) => {
      try {
        const read1 = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: read1.version,
              changes: [{ paragraph: "¶0+", text: "Temporary draft paragraph." }],
            },
          }),
        );
        const read2 = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: mind.id, named: true } }),
        );
        structured(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mind.id,
              version: read2.version,
              changes: [{ paragraph: "¶1", remove: true }],
            },
          }),
        );
        return { kind: "finished", reply: "Restored the draft to empty." };
      } catch (error) {
        actError = error;
        throw error;
      }
    });

    const createdMind = await core.createMind({
      title: "Ferry delays brief",
      folderId: harbour.id,
    });
    const waitingMind = await core.createMind({
      title: "Timetable draft",
      folderId: harbour.id,
    });

    // Run a live turn that edits `mind` and removes what it added (0 net change) -> still indexed.
    const started = await core.askInNote({
      mindId: mind.id,
      words: "Try a draft and restore it",
      pairingId: claude.pairing.id,
    });
    const conversationId = convOf(started);
    const landed = await ended(1);
    if (actError) throw actError;
    expect(landed?.state).toBe("landed");

    const afterLive = await core.listAiOutputs();
    const ownItem = afterLive.find((item) => item.id === `note:${mind.id}`);
    expect(ownItem).toBeDefined();
    expect(ownItem?.versions.some((v) => v.turnId === landed?.turnId && v.note?.hasSnapshot)).toBe(
      true,
    );

    // Simulate an older #4084 turn saved in own_ai_turns.note_changes before ai_outputs existed:
    // changed_count is 0, but note_changes records a separate created Note and another waiting Note.
    const { DATABASE_FILE } = await import("../../src/core");
    const { openDatabase } = await import("../../src/core/storage");
    const db = openDatabase(join(dataFolder, DATABASE_FILE));
    try {
      const at = "2026-12-01T10:00:00.000Z";
      db.run(
        `INSERT INTO own_ai_turns
          (id, conversation_id, mind_id, mind_title, request, selection, reply, outcome,
           changed_count, note_changes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', ?, 'landed', 0, ?, ?, ?)`,
        [
          "legacy-4084-turn",
          conversationId,
          mind.id,
          "Harbour brief",
          "Create a delays brief and propose a timetable update",
          "Created Ferry delays brief and left two changes waiting in Timetable draft.",
          JSON.stringify([
            {
              mindId: createdMind.id,
              title: "Ferry delays brief",
              created: true,
              changed: 0,
              added: 0,
              removed: 0,
              tablesAdded: 0,
              tablesRemoved: 0,
              waiting: 0,
              requests: [],
              blockIds: [],
            },
            {
              mindId: waitingMind.id,
              title: "Timetable draft",
              changed: 0,
              added: 0,
              removed: 0,
              tablesAdded: 0,
              tablesRemoved: 0,
              waiting: 2,
              requests: ["req-legacy-wait"],
              blockIds: ["blk-legacy-1"],
            },
          ]),
          at,
          at,
        ],
      );
    } finally {
      db.close();
    }

    const listed = await core.listAiOutputs();
    const legacyCreated = listed.find((item) => item.id === `note:${createdMind.id}`);
    const legacyWaiting = listed.find((item) => item.id === `note:${waitingMind.id}`);
    expect(legacyCreated).toMatchObject({
      id: `note:${createdMind.id}`,
      kind: "note",
      name: "Ferry delays brief",
      deleted: false,
      note: {
        mindId: createdMind.id,
        turnId: "legacy-4084-turn",
        created: true,
        hasSnapshot: false,
      },
    });
    expect(legacyWaiting).toMatchObject({
      id: `note:${waitingMind.id}`,
      kind: "note",
      name: "Timetable draft",
      deleted: false,
      note: {
        mindId: waitingMind.id,
        turnId: "legacy-4084-turn",
        waitingCount: 2,
        firstBlockId: "blk-legacy-1",
        requests: ["req-legacy-wait"],
        hasSnapshot: false,
      },
    });
  }, 60_000);
});
