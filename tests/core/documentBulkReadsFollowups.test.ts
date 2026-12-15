import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { ANSWER_BLOCK, CITATION_NODE, type Document, QUESTION_BLOCK } from "../../src/core/api";
import { createDocuments } from "../../src/core/documents";
import { statIdentity } from "../../src/core/documents/files";
import {
  type CheckRecordDocument,
  listCheckRecordDocuments,
} from "../../src/core/documents/sideTables";
import { webPageInfo } from "../../src/core/documents/web/store";
import type { SearchEmbedder } from "../../src/core/embedding/active";
import { createFolders } from "../../src/core/folders";
import { type Database, openDatabase } from "../../src/core/storage";
import { readStoredSpeakers } from "../../src/shared/speakers";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, startCore, startedBefore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

const NOW = "2026-12-15T09:00:00.000Z";
const OLDER = "2026-12-14T09:00:00.000Z";
const NEWER = "2026-12-16T09:00:00.000Z";
const BASE_CREATED_MS = Date.parse("2026-12-01T00:00:00.000Z");

const text = (value: string): JSONContent => ({ type: "text", text: value });
const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

function staleCitation(doc: Document, oldName: string): JSONContent {
  return {
    type: CITATION_NODE,
    attrs: {
      passageId: `p-${doc.id}`,
      documentId: doc.id,
      documentName: oldName,
      contentHash: doc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: "Revenue reached 42 million.",
      check: "found",
      checkReason: null,
    },
  };
}

function inertEmbedder(): SearchEmbedder {
  return {
    enabled: () => false,
    id: "inert",
    batchSize: 1,
    isReady: () => false,
    ensure: () => {},
    load: async () => false,
    embedPassages: async () => [],
    embedQuery: async () => new Float32Array(),
    notReadyError: () => new Error("Inert embedder"),
    onReady: () => {},
    onSwitch: () => {},
  };
}

function openDocumentsStore(db: Database, dataDir: string) {
  const now = () => NOW;
  return createDocuments({
    db,
    dataDir,
    now,
    model: inertEmbedder(),
    folders: createFolders(db, now),
    emitStatus: () => {},
    emitMoved: () => {},
    emitRemoved: () => {},
    foldersChanged: () => {},
    linkedFoldersChanged: () => {},
    readingSpeed: { read: () => null, write: () => {} },
    linkedFolders: {
      watch: () => ({ close: () => {} }),
      stat: statIdentity,
      retryMs: 60_000,
      detectDataless: false,
    },
    readsTimedByWriter: () => false,
  });
}

const docId = (count: number, index: number) => `doc-${count}-${String(index).padStart(4, "0")}`;
const docHash = (count: number, index: number) => `hash-${count}-${String(index).padStart(4, "0")}`;

interface BuiltLibrary {
  liveIds: string[];
  liveHashes: string[];
  deletedQueuedWebId: string;
  deletedReadyWebHash: string;
}

/**
 * Seeds `count` live Documents (plus three soft-deleted noise rows) in one transaction.
 * For 1, 500, and 501, all live rows are `kind = 'web'` so `webPagesOfDocuments` hits the exact
 * `<= 500` and `> 500` threshold on `webIds.length`; at 2,000, 1,500 are `web` and 500 `markdown`.
 */
function seedParityLibrary(db: Database, count: number): BuiltLibrary {
  const liveIds: string[] = [];
  const liveHashes: string[] = [];
  const deletedQueuedWebId = `deleted-queued-web-${count}`;
  const deletedExtractingMdId = `deleted-extracting-md-${count}`;
  const deletedReadyWebId = `deleted-ready-web-${count}`;
  const deletedReadyWebHash = `deleted-ready-hash-${count}`;

  const insertDoc = (
    id: string,
    hash: string,
    name: string,
    kind: "web" | "markdown",
    size: number,
    status: "queued" | "extracting" | "ready",
    path: string,
    createdAt: string,
    title: string | null,
    speakers: string | null,
    notCited: number,
    deletedAt: string | null,
  ) => {
    db.run(
      `INSERT INTO documents (id, content_hash, name, kind, size, status, path,
         linked_folder_id, folder_id, source_kind, relative_path, file_status, file_mtime_ms,
         created_at, updated_at, title, speakers, not_cited, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'data-folder', ?, 'available', 0, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        hash,
        name,
        kind,
        size,
        status,
        path,
        path.slice(1),
        createdAt,
        NOW,
        title,
        speakers,
        notCited,
        deletedAt,
      ],
    );
  };

  const insertWebPage = (
    documentId: string,
    contentHash: string,
    address: string,
    siteName: string,
    author: string | null,
    published: string | null,
    fetchedAt: string,
    picturesLeftOut: number,
    origin: "user" | "search",
    lookStatus: "saving" | "saved" | "failed" | null,
    lookHash: string | null,
    lookSavedAt: string | null,
    lookFailure: string | null,
    deletedAt: string | null,
  ) => {
    db.run(
      `INSERT INTO web_pages (id, document_id, content_hash, address, site_name, author, published,
         fetched_at, pictures_left_out, origin, look_status, look_hash, look_saved_at, look_failure,
         created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        documentId,
        contentHash,
        address,
        siteName,
        author,
        published,
        fetchedAt,
        picturesLeftOut,
        origin,
        lookStatus,
        lookHash,
        lookSavedAt,
        lookFailure,
        fetchedAt,
        NOW,
        deletedAt,
      ],
    );
  };

  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = docId(count, i);
      const hash = docHash(count, i);
      liveIds.push(id);
      liveHashes.push(hash);

      const kind: "web" | "markdown" = count === 2_000 && i >= 1_500 ? "markdown" : "web";
      const status: "queued" | "extracting" | "ready" =
        count === 1 ? "queued" : i % 3 === 0 ? "queued" : i % 3 === 1 ? "extracting" : "ready";
      // Pairs share `created_at` so `ORDER BY created_at DESC, rowid DESC` tie-breaking is checked.
      const createdAt = new Date(BASE_CREATED_MS + Math.floor(i / 2) * 1_000).toISOString();
      const title = i % 2 === 0 ? `Title ${i}` : null;
      const speakers =
        i % 5 === 0 ? JSON.stringify({ labels: { Them: `Speaker ${i}` }, lines: {} }) : null;
      const notCited = i % 4 === 0 ? 1 : 0;

      insertDoc(
        id,
        hash,
        `Doc ${count}-${i}`,
        kind,
        100 + i,
        status,
        `/library/${count}/${i}`,
        createdAt,
        title,
        speakers,
        notCited,
        null,
      );

      if (kind === "web" && (count === 1 || i % 50 !== 49)) {
        const lookKind = i % 4;
        const lookStatus =
          lookKind === 0 ? null : lookKind === 1 ? "saving" : lookKind === 2 ? "saved" : "failed";
        const lookHash = lookStatus === "saved" ? i.toString(16).padStart(64, "0") : null;
        const lookSavedAt = lookStatus === "saved" ? NOW : null;
        const lookFailure = lookStatus === "failed" ? "timed-out" : null;

        insertWebPage(
          id,
          hash,
          `https://library.example/${count}/${i}`,
          `Site ${i % 7}`,
          i % 3 === 0 ? `Author ${i}` : null,
          i % 2 === 0 ? "2026-01-15" : null,
          NOW,
          i % 3,
          i % 2 === 0 ? "user" : "search",
          lookStatus,
          lookHash,
          lookSavedAt,
          lookFailure,
          null,
        );

        if (count === 1 || i % 10 === 0) {
          insertWebPage(
            id,
            `${hash}-v0`,
            `https://library.example/${count}/${i}/v0`,
            `Site ${i % 7}`,
            null,
            null,
            OLDER,
            0,
            "user",
            null,
            null,
            null,
            null,
            null,
          );
        }

        if (count === 1 || i % 15 === 0) {
          insertWebPage(
            id,
            `${hash}-deleted`,
            `https://library.example/${count}/${i}/deleted`,
            "Deleted Site",
            "Deleted Author",
            "2026-12-16",
            NEWER,
            9,
            "search",
            "failed",
            null,
            null,
            "unreachable",
            NOW,
          );
        }
      }

      // An orphan web_pages row on a non-web Document must stay hidden (`web: null`).
      if (count === 2_000 && i === 1_500) {
        insertWebPage(
          id,
          hash,
          "https://library.example/orphan",
          "Orphan",
          null,
          null,
          NOW,
          0,
          "user",
          null,
          null,
          null,
          null,
          null,
        );
      }
    }

    insertDoc(
      deletedQueuedWebId,
      `deleted-queued-hash-${count}`,
      `Deleted Queued ${count}`,
      "web",
      50,
      "queued",
      `/library/${count}/deleted-queued`,
      NEWER,
      "Deleted Queued",
      null,
      0,
      NOW,
    );
    insertWebPage(
      deletedQueuedWebId,
      `deleted-queued-hash-${count}`,
      "https://library.example/deleted-queued",
      "Deleted",
      null,
      null,
      NEWER,
      0,
      "user",
      null,
      null,
      null,
      null,
      null,
    );
    insertDoc(
      deletedExtractingMdId,
      `deleted-extracting-hash-${count}`,
      `Deleted Extracting ${count}`,
      "markdown",
      50,
      "extracting",
      `/library/${count}/deleted-extracting`,
      NEWER,
      null,
      null,
      0,
      NOW,
    );
    insertDoc(
      deletedReadyWebId,
      deletedReadyWebHash,
      `Deleted Ready ${count}`,
      "web",
      50,
      "ready",
      `/library/${count}/deleted-ready`,
      NEWER,
      "Deleted Ready",
      null,
      1,
      NOW,
    );
    insertWebPage(
      deletedReadyWebId,
      deletedReadyWebHash,
      "https://library.example/deleted-ready",
      "Deleted",
      null,
      null,
      NEWER,
      0,
      "user",
      null,
      null,
      null,
      null,
      null,
    );
  });

  return { liveIds, liveHashes, deletedQueuedWebId, deletedReadyWebHash };
}

/** Reference per-Document reading-names query matching pre-#4413 `documents.reading().map(...)`. */
function oldReadingNames(db: Database, documentIds?: readonly string[]): { name: string }[] {
  const rows =
    documentIds === undefined
      ? db.all<{ id: string }>(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND status IN ('queued', 'extracting')
           ORDER BY created_at DESC, rowid DESC`,
        )
      : db.all<{ id: string }>(
          `SELECT id FROM documents
           WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
             AND status IN ('queued', 'extracting')
           ORDER BY created_at DESC, rowid DESC`,
          [JSON.stringify(documentIds)],
        );
  return rows.flatMap(({ id }) => {
    const row = db.get<{ name: string }>(
      "SELECT name FROM documents WHERE id = ? AND deleted_at IS NULL",
      [id],
    );
    return row ? [{ name: row.name }] : [];
  });
}

/**
 * Reference per-Document check-record query matching pre-#4413 `documents.list()` projected to
 * `CheckRecordDocument`: reads each web Document through per-row `webPageInfo(db, row.id)`.
 */
function oldCheckRecordDocuments(
  db: Database,
  refs?: { ids: readonly string[]; hashes: readonly string[] },
): CheckRecordDocument[] {
  type Row = {
    id: string;
    content_hash: string;
    name: string;
    title: string | null;
    speakers: string | null;
    not_cited: number;
    path: string;
    size: number;
    kind: string;
  };
  const all = db.all<Row>(
    `SELECT id, content_hash, name, title, speakers, not_cited, path, size, kind
     FROM documents WHERE deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`,
  );
  const wantedIds = refs ? new Set(refs.ids) : null;
  const wantedHashes = refs ? new Set(refs.hashes) : null;
  const kept =
    wantedIds && wantedHashes
      ? all.filter((row) => wantedIds.has(row.id) || wantedHashes.has(row.content_hash))
      : all;
  return kept.map((row) => ({
    id: row.id,
    contentHash: row.content_hash,
    name: row.name,
    title: row.title,
    speakers: row.speakers === null ? null : readStoredSpeakers(row.speakers).speakers,
    notCited: row.not_cited === 1,
    path: row.path,
    size: row.size,
    web: row.kind === "web" ? webPageInfo(db, row.id) : null,
  }));
}

function projectCheckRecordDocument(doc: Document): CheckRecordDocument {
  return {
    id: doc.id,
    contentHash: doc.contentHash,
    name: doc.name,
    title: doc.title,
    speakers: doc.speakers,
    notCited: doc.notCited,
    path: doc.path,
    size: doc.size,
    web: doc.web,
  };
}

const byId = (docs: readonly CheckRecordDocument[]): CheckRecordDocument[] =>
  [...docs].sort((a, b) => a.id.localeCompare(b.id));

async function assertBulkReadParity(count: number): Promise<void> {
  const dataDir = await createTempDataFolder();
  startedBefore(dataDir);
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const { liveIds, liveHashes, deletedQueuedWebId, deletedReadyWebHash } = seedParityLibrary(
      db,
      count,
    );
    const documents = openDocumentsStore(db, dataDir);
    try {
      const subsetIds = [
        ...new Set(
          [liveIds[0], liveIds[Math.floor(count / 2)], liveIds[count - 1]].filter(
            (id): id is string => id !== undefined,
          ),
        ),
        deletedQueuedWebId,
        "missing-doc-id",
      ];
      const subsetHashes = [
        ...new Set(
          [liveHashes[0], liveHashes[Math.floor(count / 3)], liveHashes[count - 1]].filter(
            (hash): hash is string => hash !== undefined,
          ),
        ),
        deletedReadyWebHash,
        "missing-hash",
      ];

      // 1. Reading names: new `readingNames` vs pre-#4413 per-Document read and `reading().map(...)`.
      const expectedReadingAll = oldReadingNames(db);
      expect(expectedReadingAll.length).toBeGreaterThan(0);
      expect(documents.readingNames()).toEqual(expectedReadingAll);
      expect(documents.reading().map((each) => ({ name: each.name }))).toEqual(expectedReadingAll);

      const expectedReadingAllIds = oldReadingNames(db, liveIds);
      expect(documents.readingNames(liveIds)).toEqual(expectedReadingAllIds);
      expect(documents.reading(liveIds).map((each) => ({ name: each.name }))).toEqual(
        expectedReadingAllIds,
      );

      const expectedReadingSubset = oldReadingNames(db, subsetIds);
      expect(documents.readingNames(subsetIds)).toEqual(expectedReadingSubset);
      expect(documents.reading(subsetIds).map((each) => ({ name: each.name }))).toEqual(
        expectedReadingSubset,
      );

      expect(documents.readingNames([])).toEqual([]);

      // 2. Check-record fields: new `listForCheckRecord` / `listCheckRecordDocuments` vs per-row `webPageInfo`.
      const expectedRecordAll = oldCheckRecordDocuments(db);
      expect(expectedRecordAll).toHaveLength(count);
      expect(documents.listForCheckRecord()).toEqual(expectedRecordAll);
      expect(listCheckRecordDocuments(db)).toEqual(expectedRecordAll);
      expect(documents.list().map(projectCheckRecordDocument)).toEqual(expectedRecordAll);

      const allByIds = { ids: liveIds, hashes: [] as string[] };
      expect(byId(documents.listForCheckRecord(allByIds))).toEqual(byId(expectedRecordAll));

      const hashesOnly = { ids: [] as string[], hashes: subsetHashes };
      expect(byId(documents.listForCheckRecord(hashesOnly))).toEqual(
        byId(oldCheckRecordDocuments(db, hashesOnly)),
      );

      const bothRefs = { ids: subsetIds, hashes: subsetHashes };
      expect(byId(documents.listForCheckRecord(bothRefs))).toEqual(
        byId(oldCheckRecordDocuments(db, bothRefs)),
      );

      expect(documents.listForCheckRecord({ ids: [], hashes: [] })).toEqual([]);
    } finally {
      documents.close();
    }
  } finally {
    db.close();
  }
}

describe("PR #4413 follow-ups (#4411)", () => {
  test("a Citation inside a question block sends the live Document name after rename in both the chat beside the Note and a request made in the Note", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const seenPrompts: string[] = [];
    const models = scriptedModels(
      scriptedModel((call) => {
        if (call.question === undefined) seenPrompts.push(call.prompt);
        return { text: "Noted." };
      }),
    );
    const core = startCore(dataDir, {
      createChatModel: models.createChatModel,
      now: () => new Date(NOW),
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const file = await writeSourceFile(src, "Acme.md", "# Acme\n\nRevenue reached 42 million.");
      const [doc] = await addAndProcess(core, [file]);
      if (!doc) throw new Error("Expected doc");

      const mind = await core.createMind({ title: "Question Citation Note" });
      const client = await connectToMind(core, mind.id);
      const questionId = randomUUID();
      writeMind(client, [
        {
          type: QUESTION_BLOCK,
          attrs: { id: questionId },
          content: [text("Question cites revenue "), staleCitation(doc, "Acme"), text(".")],
        },
      ]);
      await client.settled();

      await core.renameDocument(doc.id, "Acme annual report");

      seenPrompts.length = 0;
      const conv = await core.askInConversation({
        mindId: mind.id,
        text: "What does the question cite?",
      });
      expect(conv.asked).toBe(true);
      if (!conv.asked) throw new Error("Expected conversation request to start");
      await answerEnded(core, conv.answerId);

      const mindBlock =
        seenPrompts.map((p) => /<mind[\s\S]*?<\/mind>/.exec(p)?.[0]).find(Boolean) ?? "";
      expect(mindBlock).toContain("Question cites revenue [Acme annual report, p. 1");
      expect(mindBlock).not.toContain("[Acme, p. 1");

      seenPrompts.length = 0;
      const askedDirect = await core.askQuestion({ mindId: mind.id, questionId });
      expect(askedDirect.asked).toBe(true);
      if (!askedDirect.asked) throw new Error("Expected in-Note question request to start");
      await answerEnded(core, askedDirect.answerId);

      const directPrompt = seenPrompts.join("\n\n");
      expect(directPrompt).toContain("Question cites revenue [Acme annual report, p. 1]");
      expect(directPrompt).not.toContain("[Acme, p. 1");

      const priorMind = await core.createMind({ title: "Prior Question Citation Note" });
      const priorClient = await connectToMind(core, priorMind.id);
      const priorQuestionId = randomUUID();
      const followUpQuestionId = randomUUID();
      writeMind(priorClient, [
        {
          type: QUESTION_BLOCK,
          attrs: { id: priorQuestionId },
          content: [text("Question cites revenue "), staleCitation(doc, "Acme"), text(".")],
        },
        {
          type: QUESTION_BLOCK,
          attrs: { id: followUpQuestionId },
          content: [text("What follows from that?")],
        },
      ]);
      await priorClient.settled();

      seenPrompts.length = 0;
      const askedFollowUp = await core.askQuestion({
        mindId: priorMind.id,
        questionId: followUpQuestionId,
      });
      expect(askedFollowUp.asked).toBe(true);
      if (!askedFollowUp.asked) throw new Error("Expected follow-up question request to start");
      await answerEnded(core, askedFollowUp.answerId);

      const followUpPrompt = seenPrompts.join("\n\n");
      expect(followUpPrompt).toContain("Question cites revenue [Acme annual report, p. 1");
      expect(followUpPrompt).not.toContain("[Acme, p. 1");
    } finally {
      core.close();
    }
  });

  test("a Citation inside an answer block sends the live Document name after rename in both the chat beside the Note and a request made in the Note", async () => {
    const dataDir = await createTempDataFolder();
    const src = await createSourceFolder();
    const seenPrompts: string[] = [];
    const models = scriptedModels(
      scriptedModel((call) => {
        if (call.question === undefined) seenPrompts.push(call.prompt);
        return { text: "Noted." };
      }),
    );
    const core = startCore(dataDir, {
      createChatModel: models.createChatModel,
      now: () => new Date(NOW),
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const file = await writeSourceFile(src, "Acme.md", "# Acme\n\nRevenue reached 42 million.");
      const [doc] = await addAndProcess(core, [file]);
      if (!doc) throw new Error("Expected doc");

      const mind = await core.createMind({ title: "Answer Citation Note" });
      const client = await connectToMind(core, mind.id);
      const answerId = randomUUID();
      writeMind(client, [
        {
          type: ANSWER_BLOCK,
          attrs: { id: answerId, status: "done" },
          content: [
            paragraph(
              randomUUID(),
              text("Answer cites revenue "),
              staleCitation(doc, "Acme"),
              text("."),
            ),
          ],
        },
      ]);
      await client.settled();

      await core.renameDocument(doc.id, "Acme annual report");

      seenPrompts.length = 0;
      const conv = await core.askInConversation({
        mindId: mind.id,
        text: "What does the answer cite?",
      });
      expect(conv.asked).toBe(true);
      if (!conv.asked) throw new Error("Expected conversation request to start");
      await answerEnded(core, conv.answerId);

      const mindBlock =
        seenPrompts.map((p) => /<mind[\s\S]*?<\/mind>/.exec(p)?.[0]).find(Boolean) ?? "";
      expect(mindBlock).toContain("Answer cites revenue [Acme annual report, p. 1");
      expect(mindBlock).not.toContain("[Acme, p. 1");

      const noteMind = await core.createMind({ title: "Answer Follow-up Note" });
      const noteClient = await connectToMind(core, noteMind.id);
      const firstQuestionId = randomUUID();
      const followUpQuestionId = randomUUID();
      writeMind(noteClient, [
        {
          type: QUESTION_BLOCK,
          attrs: { id: firstQuestionId },
          content: [text("What was revenue?")],
        },
        {
          type: ANSWER_BLOCK,
          attrs: { id: randomUUID(), questionId: firstQuestionId, status: "done" },
          content: [
            paragraph(
              randomUUID(),
              text("Answer cites revenue "),
              staleCitation(doc, "Acme"),
              text("."),
            ),
          ],
        },
        {
          type: QUESTION_BLOCK,
          attrs: { id: followUpQuestionId },
          content: [text("Summarize the earlier answer.")],
        },
      ]);
      await noteClient.settled();

      seenPrompts.length = 0;
      const asked = await core.askQuestion({ mindId: noteMind.id, questionId: followUpQuestionId });
      expect(asked.asked).toBe(true);
      if (!asked.asked) throw new Error("Expected in-Note question request to start");
      await answerEnded(core, asked.answerId);

      const notePrompt = seenPrompts.join("\n\n");
      expect(notePrompt).toContain("Answer cites revenue [Acme annual report, p. 1");
      expect(notePrompt).not.toContain("[Acme, p. 1");
    } finally {
      core.close();
    }
  });

  for (const count of [1, 500, 501] as const) {
    test(`readingNames and listForCheckRecord match the per-Document reads at ${count} Documents`, async () => {
      await assertBulkReadParity(count);
    });
  }

  test("readingNames and listForCheckRecord match the per-Document reads at 2,000 Documents", async () => {
    await assertBulkReadParity(2_000);
  });
});
