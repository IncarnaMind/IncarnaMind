import { readFileSync } from "node:fs";
import { utimes, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import type { Core, WebPageResult } from "../../src/core";
import { hashBytes } from "../../src/core/documents/files";
import { migrate, openDatabase } from "../../src/core/storage";
import { migrations } from "../../src/core/storage/migrations";
import { foldAutosaves } from "../../src/core/versions/folding";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, startCore, tickingClock } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { xlsxOf } from "../helpers/office";
import { buildPdf } from "../helpers/pdf";
import { pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

const FERRY = "The ferry carried 212,000 passengers in 2025.";
const CANVAS_V1 = "<!doctype html><html><body><h1>Dashboard</h1><p>First pass</p></body></html>";
const CANVAS_V2 = "<!doctype html><html><body><h1>Dashboard</h1><p>Second pass</p></body></html>";
const WEB_ARTICLE = readFileSync(new URL("../fixtures/web/article.html", import.meta.url));
const WEB_ARTICLE_V2 = Buffer.from(
  WEB_ARTICLE.toString("utf8").replace(
    "Tea was first introduced to Portuguese priests and merchants in China during the 16th century",
    "Portuguese merchants first encountered tea in Macau during the late 16th century",
  ),
);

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

describe("One version list for every kind of item (#4171)", () => {
  const closers: (() => Promise<void> | void)[] = [];

  beforeAll(async () => {
    await buildAgentShim();
  });

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()?.();
    }
  });

  test("migration 188 adds provenance columns and sync-ready deck_version_actors cleanly", async () => {
    const db = openDatabase(join(await createTempDataFolder(), "m188.db"));
    try {
      migrate(
        db,
        migrations.filter((m) => m.version < 188),
      );
      migrate(db);
      const cpCols = db
        .all<{ name: string }>("PRAGMA table_info(mind_checkpoints)")
        .map((r) => r.name);
      expect(cpCols).toEqual(
        expect.arrayContaining([
          "actor_kind",
          "agent",
          "pairing_id",
          "conversation_id",
          "turn_id",
          "request",
          "restored_from",
        ]),
      );
      const fileCols = db
        .all<{ name: string }>("PRAGMA table_info(agent_file_versions)")
        .map((r) => r.name);
      expect(fileCols).toContain("restored_from");
      const deckCols = db
        .all<{ name: string }>("PRAGMA table_info(deck_version_actors)")
        .map((r) => r.name);
      expect(deckCols).toEqual([
        "id",
        "document_id",
        "content_hash",
        "actor_kind",
        "agent",
        "pairing_id",
        "request",
        "restored_from_id",
        "created_at",
        "updated_at",
        "deleted_at",
      ]);
    } finally {
      db.close();
    }
  });

  test("Note: autosave folding, naming, word-by-word compare, put-back and undo", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      now: tickingClock("2026-12-06T09:00:00.000Z"),
    });
    closers.push(() => core.close());

    const mind = await core.createMind({ title: "Credit memo" });
    const client = await connectToMind(core, mind.id);

    writeMind(client, [note("Initial revenue figure is 410m.")]);
    await client.settled();
    const cp1 = await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("Draft revenue figure is 440m.")]);
    await client.settled();
    const cp2 = await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("Revised revenue figure is 460m.")]);
    await client.settled();
    const cp3 = await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("Final revenue figure is 482m.")]);
    await client.settled();

    // Three idle autosaves before unsaved current edits fold under the top "Your edits" row.
    const listed = await core.listVersions({ kind: "mind", id: mind.id });
    expect(listed.storeKind).toBe("mind");
    expect(listed.numbered).toBe(true);
    expect(listed.readOnlyHistory).toBe(false);
    const rows = foldAutosaves(listed.versions);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.version.current).toBe(true);
    expect(rows[0]?.version.number).toBe(1);
    expect(rows[0]?.folded.map((v) => v.id)).toEqual([cp3.id, cp2.id, cp1.id]);

    // Naming cp2 promotes it out of the autosave fold into its own numbered row.
    const named = await core.renameVersion({ kind: "mind", id: mind.id }, cp2.id, "Before CFO");
    expect(named).toEqual({ versionId: cp2.id, name: "Before CFO", was: null });
    const afterName = await core.listVersions({ kind: "mind", id: mind.id });
    const rowsAfterName = foldAutosaves(afterName.versions);
    expect(rowsAfterName.map((r) => r.version.name)).toEqual([null, "Before CFO", null]);
    expect(rowsAfterName.map((r) => r.version.number)).toEqual([3, 2, 1]);

    // Word-by-word comparison with current.
    const diff = await core.compareVersionWithCurrent({ kind: "mind", id: mind.id }, cp2.id);
    expect(diff.changes).toBeGreaterThan(0);

    // Read-only content snapshot.
    const content = await core.readVersionContent({ kind: "mind", id: mind.id }, cp2.id);
    expect(content.kind).toBe("mind");

    // Put back cp2 -> creates a new version, never deletes anything, and undo restores prior state.
    const putBack = await core.putBackVersion({ kind: "mind", id: mind.id }, cp2.id);
    expect(readMind(client).textContent).toContain("440m");
    const afterPutBack = await core.listVersions({ kind: "mind", id: mind.id });
    expect(afterPutBack.versions[0]?.actor.kind).toBe("restore");
    expect(afterPutBack.versions[0]?.current).toBe(true);

    // Undo put-back using beforeVersionId.
    await core.putBackVersion({ kind: "mind", id: mind.id }, putBack.beforeVersionId);
    expect(readMind(client).textContent).toContain("482m");
  });

  test("Note edited by AI turn: names the AI and conversation request on the version without duplicate rows", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      now: tickingClock("2026-12-06T09:00:00.000Z"),
    });
    closers.push(() => core.close());

    const mind = await core.createMind({ title: "Credit paper" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Draft written by user.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    writeMind(client, [note("Rewritten for the credit committee.")]);
    await client.settled();
    const afterCp = await core.saveCheckpoint(mind.id, "accept");

    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const pairingId = connected.pairing.id;

    // Simulate a legacy database where ai_outputs holds the turn snapshot with matching state.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const at = "2026-12-06T09:15:00.000Z";
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES ('c-1', ?, ?, 's-1', 'Credit committee rewrite', ?, ?)`,
        [mind.id, pairingId, at, at],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
         VALUES ('t-1', 'c-1', 'Rewrite it for the credit committee', 'landed', ?, ?)`,
        [at, at],
      );
      const snapshotRow = db.get<{ data: Uint8Array }>(
        "SELECT data FROM mind_checkpoints WHERE id = ?",
        [afterCp.id],
      );
      db.run(
        `INSERT INTO ai_outputs
           (id, kind, target_id, title, pairing_id, agent, conversation_id, turn_id, snapshot, created_at, updated_at)
         VALUES ('out-1', 'note', ?, 'Credit paper', ?, 'Claude Code', 'c-1', 't-1', ?, ?, ?)`,
        [mind.id, pairingId, snapshotRow?.data ?? new Uint8Array(), at, at],
      );
    } finally {
      db.close();
    }

    const listed = await core.listVersions({ kind: "mind", id: mind.id });
    // Exactly 2 versions (not 3): ai_outputs names the AI & request on the matching checkpoint.
    expect(listed.versions).toHaveLength(2);
    expect(listed.versions[0]?.actor).toEqual({
      kind: "ai",
      agent: "Claude Code",
      pairingId,
      conversationId: "c-1",
      request: "Rewrite it for the credit committee",
    });

    // Formatting the User gave the AI's text since is the User's.
    const rewritten = client.blocks.get(0);
    if (!(rewritten instanceof Y.XmlElement)) throw new Error("No paragraph.");
    (rewritten.get(0) as Y.XmlText).format(0, "Rewritten".length, { bold: {} });
    await client.settled();
    const bolded = await core.listVersions({ kind: "mind", id: mind.id });
    expect(bolded.versions.map(({ actor }) => actor.kind)).toEqual(["user", "ai", "user"]);
  });

  test("Canvas, handed workbook, and AI-written Word file: list, read, compare, put-back and undo", async () => {
    const canvasRoot = await createTempDataFolder();
    const sources = await createSourceFolder();
    const outputFolder = await createSourceFolder();
    const model = checkingModel({ [FERRY]: { verdict: "supported", quote: FERRY } }, []);
    const started = await startAgentsCore(model, {
      canvasFiles: createCanvasFiles(join(canvasRoot, "Canvases")),
      paths: { documents: outputFolder },
    });
    closers.push(() => started.core.close());

    const { core } = started;
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const [sourceDoc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
    ]);
    if (sourceDoc) await core.assignDocumentGroup(sourceDoc.id, folder.id);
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

    // 1. Canvas: two published versions, read-only view, put-back & undo.
    const pub1 = structured<{ canvasId: string; version: number }>(
      await agent.callTool({
        name: "publish_canvas",
        arguments: { title: "Harbour dashboard", html: CANVAS_V1, folderId: folder.id },
      }),
    );
    structured(
      await agent.callTool({
        name: "update_canvas",
        arguments: {
          canvasId: pub1.canvasId,
          version: pub1.version,
          title: "Harbour dashboard v2",
          html: CANVAS_V2,
        },
      }),
    );
    await core.checkItem({
      item: { kind: "canvas", canvasId: pub1.canvasId, version: 2 },
      page: { lines: [{ text: FERRY, heading: false }], charts: 0 },
    });
    const canvasList = await core.listVersions({ kind: "canvas", id: pub1.canvasId });
    expect(canvasList.storeKind).toBe("canvas");
    expect(canvasList.numbered).toBe(true);
    expect(canvasList.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(canvasList.versions[0]?.actor).toMatchObject({ kind: "ai", agent: "Claude Code" });
    expect(canvasList.versions[0]?.check).toEqual({ status: "checked" });
    expect(canvasList.versions[1]?.check).toEqual({ status: "unchecked" });
    const readCanvas = await core.readVersionContent({ kind: "canvas", id: pub1.canvasId }, "v1");
    expect(readCanvas).toEqual({ kind: "canvas", canvasId: pub1.canvasId, version: 1 });

    const canvasRestored = await core.putBackVersion({ kind: "canvas", id: pub1.canvasId }, "v1");
    expect(canvasRestored.newNumber).toBe(3);
    const canvasAfter = await core.listVersions({ kind: "canvas", id: pub1.canvasId });
    expect(canvasAfter.versions.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(canvasAfter.versions[0]?.actor).toEqual({
      kind: "restore",
      fromNumber: 1,
      fromName: null,
    });
    const canvasUndone = await core.putBackVersion(
      { kind: "canvas", id: pub1.canvasId },
      canvasRestored.beforeVersionId,
    );
    expect(canvasUndone.newNumber).toBe(4);

    // 2. Handed workbook with two versions: list, read, put-back & undo.
    const wbPath = join(sources, "model.xlsx");
    const wb1 = xlsxOf([
      {
        name: "Revenue",
        rows: [
          ["Year", "Amount"],
          ["2025", 410],
        ],
      },
    ]);
    const wb2 = xlsxOf([
      {
        name: "Revenue",
        rows: [
          ["Year", "Amount"],
          ["2025", 482],
        ],
      },
    ]);
    await writeFile(wbPath, wb1);
    const hand1 = structured<{ fileId: string; mindId: string; version: number }>(
      await agent.callTool({
        name: "hand_over_file",
        arguments: { path: wbPath, folderId: folder.id },
      }),
    );
    await writeFile(wbPath, wb2);
    await agent.callTool({
      name: "hand_over_file",
      arguments: { path: wbPath, folderId: folder.id },
    });
    const wbDoc = (await core.listDocuments()).find((d) => d.kind === "xlsx");
    if (!wbDoc) throw new Error("Handed workbook Document not found.");

    const wbList = await core.listVersions({ kind: "document", id: wbDoc.id });
    expect(wbList.storeKind).toBe("handed-file");
    expect(wbList.numbered).toBe(true);
    expect(wbList.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(wbList.versions[0]?.actor).toMatchObject({ kind: "ai", agent: "Claude Code" });
    expect(hand1.mindId.startsWith("file:")).toBe(true);
    expect(wbList.versions[0]?.check).not.toBeNull();

    const wbRead = await core.readVersionContent({ kind: "document", id: wbDoc.id }, "v1");
    expect(wbRead.kind).toBe("file");
    if (wbRead.kind === "file") {
      expect(hashBytes(wbRead.bytes)).toBe(hashBytes(wb1));
    }
    const wbPutBack = await core.putBackVersion({ kind: "document", id: wbDoc.id }, "v1");
    expect(wbPutBack.newNumber).toBe(3);
    const wbAfter = await core.listVersions({ kind: "document", id: wbDoc.id });
    expect(wbAfter.versions.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(wbAfter.versions[0]?.actor).toEqual({ kind: "restore", fromNumber: 1, fromName: null });
    const wbUndone = await core.putBackVersion(
      { kind: "document", id: wbDoc.id },
      wbPutBack.beforeVersionId,
    );
    expect(wbUndone.newNumber).toBe(4);

    // 3. Word file your AI wrote (`save_as_word`) with two versions: compare, put-back & undo.
    structured<{ fileId: string; version: number }>(
      await agent.callTool({
        name: "save_as_word",
        arguments: {
          title: "Memo",
          markdown: "Revenue stood at 410 million.",
          folderId: folder.id,
        },
      }),
    );
    structured(
      await agent.callTool({
        name: "save_as_word",
        arguments: {
          title: "Memo",
          markdown: "Revenue stood at 482 million.",
          folderId: folder.id,
        },
      }),
    );
    const wordDoc = (await core.listDocuments()).find((d) => d.kind === "docx");
    if (!wordDoc) throw new Error("AI-written Word Document not found.");
    const wordList = await core.listVersions({ kind: "document", id: wordDoc.id });
    expect(wordList.storeKind).toBe("word-file");
    expect(wordList.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(wordList.versions[1]?.canCompare).toBe(true);
    const wordDiff = await core.compareVersionWithCurrent(
      { kind: "document", id: wordDoc.id },
      "v1",
    );
    expect(wordDiff.changes).toBeGreaterThan(0);
    const wordPutBack = await core.putBackVersion({ kind: "document", id: wordDoc.id }, "v1");
    expect(wordPutBack.newNumber).toBe(3);
    const wordUndone = await core.putBackVersion(
      { kind: "document", id: wordDoc.id },
      wordPutBack.beforeVersionId,
    );
    expect(wordUndone.newNumber).toBe(4);
  });

  test("Deck edited by hand: list, read older bytes, put-back and undo", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, {
      now: tickingClock("2026-12-06T10:00:00.000Z"),
    });
    closers.push(() => core.close());

    const deckPath = join(sources, "Board.pptx");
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
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Revenue grew 18 percent" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");

    const list = await core.listVersions({ kind: "document", id: doc.id });
    expect(list.storeKind).toBe("deck");
    expect(list.numbered).toBe(true);
    expect(list.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(list.versions[0]?.actor).toEqual({ kind: "user" });
    expect(list.versions[1]?.actor).toEqual({ kind: "original" });

    const v1 = list.versions[1];
    if (!v1) throw new Error("Missing original deck version.");
    const read = await core.readVersionContent({ kind: "document", id: doc.id }, v1.id);
    expect(read.kind).toBe("file");
    if (read.kind === "file") {
      expect(hashBytes(read.bytes)).toBe(hashBytes(originalBytes));
    }

    const restored = await core.putBackVersion({ kind: "document", id: doc.id }, v1.id);
    const afterRestore = await core.listVersions({ kind: "document", id: doc.id });
    expect(afterRestore.versions[0]?.actor).toEqual({
      kind: "restore",
      fromNumber: 1,
      fromName: null,
    });
    expect(hashBytes(readFileSync(deckPath))).toBe(hashBytes(originalBytes));

    await core.putBackVersion({ kind: "document", id: doc.id }, restored.beforeVersionId);
    expect(hashBytes(readFileSync(deckPath))).not.toBe(hashBytes(originalBytes));
  });

  test("PDF changed on disk and web page fetched twice: read-only text versions, put-back refused", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();

    let liveHtml = WEB_ARTICLE;
    const server = createServer((_req, res: ServerResponse) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(liveHtml);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    );

    const core: Core = startCore(dataDir, {
      now: tickingClock("2026-12-06T11:00:00.000Z"),
      webPages: { fetch },
    });
    closers.push(() => core.close());

    // 1. PDF changed on disk.
    const pdf1 = buildPdf([
      {
        lines: [
          "Annual Financial Report",
          "First edition: total revenue for fiscal year 2025 was 410 million.",
        ],
      },
    ]);
    const pdf2 = buildPdf([
      {
        lines: [
          "Annual Financial Report",
          "Second edition: total revenue for fiscal year 2025 was 482 million.",
        ],
      },
    ]);
    const pdfPath = await writeSourceFile(sources, "Report.pdf", pdf1);
    const t1 = new Date("2026-11-28T10:00:00Z");
    const t2 = new Date("2026-12-03T15:00:00Z");
    await utimes(pdfPath, t1, t1);
    const [pdf] = await addAndProcess(core, [pdfPath]);
    if (!pdf) throw new Error("PDF was not added.");
    await writeFile(pdfPath, pdf2);
    await utimes(pdfPath, t2, t2);
    await core.reconcileDocuments();
    await vi.waitFor(async () => {
      const docs = await core.listDocuments();
      const updated = docs.find((d) => d.id === pdf.id);
      expect(updated?.contentHash).toBe(hashBytes(pdf2));
      expect(updated?.status).toBe("ready");
    });

    const pdfList = await core.listVersions({ kind: "document", id: pdf.id });
    expect(pdfList.storeKind).toBe("document");
    expect(pdfList.numbered).toBe(false);
    expect(pdfList.readOnlyHistory).toBe(true);
    expect(pdfList.versions).toHaveLength(2);
    expect(pdfList.versions.every((v) => !v.canPutBack)).toBe(true);
    const olderPdf = pdfList.versions[1];
    if (!olderPdf) throw new Error("Missing older PDF version.");
    const pdfText = await core.readVersionContent({ kind: "document", id: pdf.id }, olderPdf.id);
    expect(pdfText.kind).toBe("text");
    if (pdfText.kind === "text") {
      expect(pdfText.text.pages.map((p) => p.text).join("\n")).toContain("410 million");
    }
    await expect(
      core.putBackVersion({ kind: "document", id: pdf.id }, olderPdf.id),
    ).rejects.toThrow();

    // 2. Web page fetched twice.
    const url = `http://127.0.0.1:${port}/tea`;
    const firstSave: WebPageResult = await core.saveWebPage({ address: url, keepLook: false });
    expect(firstSave.outcome).toBe("saved");
    if (firstSave.outcome !== "saved") return;
    await waitForProcessing(core, [firstSave.document.id]);

    liveHtml = WEB_ARTICLE_V2;
    const secondSave = await core.fetchWebPageAgain(firstSave.document.id);
    expect(secondSave.outcome).toBe("saved");
    await waitForProcessing(core, [firstSave.document.id]);

    const webList = await core.listVersions({ kind: "document", id: firstSave.document.id });
    expect(webList.storeKind).toBe("web");
    expect(webList.numbered).toBe(false);
    expect(webList.readOnlyHistory).toBe(true);
    expect(webList.versions).toHaveLength(2);
    expect(webList.versions[0]?.actor).toMatchObject({ kind: "web", fetchedAgain: true });
    expect(webList.versions[1]?.actor).toMatchObject({ kind: "web", fetchedAgain: false });
    const olderWeb = webList.versions[1];
    if (!olderWeb) throw new Error("Missing older web version.");
    const webContent = await core.readVersionContent(
      { kind: "document", id: firstSave.document.id },
      olderWeb.id,
    );
    expect(webContent.kind).toBe("text");
    const webDiff = await core.compareVersionWithCurrent(
      { kind: "document", id: firstSave.document.id },
      olderWeb.id,
    );
    expect(webDiff.changes).toBeGreaterThan(0);
    await expect(
      core.putBackVersion({ kind: "document", id: firstSave.document.id }, olderWeb.id),
    ).rejects.toThrow();
  });

  test("Deleting a deck for good clears its deck_version_actors rows", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const core = startCore(dataDir, {
      now: tickingClock("2026-12-06T12:00:00.000Z"),
    });
    closers.push(() => core.close());

    const deckPath = join(sources, "PurgeBoard.pptx");
    await writeFile(deckPath, plainDeckBytes());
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
              runs: [{ source: { paragraph: 0, run: 0 }, text: "Updated deck figure" }],
            },
          ],
        },
      ],
    });
    expect(editResult.kind).toBe("saved");

    const countActors = (): number => {
      const db = openDatabase(join(dataDir, "incarnamind.db"));
      try {
        return (
          db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM deck_version_actors WHERE document_id = ?",
            [doc.id],
          )?.n ?? 0
        );
      } finally {
        db.close();
      }
    };
    expect(countActors()).toBeGreaterThan(0);

    await core.deleteDocument(doc.id);
    await core.deletePermanently([{ kind: "document", id: doc.id }]);
    expect(countActors()).toBe(0);
  });

  test("Putting back a standalone legacy AI row leaves one AI row, never two", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      now: tickingClock("2026-12-06T13:00:00.000Z"),
    });
    closers.push(() => core.close());

    const mind = await core.createMind({ title: "Risk memo" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note("Initial memo draft.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    // Create two distinct legacy snapshots: one with a turn_id, one with turn_id = null.
    writeMind(client, [note("AI trimmed the risks section.")]);
    await client.settled();
    const aiTurnCp = await core.saveCheckpoint(mind.id, "accept");

    writeMind(client, [note("Legacy AI edit without turn link.")]);
    await client.settled();
    const aiNoTurnCp = await core.saveCheckpoint(mind.id, "accept");

    writeMind(client, [note("Later user edit after both AI turns.")]);
    await client.settled();
    await core.saveCheckpoint(mind.id, "idle");

    const connected = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      propose: true,
    });
    const pairingId = connected.pairing.id;

    // Move those two snapshots to standalone legacy ai_outputs rows (no matching checkpoint rows).
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const turnBytes =
        db.get<{ data: Uint8Array }>("SELECT data FROM mind_checkpoints WHERE id = ?", [
          aiTurnCp.id,
        ])?.data ?? new Uint8Array();
      const noTurnBytes =
        db.get<{ data: Uint8Array }>("SELECT data FROM mind_checkpoints WHERE id = ?", [
          aiNoTurnCp.id,
        ])?.data ?? new Uint8Array();
      db.run("DELETE FROM mind_checkpoints WHERE id IN (?, ?)", [aiTurnCp.id, aiNoTurnCp.id]);

      const at1 = "2026-12-06T12:55:00.000Z";
      const at2 = "2026-12-06T12:56:00.000Z";
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES ('conv-legacy', ?, ?, 'sess-legacy', 'Risks', ?, ?)`,
        [mind.id, pairingId, at1, at1],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, request, outcome, created_at, updated_at)
         VALUES ('turn-legacy', 'conv-legacy', 'Trim the risks section', 'landed', ?, ?)`,
        [at1, at1],
      );
      db.run(
        `INSERT INTO ai_outputs
           (id, kind, target_id, title, pairing_id, agent, conversation_id, turn_id, snapshot, created_at, updated_at)
         VALUES ('out-turn', 'note', ?, 'Risk memo', ?, 'Claude Code', 'conv-legacy', 'turn-legacy', ?, ?, ?)`,
        [mind.id, pairingId, turnBytes, at1, at1],
      );
      db.run(
        `INSERT INTO ai_outputs
           (id, kind, target_id, title, pairing_id, agent, conversation_id, turn_id, snapshot, created_at, updated_at)
         VALUES ('out-noturn', 'note', ?, 'Risk memo', ?, 'Claude Code', NULL, NULL, ?, ?, ?)`,
        [mind.id, pairingId, noTurnBytes, at2, at2],
      );
    } finally {
      db.close();
    }

    const before = await core.listVersions({ kind: "mind", id: mind.id });
    expect(before.versions.some((v) => v.id === "ai:out-turn")).toBe(true);
    expect(before.versions.some((v) => v.id === "ai:out-noturn")).toBe(true);
    expect(before.versions.filter((v) => v.actor.kind === "ai")).toHaveLength(2);

    // Put back the standalone row with turn_id.
    await core.putBackVersion({ kind: "mind", id: mind.id }, "ai:out-turn");
    expect(readMind(client).textContent).toContain("AI trimmed the risks section.");
    const afterFirst = await core.listVersions({ kind: "mind", id: mind.id });
    expect(afterFirst.versions.some((v) => v.id === "ai:out-turn")).toBe(false);
    expect(afterFirst.versions.filter((v) => v.actor.kind === "ai")).toHaveLength(2);
    expect(
      afterFirst.versions.filter(
        (v) => v.actor.kind === "ai" && v.actor.request === "Trim the risks section",
      ),
    ).toHaveLength(1);

    // Put back the standalone row with turn_id = null.
    await core.putBackVersion({ kind: "mind", id: mind.id }, "ai:out-noturn");
    expect(readMind(client).textContent).toContain("Legacy AI edit without turn link.");
    const afterSecond = await core.listVersions({ kind: "mind", id: mind.id });
    expect(afterSecond.versions.some((v) => v.id === "ai:out-noturn")).toBe(false);
    expect(afterSecond.versions.filter((v) => v.actor.kind === "ai")).toHaveLength(2);
  });
});
