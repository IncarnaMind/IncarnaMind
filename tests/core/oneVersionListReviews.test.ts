import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { hashBytes } from "../../src/core/documents/files";
import { openDatabase } from "../../src/core/storage";
import { withNoteCheckpoints } from "../../src/core/versions/wire";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore, tickingClock } from "../helpers/core";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { xlsxOf } from "../helpers/office";
import { pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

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

const plainDeckBytes = () =>
  new Uint8Array(
    pptxOf({
      slides: [
        {
          shapes: sp({
            id: 3,
            name: "Body",
            spPr: xfrm(914400, 914400, 4572000, 914400),
            body: txBody(
              '<a:p><a:r><a:rPr lang="en-GB"/><a:t>Revenue grew 11 percent</a:t></a:r></a:p>',
            ),
          }),
        },
      ],
      parts: [
        {
          name: "_rels/.rels",
          data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
        },
      ],
    }),
  );

describe("PR #4189 review findings: provenance resilience, atomic handed restore, handed Note isolation", () => {
  const closers: (() => Promise<void> | void)[] = [];

  beforeAll(async () => {
    await buildAgentShim();
  });

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()?.();
    }
    vi.restoreAllMocks();
  });

  test("deck edit and deck putBack still return saved result and Undo IDs if deck_version_actors insert fails", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T14:00:00.000Z") });
    closers.push(() => core.close());

    const deckPath = join(sources, "Resilient.pptx");
    const originalBytes = plainDeckBytes();
    await writeFile(deckPath, originalBytes);
    const [doc] = await addAndProcess(core, [deckPath]);
    if (!doc) throw new Error("Deck was not added.");

    // Force every INSERT into deck_version_actors to fail via a SQLite trigger.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.exec(`
        CREATE TRIGGER fail_deck_actor_insert
        BEFORE INSERT ON deck_version_actors
        BEGIN
          SELECT RAISE(ABORT, 'simulated deck_version_actors failure');
        END;
      `);
    } finally {
      db.close();
    }

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // 1. Hand edit succeeds and returns saved result even though provenance insert failed.
    const editResult = await core.editDeck({
      documentId: doc.id,
      sittingId: null,
      shown: doc.contentHash,
      viewer: "test-viewer",
      edits: [
        {
          kind: "text",
          slide: 1,
          shape: "3",
          paragraphs: [
            {
              source: 0,
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Revenue grew 22 percent" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");

    // 2. Putting back the original version also returns Undo IDs even though provenance insert failed.
    const list = await core.listVersions({ kind: "document", id: doc.id });
    const v1 = list.versions.find((v) => v.number === 1);
    if (!v1) throw new Error("Missing original deck version.");
    const restored = await core.putBackVersion({ kind: "document", id: doc.id }, v1.id);
    expect(restored.beforeVersionId).toMatch(/^kept:/);
    expect(restored.restoredVersionId).toBe(v1.id);
    expect(hashBytes(readFileSync(deckPath))).toBe(hashBytes(originalBytes));
    errorSpy.mockRestore();
  });

  test("handed file putBack rolls back agent_file_versions atomically when restored_from update fails", async () => {
    const canvasRoot = await createTempDataFolder();
    const sources = await createSourceFolder();
    const outputFolder = await createSourceFolder();
    const started = await startAgentsCore(checkingModel({}, []), {
      canvasFiles: createCanvasFiles(join(canvasRoot, "Canvases")),
      paths: { documents: outputFolder },
    });
    closers.push(() => started.core.close());
    const { core, dataDir } = started;

    const folder = await core.createLibraryGroup({ name: "Atomic", description: "" });
    await core.setAgentsEnabled(true);
    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const agent = await connectLegacyAgent(connected.launch);

    const wbPath = join(sources, "atomic.xlsx");
    const wb1 = xlsxOf([{ name: "S1", rows: [["Val"], [100]] }]);
    const wb2 = xlsxOf([{ name: "S1", rows: [["Val"], [200]] }]);
    await writeFile(wbPath, wb1);
    structured(
      await agent.callTool({
        name: "hand_over_file",
        arguments: { path: wbPath, folderId: folder.id },
      }),
    );
    await writeFile(wbPath, wb2);
    structured(
      await agent.callTool({
        name: "hand_over_file",
        arguments: { path: wbPath, folderId: folder.id },
      }),
    );

    const wbDoc = (await core.listDocuments()).find((d) => d.kind === "xlsx");
    if (!wbDoc) throw new Error("Handed workbook not found.");

    // Force UPDATE agent_file_versions SET restored_from to fail.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.exec(`
        CREATE TRIGGER fail_handed_restored_from
        BEFORE UPDATE OF restored_from ON agent_file_versions
        BEGIN
          SELECT RAISE(ABORT, 'simulated restored_from failure');
        END;
      `);
    } finally {
      db.close();
    }

    await expect(core.putBackVersion({ kind: "document", id: wbDoc.id }, "v1")).rejects.toThrow();

    // Version row v3 must NOT have been left behind, and live copy must still hold v2 bytes.
    const after = await core.listVersions({ kind: "document", id: wbDoc.id });
    expect(after.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(hashBytes(readFileSync(wbDoc.path))).toBe(hashBytes(wb2));
  });

  test("withNoteCheckpoints skips live-Note checkpoint when staged changes are still waiting", () => {
    const innerRecord = vi.fn();
    const saveAiCheckpoint = vi.fn();
    const wrapped = withNoteCheckpoints(
      {
        recordNoteOutput: innerRecord as (input: {
          mindId: string;
          agent: string;
          pairingId: string;
          conversationId: string;
          turnId: string;
          waitingCount?: number;
        }) => void,
      },
      saveAiCheckpoint,
    );

    wrapped.recordNoteOutput({
      mindId: "mind-1",
      agent: "Claude Code",
      pairingId: "pair-1",
      conversationId: "conv-1",
      turnId: "turn-staged",
      waitingCount: 2,
    });
    expect(innerRecord).toHaveBeenCalledTimes(1);
    expect(saveAiCheckpoint).not.toHaveBeenCalled();

    wrapped.recordNoteOutput({
      mindId: "mind-1",
      agent: "Claude Code",
      pairingId: "pair-1",
      conversationId: "conv-1",
      turnId: "turn-landed",
      waitingCount: 0,
    });
    expect(saveAiCheckpoint).toHaveBeenCalledTimes(1);
  });

  test("handed Note omits rows without mindId and putBack changes the Note without overwriting its Document", async () => {
    const canvasRoot = await createTempDataFolder();
    const sources = await createSourceFolder();
    const outputFolder = await createSourceFolder();
    const started = await startAgentsCore(checkingModel({}, []), {
      canvasFiles: createCanvasFiles(join(canvasRoot, "Canvases")),
      paths: { documents: outputFolder },
    });
    closers.push(() => started.core.close());
    const { core, dataDir } = started;

    const folder = await core.createLibraryGroup({ name: "HandedNotes", description: "" });
    await core.setAgentsEnabled(true);
    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const agent = await connectLegacyAgent(connected.launch);

    const wbPath = join(sources, "notes.xlsx");
    const wb1 = xlsxOf([{ name: "S1", rows: [["Val"], [111]] }]);
    const wb2 = xlsxOf([{ name: "S1", rows: [["Val"], [222]] }]);
    await writeFile(wbPath, wb1);
    const hand1 = structured<{ fileId: string }>(
      await agent.callTool({
        name: "hand_over_file",
        arguments: { path: wbPath, folderId: folder.id },
      }),
    );
    await writeFile(wbPath, wb2);
    structured(
      await agent.callTool({
        name: "hand_over_file",
        arguments: { path: wbPath, folderId: folder.id },
      }),
    );

    const wbDoc = (await core.listDocuments()).find((d) => d.kind === "xlsx");
    if (!wbDoc) throw new Error("Handed workbook not found.");

    // Create two legacy check Notes and attach them to v1 and v2; also create v3 with mind_id = NULL via doc putBack.
    const noteV1 = await core.createMind({ title: "Check v1" });
    const clientV1 = await connectToMind(core, noteV1.id);
    writeMind(clientV1, [note("Check note for version one.")]);
    await clientV1.settled();

    const noteV2 = await core.createMind({ title: "Check v2" });
    const clientV2 = await connectToMind(core, noteV2.id);
    writeMind(clientV2, [note("Check note for version two.")]);
    await clientV2.settled();

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run("UPDATE agent_file_versions SET mind_id = ? WHERE file_id = ? AND number = 1", [
        noteV1.id,
        hand1.fileId,
      ]);
      db.run("UPDATE agent_file_versions SET mind_id = ? WHERE file_id = ? AND number = 2", [
        noteV2.id,
        hand1.fileId,
      ]);
    } finally {
      db.close();
    }

    // Restoring the Document creates v3 with mind_id = NULL.
    await core.putBackVersion({ kind: "document", id: wbDoc.id }, "v1");
    const docBytesBeforeNoteRestore = readFileSync(wbDoc.path);

    // 1. Listing versions on noteV2 must NOT include v3 (mind_id = NULL) which cannot open.
    const noteList = await core.listVersions({ kind: "mind", id: noteV2.id });
    expect(noteList.versions.map((v) => v.number)).toEqual([2, 1]);

    // 2. Putting back v1 from noteV2 must change noteV2's text to v1's Note WITHOUT changing wbDoc.path or adding a file version.
    const docVersionsBefore = (await core.listVersions({ kind: "document", id: wbDoc.id })).versions
      .length;
    const putBack = await core.putBackVersion({ kind: "mind", id: noteV2.id }, "v1");
    expect(readMind(clientV2).textContent).toContain("Check note for version one.");
    expect(hashBytes(readFileSync(wbDoc.path))).toBe(hashBytes(docBytesBeforeNoteRestore));
    expect((await core.listVersions({ kind: "document", id: wbDoc.id })).versions).toHaveLength(
      docVersionsBefore,
    );

    // 3. Undoing that Note put-back restores v2's Note content.
    await core.putBackVersion({ kind: "mind", id: noteV2.id }, putBack.beforeVersionId);
    expect(readMind(clientV2).textContent).toContain("Check note for version two.");
  });
});
