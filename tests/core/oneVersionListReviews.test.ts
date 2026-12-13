import { existsSync, readFileSync } from "node:fs";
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
    if (editResult.kind !== "saved") throw new Error("Expected saved deck edit.");
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(editResult.contentHash);
    });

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

    // Version row v3 and its copied file must NOT have been left behind, and live copy must still hold v2 bytes.
    const after = await core.listVersions({ kind: "document", id: wbDoc.id });
    expect(after.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(hashBytes(readFileSync(wbDoc.path))).toBe(hashBytes(wb2));
    const dbCheck = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const fileRow = dbCheck.get<{ id: string }>(
        "SELECT id FROM agent_files WHERE document_id = ? AND deleted_at IS NULL",
        [wbDoc.id],
      );
      expect(fileRow?.id).toBeTruthy();
      if (fileRow) {
        expect(existsSync(join(dataDir, "Handed files", fileRow.id, "v3"))).toBe(false);
      }
    } finally {
      dbCheck.close();
    }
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

  test("deck Undo refuses to overwrite external file changes when expectedHash no longer matches", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T15:00:00.000Z") });
    closers.push(() => core.close());

    const deckPath = join(sources, "GuardedUndo.pptx");
    const originalBytes = plainDeckBytes();
    await writeFile(deckPath, originalBytes);
    const [doc] = await addAndProcess(core, [deckPath]);
    if (!doc) throw new Error("Deck was not added.");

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
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Revenue grew 19 percent" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");
    if (editResult.kind !== "saved") throw new Error("Expected saved deck edit.");
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(editResult.contentHash);
    });

    const list = await core.listVersions({ kind: "document", id: doc.id });
    const v1 = list.versions.find((v) => v.number === 1);
    if (!v1) throw new Error("Missing original deck version.");
    const restored = await core.putBackVersion({ kind: "document", id: doc.id }, v1.id);
    expect(restored.contentHash).toBe(hashBytes(originalBytes));

    // Simulate PowerPoint editing the file externally after put-back.
    const externalBytes = new Uint8Array(
      pptxOf({
        slides: [
          {
            shapes: sp({
              id: 3,
              name: "Body",
              spPr: xfrm(914400, 914400, 4572000, 914400),
              body: txBody(
                '<a:p><a:r><a:rPr lang="en-GB"/><a:t>Saved in PowerPoint externally</a:t></a:r></a:p>',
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
    await writeFile(deckPath, externalBytes);

    await expect(
      core.putBackVersion({ kind: "document", id: doc.id }, restored.beforeVersionId, {
        expectedHash: restored.contentHash,
      }),
    ).rejects.toThrow();
    expect(hashBytes(readFileSync(deckPath))).toBe(hashBytes(externalBytes));
  });

  test("linked-folder handed deck routes version list and putBack through deck_kept", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T16:00:00.000Z") });
    closers.push(() => core.close());

    const deckPath = join(sources, "LinkedHanded.pptx");
    const originalBytes = plainDeckBytes();
    await writeFile(deckPath, originalBytes);
    const [doc] = await addAndProcess(core, [deckPath]);
    if (!doc) throw new Error("Deck was not added.");

    // Simulate an agent hand-over record linked to a user-owned deck outside dataDir.
    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const at = "2026-12-06T16:01:00.000Z";
      db.run(
        `INSERT INTO agent_files (id, pairing_id, agent, title, path, kind, document_id, created_at, updated_at)
         VALUES ('af-linked', ?, 'Claude Code', 'LinkedHanded', ?, 'pptx', ?, ?, ?)`,
        [connected.pairing.id, deckPath, doc.id, at, at],
      );
      db.run(
        `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
         VALUES ('afv-linked-1', 'af-linked', 1, ?, ?, 'Handed files/af-linked/v1/LinkedHanded.pptx', 'Claude Code', ?, ?)`,
        [doc.contentHash, originalBytes.byteLength, at, at],
      );
    } finally {
      db.close();
    }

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
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Edited linked deck" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");
    if (editResult.kind !== "saved") throw new Error("Expected saved deck edit.");
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(editResult.contentHash);
    });

    const list = await core.listVersions({ kind: "document", id: doc.id });
    expect(list.storeKind).toBe("deck");
    expect(list.readOnlyHistory).toBe(false);
    expect(list.versions).toHaveLength(2);

    const v1 = list.versions.find((v) => v.number === 1);
    if (!v1) throw new Error("Missing kept version.");
    await core.putBackVersion({ kind: "document", id: doc.id }, v1.id);
    expect(hashBytes(readFileSync(deckPath))).toBe(hashBytes(originalBytes));
  });

  test("linked-folder handed deck keeps handed versions before and alongside deck_kept edits", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T16:30:00.000Z") });
    closers.push(() => core.close());

    const deckPath = join(sources, "LinkedHandedTwo.pptx");
    const v1Bytes = plainDeckBytes();
    const v2Bytes = new Uint8Array(
      pptxOf({
        slides: [
          {
            shapes: sp({
              id: 3,
              name: "Body",
              spPr: xfrm(914400, 914400, 4572000, 914400),
              body: txBody(
                '<a:p><a:r><a:rPr lang="en-GB"/><a:t>Second hand-over bytes</a:t></a:r></a:p>',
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
    await writeFile(deckPath, v2Bytes);
    const [doc] = await addAndProcess(core, [deckPath]);
    if (!doc) throw new Error("Deck was not added.");

    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const v1Rel = "Handed files/af-linked2/v1/LinkedHandedTwo.pptx";
    const v2Rel = "Handed files/af-linked2/v2/LinkedHandedTwo.pptx";
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dataDir, "Handed files/af-linked2/v1"), { recursive: true });
    await mkdir(join(dataDir, "Handed files/af-linked2/v2"), { recursive: true });
    await writeFile(join(dataDir, v1Rel), v1Bytes);
    await writeFile(join(dataDir, v2Rel), v2Bytes);

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const at1 = "2026-12-06T16:28:00.000Z";
      const at2 = "2026-12-06T16:29:00.000Z";
      db.run(
        `INSERT INTO agent_files (id, pairing_id, agent, title, path, kind, document_id, created_at, updated_at)
         VALUES ('af-linked2', ?, 'Claude Code', 'LinkedHandedTwo', ?, 'pptx', ?, ?, ?)`,
        [connected.pairing.id, deckPath, doc.id, at1, at2],
      );
      db.run(
        `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
         VALUES ('afv-linked2-1', 'af-linked2', 1, ?, ?, ?, 'Claude Code', ?, ?)`,
        [hashBytes(v1Bytes), v1Bytes.byteLength, v1Rel, at1, at1],
      );
      db.run(
        `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
         VALUES ('afv-linked2-2', 'af-linked2', 2, ?, ?, ?, 'Claude Code', ?, ?)`,
        [hashBytes(v2Bytes), v2Bytes.byteLength, v2Rel, at2, at2],
      );
    } finally {
      db.close();
    }

    // 1. Before any hand edit, both handed versions are listed and v1 is readable.
    const beforeEdit = await core.listVersions({ kind: "document", id: doc.id });
    expect(beforeEdit.versions.map((v) => v.id)).toEqual(["v2", "v1"]);
    const readV1Before = await core.readVersionContent({ kind: "document", id: doc.id }, "v1");
    expect(readV1Before.kind).toBe("file");
    if (readV1Before.kind === "file") {
      expect(hashBytes(readV1Before.bytes)).toBe(hashBytes(v1Bytes));
    }

    // 2. After a hand edit (saving v2 into deck_kept), list shows current (v3), kept v2 (put-backable), and handed v1 (readable), with no duplicate v2.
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
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Third version by hand" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");
    if (editResult.kind !== "saved") throw new Error("Expected saved deck edit.");
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(editResult.contentHash);
    });

    const afterEdit = await core.listVersions({ kind: "document", id: doc.id });
    expect(afterEdit.storeKind).toBe("deck");
    expect(afterEdit.versions.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(afterEdit.versions[0]?.id).toBe("current");
    expect(afterEdit.versions[1]?.id).toMatch(/^kept:/);
    expect(afterEdit.versions[1]?.canPutBack).toBe(true);
    expect(afterEdit.versions[2]?.id).toBe("v1");
    expect(afterEdit.versions[2]?.canPutBack).toBe(false);

    // Reading v1 still returns v1Bytes even after deck_kept exists.
    const readV1After = await core.readVersionContent({ kind: "document", id: doc.id }, "v1");
    expect(readV1After.kind).toBe("file");
    if (readV1After.kind === "file") {
      expect(hashBytes(readV1After.bytes)).toBe(hashBytes(v1Bytes));
    }
  });

  test("putting back a conversation-linked ai: output does not leak the prompt after conversation deletion", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T17:00:00.000Z") });
    closers.push(() => core.close());

    const mind = await core.createMind({ title: "Private memo" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Base memo.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("AI confidential edit.")]);
    await client.settled();
    const snapCp = await core.saveCheckpoint(mind.id, "accept");

    writeMind(client, [note("Later edit.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const snapBytes =
        db.get<{ data: Uint8Array }>("SELECT data FROM mind_checkpoints WHERE id = ?", [snapCp.id])
          ?.data ?? new Uint8Array();
      db.run("DELETE FROM mind_checkpoints WHERE id = ?", [snapCp.id]);
      const at = "2026-12-06T16:55:00.000Z";
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES ('conv-del', ?, ?, 'sess-del', 'Confidential title', ?, ?)`,
        [mind.id, connected.pairing.id, at, at],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
         VALUES ('turn-del', 'conv-del', 'Secret prompt text', 'landed', ?, ?)`,
        [at, at],
      );
      db.run(
        `INSERT INTO ai_outputs
           (id, kind, target_id, title, pairing_id, agent, conversation_id, turn_id, snapshot, created_at, updated_at)
         VALUES ('out-del', 'note', ?, 'Private memo', ?, 'Claude Code', 'conv-del', 'turn-del', ?, ?, ?)`,
        [mind.id, connected.pairing.id, snapBytes, at, at],
      );
    } finally {
      db.close();
    }

    await core.putBackVersion({ kind: "mind", id: mind.id }, "ai:out-del");

    // Delete the conversation and its turn.
    const db2 = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const at = "2026-12-06T17:10:00.000Z";
      db2.run("UPDATE own_ai_conversations SET deleted_at = ?, title = '' WHERE id = 'conv-del'", [
        at,
      ]);
      db2.run("DELETE FROM own_ai_turns WHERE conversation_id = 'conv-del'");
    } finally {
      db2.close();
    }

    const listed = await core.listVersions({ kind: "mind", id: mind.id });
    const aiRows = listed.versions.filter((v) => v.actor.kind === "ai");
    expect(aiRows.length).toBeGreaterThan(0);
    for (const row of aiRows) {
      if (row.actor.kind === "ai") {
        expect(row.actor.request).toBeNull();
      }
    }
  });

  test("Note putBack still returns Undo ids if post-restore history stamping fails", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T18:00:00.000Z") });
    closers.push(() => core.close());

    const mind = await core.createMind({ title: "Undo safe" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Version one note text.")]);
    await client.settled();
    const cp1 = await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("Version two note text.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    // Force post-restore actor_kind='restore' stamp to fail after checkpoints.restore has mutated the live Note.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.exec(`
        CREATE TRIGGER fail_restore_stamp
        BEFORE UPDATE OF actor_kind ON mind_checkpoints
        WHEN NEW.actor_kind = 'restore'
        BEGIN
          SELECT RAISE(ABORT, 'simulated post-restore stamp failure');
        END;
      `);
    } finally {
      db.close();
    }

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await core.putBackVersion({ kind: "mind", id: mind.id }, cp1.id);
    errorSpy.mockRestore();

    expect(result.beforeVersionId).toBeTruthy();
    expect(result.restoredVersionId).toBe(cp1.id);
    expect(readMind(client).textContent).toContain("Version one note text.");
  });

  test("linked handed deck separates live edits from latest handover, sorts by time, and remaps restore numbers", async () => {
    const dataDir = await createTempDataFolder();
    const externalDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: tickingClock("2026-12-06T19:00:00.000Z") });
    closers.push(() => core.close());

    const makeDeck = (text: string) =>
      new Uint8Array(
        pptxOf({
          slides: [
            {
              shapes: sp({
                id: 3,
                name: "Body",
                spPr: xfrm(914400, 914400, 4572000, 914400),
                body: txBody(`<a:p><a:r><a:rPr lang="en-GB"/><a:t>${text}</a:t></a:r></a:p>`),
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
    const deckPath = join(externalDir, "ExternalHanded.pptx");
    const v1Bytes = makeDeck("First handover");
    const externalEditBytes = makeDeck("Edited in PowerPoint");
    await writeFile(deckPath, v1Bytes);
    const [doc] = await addAndProcess(core, [deckPath]);
    if (!doc) throw new Error("Deck was not added.");

    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const v1Rel = "Handed files/af-ext/v1/ExternalHanded.pptx";
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dataDir, "Handed files/af-ext/v1"), { recursive: true });
    await writeFile(join(dataDir, v1Rel), v1Bytes);

    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const at1 = "2026-12-06T18:50:00.000Z";
      db.run(
        `INSERT INTO agent_files (id, pairing_id, agent, title, path, kind, document_id, created_at, updated_at)
         VALUES ('af-ext', ?, 'Claude Code', 'ExternalHanded', ?, 'pptx', ?, ?, ?)`,
        [connected.pairing.id, deckPath, doc.id, at1, at1],
      );
      db.run(
        `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
         VALUES ('afv-ext-1', 'af-ext', 1, ?, ?, ?, 'Claude Code', ?, ?)`,
        [hashBytes(v1Bytes), v1Bytes.byteLength, v1Rel, at1, at1],
      );
    } finally {
      db.close();
    }

    // 1. User edits the linked deck externally in PowerPoint before any in-app hand edit (no deck_kept yet).
    await writeFile(deckPath, externalEditBytes);
    await addAndProcess(core, [deckPath]);

    const afterExternal = await core.listVersions({ kind: "document", id: doc.id });
    expect(
      afterExternal.versions.map((v) => ({ id: v.id, current: v.current, number: v.number })),
    ).toEqual([
      { id: "current", current: true, number: 2 },
      { id: "v1", current: false, number: 1 },
    ]);
    const readV1 = await core.readVersionContent({ kind: "document", id: doc.id }, "v1");
    expect(readV1.kind).toBe("file");
    if (readV1.kind === "file") {
      expect(hashBytes(readV1.bytes)).toBe(hashBytes(v1Bytes));
    }

    // 2. Make a hand edit (keeps externalEditBytes as kept:1), then put kept:1 back.
    // The merged list has current (4), kept before put-back (3), kept externalEditBytes (2), handed v1 (1).
    // The restore actor on current must point at displayed number 2, not kept-only number 1.
    const latestDoc = (await core.listDocuments()).find((d) => d.id === doc.id);
    if (!latestDoc) throw new Error("Missing doc.");
    const editResult = await core.editDeck({
      documentId: doc.id,
      sittingId: null,
      shown: latestDoc.contentHash,
      viewer: "test-viewer",
      edits: [
        {
          kind: "text",
          slide: 1,
          shape: "3",
          paragraphs: [
            {
              source: 0,
              runs: [{ source: { paragraph: 0, run: 0 }, text: "In-app deck edit" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");
    if (editResult.kind !== "saved") throw new Error("Expected saved deck edit.");
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(editResult.contentHash);
    });

    const beforePutBack = await core.listVersions({ kind: "document", id: doc.id });
    const keptRow = beforePutBack.versions.find((v) => v.id.startsWith("kept:"));
    expect(keptRow?.number).toBe(2);
    if (!keptRow) throw new Error("Missing kept row.");

    await core.putBackVersion({ kind: "document", id: doc.id }, keptRow.id, {
      expectedHash: editResult.contentHash,
    });
    await vi.waitFor(async () => {
      const latest = (await core.listDocuments()).find((d) => d.id === doc.id);
      expect(latest?.contentHash).toBe(hashBytes(externalEditBytes));
    });

    const afterPutBack = await core.listVersions({ kind: "document", id: doc.id });
    const currentAfter = afterPutBack.versions[0];
    expect(currentAfter?.actor.kind).toBe("restore");
    if (currentAfter?.actor.kind === "restore") {
      expect(currentAfter.actor.fromNumber).toBe(2);
    }

    // 3. A newer handed extra sorts above an older kept state by createdAt.
    const v2Rel = "Handed files/af-ext/v2/ExternalHanded.pptx";
    const v2Bytes = makeDeck("Later handover");
    await mkdir(join(dataDir, "Handed files/af-ext/v2"), { recursive: true });
    await writeFile(join(dataDir, v2Rel), v2Bytes);
    const db2 = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const laterAt = "2026-12-06T20:00:00.000Z";
      db2.run(
        `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent, created_at, updated_at)
         VALUES ('afv-ext-2', 'af-ext', 2, ?, ?, ?, 'Claude Code', ?, ?)`,
        [hashBytes(v2Bytes), v2Bytes.byteLength, v2Rel, laterAt, laterAt],
      );
    } finally {
      db2.close();
    }
    const sorted = await core.listVersions({ kind: "document", id: doc.id });
    expect(sorted.versions[0]?.id).toBe("current");
    expect(sorted.versions[1]?.id).toBe("v2");
    expect(sorted.versions.at(-1)?.id).toBe("v1");
  });
});
