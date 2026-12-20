/**
 * Earlier Conversations stored before the built-in assistant's asking methods leave (#4689):
 * opening, listing, searching, renaming, moving, deleting, restoring, purging, locating, adding to
 * a Note (with scope carry and block origins), usual wait, startup recovery of unfinished calls,
 * cited version/page retention, Check again with stored unknown JSON fields, discarding a rejected
 * call-help follow-up, and leaving out an earlier example turn from another Note.
 */
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  type AnswerAnalysis,
  type AskedQuote,
  DATABASE_FILE,
  type MarkedCitation,
  type MarkedFigure,
  type MindFocus,
  type SearchScope,
} from "../../src/core";
import { indexText } from "../../src/core/conversations/search";
import { openDatabase } from "../../src/core/storage";
import { allOrigins } from "../../src/shared/blockOrigins";
import { conversationModelOf } from "../../src/shared/mindModel";
import { mindScopeOf, setMindScope } from "../../src/shared/mindScope";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { scriptedModel, scriptedModels } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { transcribingCore } from "../helpers/transcription";

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface SeedQuestion {
  id?: string;
  text: string;
  askedFromMindId?: string | null;
  folderAskedIn?: string | null;
  focus?: MindFocus | null;
  scope?: SearchScope | null;
  model?: { providerId: string; modelId: string } | null;
  quotes?: unknown[];
  createdAt?: string;
}

interface SeedAnswer {
  id?: string;
  questionId: string;
  text: string;
  model?: { providerId: string; modelId: string } | null;
  status?: string;
  citations?: unknown[];
  figures?: unknown[];
  analyses?: unknown[];
  toolCalls?: unknown[];
  steps?: Record<string, unknown> | null;
  createdAt?: string;
}

interface SeedConversation {
  id?: string;
  title?: string;
  autoTitle?: string;
  folderId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
  questions: SeedQuestion[];
  answers: SeedAnswer[];
}

function seedConversation(dataDir: string, spec: SeedConversation) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    const id = spec.id ?? randomUUID();
    const createdAt = spec.createdAt ?? "2026-03-01T10:00:00.000Z";
    const updatedAt = spec.updatedAt ?? createdAt;
    const title = spec.title ?? "";
    const autoTitle = spec.autoTitle ?? spec.questions[0]?.text ?? "Untitled";
    db.run(
      `INSERT INTO conversations (id, title, auto_title, folder_id, created_at, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, title, autoTitle, spec.folderId ?? null, createdAt, updatedAt, spec.deletedAt ?? null],
    );
    const conv = db.get<{ seq: number }>("SELECT seq FROM conversations WHERE id = ?", [id]);
    if (!conv) throw new Error("Conversation row missing.");
    db.run("INSERT INTO conversations_fts (rowid, text) VALUES (?, ?)", [
      BigInt(conv.seq),
      indexText(title || autoTitle),
    ]);

    let position = 0;
    const questionIds: string[] = [];
    const answerIds: string[] = [];

    for (const q of spec.questions) {
      position++;
      const qId = q.id ?? randomUUID();
      questionIds.push(qId);
      const at = q.createdAt ?? createdAt;
      db.run(
        `INSERT INTO conversation_messages (
           id, conversation_id, position, kind, text, asked_from_mind_id, folder_asked_in,
           focus, scope, provider_id, model_id, quotes, created_at, updated_at
         ) VALUES (?, ?, ?, 'question', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          qId,
          id,
          position,
          q.text,
          q.askedFromMindId ?? null,
          q.folderAskedIn === undefined ? "" : q.folderAskedIn,
          q.focus ? JSON.stringify(q.focus) : null,
          q.scope ? JSON.stringify(q.scope) : null,
          q.model?.providerId ?? null,
          q.model?.modelId ?? null,
          q.quotes ? JSON.stringify(q.quotes) : null,
          at,
          at,
        ],
      );
      const row = db.get<{ seq: number }>("SELECT seq FROM conversation_messages WHERE id = ?", [
        qId,
      ]);
      if (row) {
        db.run("INSERT INTO conversation_messages_fts (rowid, text) VALUES (?, ?)", [
          BigInt(row.seq),
          indexText(q.text),
        ]);
      }
      for (const a of spec.answers.filter((each) => each.questionId === qId)) {
        position++;
        const aId = a.id ?? randomUUID();
        answerIds.push(aId);
        const aAt = a.createdAt ?? at;
        db.run(
          `INSERT INTO conversation_messages (
             id, conversation_id, position, kind, question_id, text, provider_id, model_id,
             status, citations, figures, analyses, tool_calls, steps, created_at, updated_at
           ) VALUES (?, ?, ?, 'answer', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            aId,
            id,
            position,
            a.questionId,
            a.text,
            a.model?.providerId ?? null,
            a.model?.modelId ?? null,
            a.status ?? "done",
            JSON.stringify(a.citations ?? []),
            JSON.stringify(a.figures ?? []),
            JSON.stringify(a.analyses ?? []),
            JSON.stringify(a.toolCalls ?? []),
            a.steps ? JSON.stringify(a.steps) : null,
            aAt,
            aAt,
          ],
        );
        const aRow = db.get<{ seq: number }>("SELECT seq FROM conversation_messages WHERE id = ?", [
          aId,
        ]);
        if (aRow) {
          db.run("INSERT INTO conversation_messages_fts (rowid, text) VALUES (?, ?)", [
            BigInt(aRow.seq),
            indexText(a.text),
          ]);
        }
      }
    }
    return { id, questionIds, answerIds };
  } finally {
    db.close();
  }
}

const documentsScope = (...documentIds: string[]): SearchScope => ({
  folderIds: [],
  tagIds: [],
  documentIds,
});

const messageRef = (conversationId: string, messageId: string) => ({
  artifactKind: "conversation" as const,
  artifactId: conversationId,
  anchor: { kind: "message" as const, messageId },
});

describe("Earlier Conversations after the built-in asking cut (#4689)", { timeout: 60_000 }, () => {
  test("list filters by Folder, search finds English and Chinese words and titles, rename and move update and undo", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    try {
      const finance = await core.createLibraryGroup({ name: "Finance", description: "" });
      const legal = await core.createLibraryGroup({ name: "Legal", description: "" });

      const q1 = randomUUID();
      const q2 = randomUUID();
      const q3 = randomUUID();
      const c1 = seedConversation(dataDir, {
        autoTitle: "Spring tides",
        folderId: finance.id,
        createdAt: "2026-03-01T10:00:00.000Z",
        updatedAt: "2026-03-01T10:00:00.000Z",
        questions: [{ id: q1, text: "When are spring tides?" }],
        answers: [{ questionId: q1, text: "Spring tides happen at new and full moon." }],
      });
      const c2 = seedConversation(dataDir, {
        autoTitle: "租约条款",
        folderId: null,
        createdAt: "2026-03-02T10:00:00.000Z",
        updatedAt: "2026-03-02T10:00:00.000Z",
        questions: [{ id: q2, text: "租约里的押金是多少？" }],
        answers: [{ questionId: q2, text: "押金为两个月租金，退租时返还。" }],
      });
      const c3 = seedConversation(dataDir, {
        autoTitle: "Margin note",
        folderId: legal.id,
        createdAt: "2026-03-03T10:00:00.000Z",
        updatedAt: "2026-03-03T10:00:00.000Z",
        questions: [{ id: q3, text: "What was the gross margin?" }],
        answers: [{ questionId: q3, text: "Gross margin reached 42 percent." }],
      });

      // list: all, by folder, unfiled, invalid options
      expect((await core.listConversations()).map((each) => each.id)).toEqual([
        c3.id,
        c2.id,
        c1.id,
      ]);
      expect(
        (await core.listConversations({ folderId: finance.id })).map((each) => each.id),
      ).toEqual([c1.id]);
      expect((await core.listConversations({ folderId: null })).map((each) => each.id)).toEqual([
        c2.id,
      ]);
      await expect(
        core.listConversations({ folderId: "" } as unknown as { folderId: string }),
      ).rejects.toThrow();

      // search: English, Chinese, empty, and title
      const english = await core.searchConversations("spring moon");
      expect(english).toHaveLength(1);
      expect(english[0]?.conversation.id).toBe(c1.id);
      expect(english[0]?.messages.length).toBeGreaterThanOrEqual(1);

      const chinese = await core.searchConversations("押金");
      expect(chinese).toHaveLength(1);
      expect(chinese[0]?.conversation.id).toBe(c2.id);
      expect(chinese[0]?.messages[0]?.excerpt).toContain("押金");

      expect(await core.searchConversations("   ")).toEqual([]);
      expect(await core.searchConversations("nonexistenttermxyz")).toEqual([]);

      // rename: gives User's title, searchable by title, empty clears back to autoTitle
      const renamed = await core.renameConversation(c1.id, "  Harbour tides  ");
      expect(renamed.title).toBe("Harbour tides");
      expect(renamed.autoTitle).toBe("Spring tides");
      const byTitle = await core.searchConversations("Harbour");
      expect(byTitle).toHaveLength(1);
      expect(byTitle[0]?.conversation.id).toBe(c1.id);
      expect(byTitle[0]?.titleHighlights.length).toBeGreaterThan(0);

      const cleared = await core.renameConversation(c1.id, "   ");
      expect(cleared.title).toBe("");
      await expect(core.renameConversation(c1.id, 123 as unknown as string)).rejects.toThrow();

      // move: moves between Folders and no-op when already there
      await core.moveToFolder({ conversationIds: [c1.id, c2.id], folderId: legal.id });
      expect(
        (await core.listConversations({ folderId: legal.id })).map((each) => each.id).sort(),
      ).toEqual([c1.id, c2.id, c3.id].sort());
      await core.moveToFolder({ conversationIds: [c1.id], folderId: legal.id });
      expect(await core.listConversations({ folderId: finance.id })).toEqual([]);
    } finally {
      core.close();
    }
  });

  test("delete, restore, Folder restore, permanent purge, locateReference, and revertDocumentTags", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    try {
      const folder = await core.createLibraryGroup({ name: "Projects", description: "" });
      const qId = randomUUID();
      const aId = randomUUID();
      const c = seedConversation(dataDir, {
        title: "Board brief",
        folderId: folder.id,
        questions: [{ id: qId, text: "Key risks?" }],
        answers: [{ id: aId, questionId: qId, text: "Supply chain concentration." }],
      });

      // locateReference: live -> deleted -> restored -> purged
      expect(await core.resolveReference(messageRef(c.id, aId))).toMatchObject({
        status: "available",
        name: "Board brief",
      });
      expect(await core.resolveReference(messageRef(c.id, randomUUID()))).toMatchObject({
        status: "gone",
      });

      // Delete and restore conversation
      await core.deleteConversation(c.id);
      expect(await core.listConversations()).toEqual([]);
      expect(await core.resolveReference(messageRef(c.id, aId))).toMatchObject({
        status: "deleted",
        name: "Board brief",
      });

      const deleted = await core.listDeleted();
      const convEntry = deleted.find((item) => item.kind === "conversation" && item.id === c.id);
      expect(convEntry).toBeDefined();
      await core.restore([{ kind: "conversation", id: c.id }]);
      expect((await core.listConversations()).map((each) => each.id)).toEqual([c.id]);
      expect(await core.resolveReference(messageRef(c.id, aId))).toMatchObject({
        status: "available",
        name: "Board brief",
      });

      // Delete Folder -> conversation moves to Not in a Folder -> restore Folder -> returns to Folder
      await core.deleteLibraryGroup(folder.id);
      expect((await core.listConversations())[0]?.folderId).toBeNull();
      await core.restore([{ kind: "folder", id: folder.id }]);
      expect((await core.listConversations())[0]?.folderId).toBe(folder.id);

      // Permanently delete conversation -> messages, FTS, and titles purged; resolveReference says gone
      await core.deleteConversation(c.id);
      await core.deletePermanently([{ kind: "conversation", id: c.id }]);
      expect(await core.listDeleted()).toEqual([]);
      expect(await core.searchConversations("Supply")).toEqual([]);
      expect(await core.searchConversations("Board")).toEqual([]);
      expect(await core.resolveReference(messageRef(c.id, aId))).toMatchObject({
        status: "gone",
      });
      expect(
        queryDatabase<{ id: string }>(
          dataDir,
          "SELECT id FROM conversation_messages WHERE conversation_id = ?",
          [c.id],
        ),
      ).toEqual([]);
      expect(
        queryDatabase<{ title: string; auto_title: string }>(
          dataDir,
          "SELECT title, auto_title FROM conversations WHERE id = ?",
          [c.id],
        ),
      ).toEqual([{ title: "", auto_title: "" }]);

      // Tags: revertDocumentTags and permanent Tag purge
      const sources = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Policy.md", "# Policy\n\nAll trips need sign-off."),
      ]);
      if (!doc) throw new Error("Document wasn't added.");
      const tag = await core.createTag({ name: "Travel", description: "" });
      const tagsOfDoc = async () =>
        (await core.listDocuments()).find((each) => each.id === doc.id)?.tags.map((t) => t.tagId) ??
        [];
      await core.addTagToDocuments([doc.id], tag.id);
      expect(await tagsOfDoc()).toEqual([tag.id]);

      await core.revertDocumentTags([{ documentId: doc.id, tagId: tag.id, link: null }]);
      expect(await tagsOfDoc()).toEqual([]);
      await core.revertDocumentTags([
        {
          documentId: doc.id,
          tagId: tag.id,
          link: { source: "user", confidence: null, needsReview: false },
        },
      ]);
      expect(await tagsOfDoc()).toEqual([tag.id]);

      await core.deleteTag(tag.id);
      await core.deletePermanently([{ kind: "tag", id: tag.id }]);
      expect(await tagsOfDoc()).toEqual([]);
      expect(
        queryDatabase<{ tag_id: string }>(
          dataDir,
          "SELECT tag_id FROM document_tags WHERE tag_id = ?",
          [tag.id],
        ),
      ).toEqual([]);
    } finally {
      core.close();
    }
  });

  test("reads stored quotes (text, paged, table, picture), focus, steps, coverage, uncited checks, claimed tools, and conversationModelOf", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const q1Id = randomUUID();
      const a1Id = randomUUID();
      const q2Id = randomUUID();
      const a2Id = randomUUID();
      const docId = randomUUID();

      const validQuotes: AskedQuote[] = [
        {
          documentId: docId,
          documentName: "Report.pdf",
          quote: "Revenue rose 12%.",
          pageFrom: 2,
          pageTo: 2,
          location: { kind: "page", from: 2, to: 2 },
        },
        {
          documentId: docId,
          documentName: "Sheet.xlsx",
          quote: "Q1 revenue",
          pageFrom: null,
          pageTo: null,
          location: null,
          pick: "rows",
          table: {
            header: ["Quarter", "Revenue"],
            rows: [["Q1", "120"]],
            rowLabels: ["2"],
          },
        },
        {
          documentId: docId,
          documentName: "Chart.pdf",
          quote: "",
          pageFrom: 3,
          pageTo: 3,
          location: { kind: "page", from: 3, to: 3 },
          pick: "area",
          picture: { src: PNG_1X1, width: 1, height: 1 },
        },
      ];

      const conv = seedConversation(dataDir, {
        title: "Full stored fields",
        questions: [
          {
            id: q1Id,
            text: "Inspect these quotes",
            focus: { selection: "Revenue", blockIds: ["blk-1"], pictures: ["pic-1"] },
            model: { providerId: "prov-1", modelId: "model-a" },
            quotes: [
              ...validQuotes,
              // Malformed entries that tolerant readers drop
              {
                documentId: "",
                documentName: "Bad",
                quote: "x",
                pageFrom: 1,
                pageTo: 1,
                location: null,
              },
              {
                documentId: docId,
                documentName: "BadPic",
                quote: "",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                picture: { src: "https://not-data", width: 0, height: 1 },
              },
              {
                documentId: docId,
                documentName: "BadTable",
                quote: "x",
                pageFrom: 1,
                pageTo: 1,
                location: null,
                table: { header: [123], rows: [] },
              },
            ],
          },
          {
            id: q2Id,
            text: "Second turn",
            model: { providerId: "prov-2", modelId: "model-b" },
          },
        ],
        answers: [
          {
            id: a1Id,
            questionId: q1Id,
            text: "Revenue rose 12%.",
            model: { providerId: "prov-1", modelId: "model-a" },
            steps: {
              sentAt: "2026-03-01T10:00:00.000Z",
              finishedAt: "2026-03-01T10:00:02.000Z",
              firstWordMs: 1200,
              phases: [{ phase: "answering", at: "2026-03-01T10:00:00.500Z" }],
              reasoning: { summary: "Checked revenue line.", ms: 400 },
              readShare: 0.75,
              careful: true,
              unbackedClaims: ["made", "not-a-claim"],
              unbackedCommands: ["privacy", "not-a-command"],
              unrunTools: ["calculate", "not-a-tool"],
              calculateUnavailable: true,
              askedAgainFor: ["search"],
              example: true,
              uncitedChecks: [
                {
                  sentence: "Margins doubled.",
                  check: "unsupported",
                  verdict: "Nothing states margins doubled.",
                  judgedAt: "2026-03-01T10:00:03.000Z",
                },
                {
                  sentence: "Bad check",
                  check: "unknown",
                  verdict: "x",
                  judgedAt: "2026-03-01T10:00:03.000Z",
                },
              ],
              coverage: {
                kind: "named",
                used: [{ id: docId, name: "Report.pdf" }, { bad: true }],
                rest: ["Annex.pdf", 42],
              },
              writtenFrom: { documents: 2, total: 5 },
            },
          },
          {
            id: a2Id,
            questionId: q2Id,
            text: "Done.",
            model: { providerId: "prov-2", modelId: "model-b" },
          },
        ],
      });

      const content = await core.getConversation(conv.id);
      const q1 = content.messages.find((m) => m.id === q1Id);
      expect(q1?.kind).toBe("question");
      if (q1?.kind !== "question") throw new Error("Expected question");
      expect(q1.focus).toEqual({ selection: "Revenue", blockIds: ["blk-1"], pictures: ["pic-1"] });
      expect(q1.quotes).toEqual(validQuotes);

      const a1 = content.messages.find((m) => m.id === a1Id);
      expect(a1?.kind).toBe("answer");
      if (a1?.kind !== "answer") throw new Error("Expected answer");
      expect(a1.steps).toMatchObject({
        reasoning: { summary: "Checked revenue line.", ms: 400 },
        readShare: 0.75,
        careful: true,
        unbackedClaims: ["made"],
        unbackedCommands: ["privacy"],
        unrunTools: ["calculate"],
        calculateUnavailable: true,
        askedAgainFor: ["search"],
        example: true,
        uncitedChecks: [
          {
            sentence: "Margins doubled.",
            check: "unsupported",
            verdict: "Nothing states margins doubled.",
            judgedAt: "2026-03-01T10:00:03.000Z",
          },
        ],
        coverage: {
          kind: "named",
          used: [{ id: docId, name: "Report.pdf" }],
          rest: ["Annex.pdf"],
        },
        writtenFrom: { documents: 2, total: 5 },
      });

      // conversationModelOf picks the last Question's model, or null when empty
      expect(conversationModelOf(content.messages)).toEqual({
        providerId: "prov-2",
        modelId: "model-b",
      });
      expect(conversationModelOf([])).toBeNull();
    } finally {
      core.close();
    }
  });

  test("startup recovers unfinished self-checks and window commands in stored tool_calls", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    first.close();

    const qId = randomUUID();
    const aId = randomUUID();
    const conv = seedConversation(dataDir, {
      questions: [{ id: qId, text: "Check and organize" }],
      answers: [
        {
          id: aId,
          questionId: qId,
          text: "Started.",
          toolCalls: [
            {
              id: "call-check",
              tool: "edit_mind",
              status: "done",
              mindChange: {
                mindId: "m-1",
                mindName: "Memo",
                request: "r-1",
                proposals: 1,
                selfCheck: {
                  cited: 4,
                  checkable: 4,
                  checked: 1,
                  leftOut: 1,
                  found: 1,
                  unsupported: 0,
                  contradicted: 0,
                  failed: 0,
                  running: true,
                },
              },
            },
            {
              id: "call-cmd",
              tool: "organize_library",
              status: "done",
              command: { command: "Organize", window: { running: true } },
            },
          ],
        },
      ],
    });

    const reopened = startCore(dataDir);
    try {
      const content = await reopened.getConversation(conv.id);
      const answer = content.messages.find((m) => m.id === aId);
      expect(answer?.kind).toBe("answer");
      if (answer?.kind !== "answer") throw new Error("Expected answer");
      expect(answer.toolCalls[0]?.mindChange?.selfCheck).toEqual({
        cited: 4,
        checkable: 4,
        checked: 1,
        leftOut: 1,
        found: 1,
        unsupported: 0,
        contradicted: 0,
        failed: 2,
      });
      expect(answer.toolCalls[1]).toMatchObject({
        id: "call-cmd",
        status: "failed",
        commandProblem: {
          command: "Organize",
          wording: { key: "commands.window.unfinished", values: { command: "Organize" } },
        },
      });
      expect(answer.toolCalls[1]?.command).toBeUndefined();
    } finally {
      reopened.close();
    }
  });

  test("usualAnswerWait returns null with fewer than three prior answers and the median in whole seconds once three exist", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const model = { providerId: "prov-wait", modelId: "fast-model" };
      const waits = [10_000, 30_000, 20_000, 40_000];
      const answerIds: string[] = [];
      for (const [i, ms] of waits.entries()) {
        const qId = randomUUID();
        const aId = randomUUID();
        seedConversation(dataDir, {
          createdAt: `2026-03-0${i + 1}T10:00:00.000Z`,
          questions: [{ id: qId, text: `Question ${i}`, model }],
          answers: [
            {
              id: aId,
              questionId: qId,
              text: `Answer ${i}`,
              model,
              steps: {
                sentAt: `2026-03-0${i + 1}T10:00:00.000Z`,
                finishedAt: `2026-03-0${i + 1}T10:00:10.000Z`,
                firstWordMs: ms,
                phases: [],
                reasoning: null,
              },
            },
          ],
        });
        answerIds.push(aId);
      }

      // Excluding answerIds[3] leaves [10s, 30s, 20s] -> median 20s
      expect(await core.usualAnswerWait(answerIds[3] as string)).toBe(20);

      // A model with only one answer gets null
      const qSolo = randomUUID();
      const aSolo = randomUUID();
      seedConversation(dataDir, {
        questions: [{ id: qSolo, text: "Solo", model: { providerId: "other", modelId: "m" } }],
        answers: [
          {
            id: aSolo,
            questionId: qSolo,
            text: "Solo answer",
            model: { providerId: "other", modelId: "m" },
          },
        ],
      });
      expect(await core.usualAnswerWait(aSolo)).toBeNull();
    } finally {
      core.close();
    }
  });

  test("addToNote carries an earlier Answer's Search scope and Block origins to the Note, and undoAddToNote takes both back", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const sources = await createSourceFolder();
      const [own, other] = await addAndProcess(core, [
        await writeSourceFile(sources, "Own.md", "Revenue was $12 million."),
        await writeSourceFile(sources, "Other.md", "Revenue was $9 million."),
      ]);
      if (!own || !other) throw new Error("Documents weren't added.");

      const qId = randomUUID();
      const aId = randomUUID();
      const conv = seedConversation(dataDir, {
        title: "Revenue check",
        questions: [{ id: qId, text: "What was revenue?", scope: documentsScope(own.id) }],
        answers: [{ id: aId, questionId: qId, text: "Revenue was $12 million." }],
      });

      const origin = { from: messageRef(conv.id, aId), question: "What was revenue?" };
      const blocks = [
        { type: "paragraph", content: [{ type: "text", text: "Revenue was $12 million." }] },
      ];

      const mind = await core.createMind({ title: "Summary" });
      const added = await core.addToNote({ mindId: mind.id, blocks, origin, model: null });
      const client = await connectToMind(core, mind.id);
      expect(mindScopeOf(client.doc)).toEqual(documentsScope(own.id));
      expect(allOrigins(client.doc).get(added.blockIds[0] ?? "")).toEqual(origin);
      expect(await core.listNoteConversations()).toEqual([
        { mindId: mind.id, conversationId: conv.id },
      ]);

      // Undo takes back both the carried scope and the origin
      await core.undoAddToNote({ mindId: mind.id, blockIds: added.blockIds });
      expect(mindScopeOf((await connectToMind(core, mind.id)).doc)).toBeNull();
      expect(await core.listNoteConversations()).toEqual([]);

      // When the User changes the Note's scope after adding, Undo leaves the User's chosen scope
      const again = await core.addToNote({ mindId: mind.id, blocks, origin, model: null });
      setMindScope(client.doc, documentsScope(other.id));
      await client.settled();
      await core.undoAddToNote({ mindId: mind.id, blockIds: again.blockIds });
      expect(mindScopeOf((await connectToMind(core, mind.id)).doc)).toEqual(
        documentsScope(other.id),
      );
    } finally {
      core.close();
    }
  });

  test("keeps cited Document versions referenced by an earlier Conversation's citations, figures, unit statements, and analyses", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const sources = await createSourceFolder();
      const figPath = await writeSourceFile(
        sources,
        "Fig.pdf",
        buildPdf([{ lines: ["Figure input is 4."] }]),
      );
      const unitPath = await writeSourceFile(
        sources,
        "Unit.pdf",
        buildPdf([{ lines: ["All figures in meters."] }]),
      );
      const rangePath = await writeSourceFile(
        sources,
        "Range.pdf",
        buildPdf([{ lines: ["Range row value is 10."] }]),
      );
      const [figDoc, unitDoc, rangeDoc] = await addAndProcess(core, [figPath, unitPath, rangePath]);
      if (!figDoc?.contentHash || !unitDoc?.contentHash || !rangeDoc?.contentHash) {
        throw new Error("PDFs weren't processed.");
      }
      const oldFigHash = figDoc.contentHash;
      const oldUnitHash = unitDoc.contentHash;
      const oldRangeHash = rangeDoc.contentHash;

      const cite = (doc: { id: string; name: string }, contentHash: string, quote: string) => ({
        passageId: "p-1",
        documentId: doc.id,
        documentName: doc.name,
        contentHash,
        quote,
        pageFrom: 1,
        pageTo: 1,
        location: { kind: "page" as const, from: 1, to: 1 },
        check: "found" as const,
        checkReason: null,
      });

      const figure: MarkedFigure = {
        marker: 1,
        label: "Doubled tide",
        shown: "8",
        show: { language: "en", as: null, decimals: null, scale: null },
        value: 8,
        formula: "a * 2",
        unit: { kind: "plain" },
        approximate: false,
        literals: [],
        engine: 1,
        written: null,
        inputs: [
          {
            name: "a",
            label: "Input a",
            citation: cite(figDoc, oldFigHash, "Figure input is 4."),
            number: {
              chars: "4",
              at: 16,
              value: 4,
              scale: 1,
              scaleWord: null,
              unit: { kind: "plain" },
              decimals: 0,
              approximate: false,
              reading: null,
            },
            cell: null,
            unitStatement: {
              citation: cite(unitDoc, oldUnitHash, "All figures in meters."),
              scale: 1,
              scaleWord: null,
              currency: null,
            },
          },
        ],
      };

      const firstInput = figure.inputs[0];
      if (!firstInput) throw new Error("Missing figure input.");
      const analysis: AnswerAnalysis = {
        number: 1,
        title: "Tide check",
        language: "python",
        code: "print(4)",
        inputs: [
          {
            kind: "range",
            name: "r",
            sha256: "b".repeat(64),
            range: "A1:A1",
            citation: cite(rangeDoc, oldRangeHash, "Range row value is 10."),
            rows: 1,
            columns: 1,
            rowCount: 1,
            cut: false,
          },
          { kind: "figure", name: "f", sha256: "a".repeat(64), input: firstInput },
        ],
        versions: null,
        codeSha256: "c".repeat(64),
        outputSha256: "d".repeat(64),
        end: { kind: "done" },
        output: {
          steps: [],
          results: [],
          charts: [],
          merges: [],
          notNumbers: [],
          literals: [],
          printed: "",
          cut: {
            figures: 0,
            tables: 0,
            charts: 0,
            pictures: 0,
            steps: 0,
            merges: 0,
            notNumbers: 0,
            literals: 0,
            printed: false,
          },
        },
        ms: 10,
        ranAt: "2026-03-01T10:00:00.000Z",
        markers: { figures: [], tables: [], charts: [] },
      };

      const qId = randomUUID();
      seedConversation(dataDir, {
        questions: [{ id: qId, text: "How high?" }],
        answers: [
          {
            questionId: qId,
            text: "Tides rise 8 meters.",
            citations: [],
            figures: [figure],
            analyses: [analysis],
          },
        ],
      });

      // Updating all three files triggers version retention (`eachCitation`, `addInput`, `addCitedUnits`)
      await writeFile(figPath, buildPdf([{ lines: ["Figure input is 5."] }]));
      await writeFile(unitPath, buildPdf([{ lines: ["All figures in feet."] }]));
      await writeFile(rangePath, buildPdf([{ lines: ["Range row value is 20."] }]));
      await core.reconcileDocuments();
      await waitForProcessing(core, [figDoc.id, unitDoc.id, rangeDoc.id]);

      const oldFig = await core.readVersionText({
        documentId: figDoc.id,
        contentHash: oldFigHash,
        pageFrom: 1,
        pageTo: 1,
      });
      const oldUnit = await core.readVersionText({
        documentId: unitDoc.id,
        contentHash: oldUnitHash,
        pageFrom: 1,
        pageTo: 1,
      });
      const oldRange = await core.readVersionText({
        documentId: rangeDoc.id,
        contentHash: oldRangeHash,
        pageFrom: 1,
        pageTo: 1,
      });
      expect(oldFig?.pages[0]?.text).toContain("Figure input is 4.");
      expect(oldUnit?.pages[0]?.text).toContain("All figures in meters.");
      expect(oldRange?.pages[0]?.text).toContain("Range row value is 10.");

      // Permanently deleting Documents cited by an earlier Conversation keeps their cited page text (`eachCitation`, `addInput`, `addCitedUnits`)
      await core.deleteDocument(figDoc.id);
      await core.deleteDocument(unitDoc.id);
      await core.deleteDocument(rangeDoc.id);
      await core.deletePermanently([
        { kind: "document", id: figDoc.id },
        { kind: "document", id: unitDoc.id },
        { kind: "document", id: rangeDoc.id },
      ]);
      const keptPagesOf = (documentId: string, contentHash: string) =>
        queryDatabase<{ page: number; text: string }>(
          dataDir,
          "SELECT page, text FROM document_pages WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL",
          [documentId, contentHash],
        );
      expect(keptPagesOf(figDoc.id, oldFigHash)).toEqual([
        expect.objectContaining({ page: 1, text: expect.stringContaining("Figure input is 4.") }),
      ]);
      expect(keptPagesOf(unitDoc.id, oldUnitHash)).toEqual([
        expect.objectContaining({
          page: 1,
          text: expect.stringContaining("All figures in meters."),
        }),
      ]);
      expect(keptPagesOf(rangeDoc.id, oldRangeHash)).toEqual([
        expect.objectContaining({
          page: 1,
          text: expect.stringContaining("Range row value is 10."),
        }),
      ]);
    } finally {
      core.close();
    }
  });

  test("checkAnswerAgain writes uncitedChecks while preserving unknown future fields in phases, coverage, and uncitedChecks", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const model = scriptedModel(() => ({ text: "" }), {
      generate: (call) => {
        const entries = [
          ...call.prompt.matchAll(
            /<sentence number="(\d+)"( uncited="true")?>\n([\s\S]*?)\n<\/sentence>/g,
          ),
        ].map(([, number, uncited]) => {
          const base = { number: Number(number), roles: "same", time: "same", quoted: "states" };
          if (!uncited) return { ...base, kind: "fact", verdict: "supported", says: null };
          return {
            ...base,
            kind: "fact",
            verdict: "contradicted",
            says: "The read Passages do not state the unbacked claim.",
          };
        });
        return { text: JSON.stringify({ sentences: entries }) };
      },
    });
    const core = startCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
    });
    try {
      const provider = await core.saveChatProvider({
        kind: "ollama",
        modelId: "local-model",
      });
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Tides.md",
          "Spring tides happen at new moon and full moon.",
        ),
      ]);
      if (!doc?.contentHash) throw new Error("Document wasn't processed.");

      const passages = await core.searchPassages("spring tides");
      const passageId = passages[0]?.passageId;
      if (!passageId) throw new Error("No passage found.");
      const qId = randomUUID();
      const aId = randomUUID();
      const citation: MarkedCitation = {
        marker: 1,
        passageId,
        documentId: doc.id,
        documentName: doc.name,
        contentHash: doc.contentHash,
        quote: "Spring tides happen at new moon and full moon.",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        check: "not-checked",
        checkReason: null,
      };
      const uncitedLine = "Harbour depth fell by 40 percent last winter.";
      const conv = seedConversation(dataDir, {
        questions: [
          {
            id: qId,
            text: "When are spring tides?",
            model: { providerId: provider.id, modelId: "local-model" },
          },
        ],
        answers: [
          {
            id: aId,
            questionId: qId,
            text: `Spring tides happen at new moon [^1]. ${uncitedLine}`,
            model: { providerId: provider.id, modelId: "local-model" },
            citations: [citation],
            steps: {
              sentAt: "2026-03-01T10:00:00.000Z",
              finishedAt: "2026-03-01T10:00:02.000Z",
              phases: [
                { phase: "writing", at: "2026-03-01T10:00:00.500Z", futurePhaseKey: "keep-me" },
                { phase: "future-post-phase", at: "2026-03-01T10:00:03.000Z", extra: 7 },
              ],
              reasoning: null,
              readPassages: [passageId],
              coverage: {
                kind: "named",
                used: [{ id: doc.id, name: doc.name, futureUsedFlag: true }],
                rest: [],
                futureCoverageFlag: "preserved",
              },
              uncitedChecks: [
                {
                  sentence: uncitedLine,
                  check: "unsupported",
                  verdict: "Older verdict.",
                  judgedAt: "2026-03-01T10:00:02.500Z",
                  futureUncitedFlag: "keep-uncited",
                },
              ],
              futureTopLevel: "intact",
            },
          },
        ],
      });

      await core.checkAnswerAgain({ conversationId: conv.id, answerId: aId });
      expect(model.doGenerateCalls.length).toBeGreaterThan(0);

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const row = db.get<{ steps: string }>(
          "SELECT steps FROM conversation_messages WHERE id = ?",
          [aId],
        );
        const raw = JSON.parse(row?.steps ?? "{}") as Record<string, unknown>;
        expect(raw.futureTopLevel).toBe("intact");
        expect(raw.phases).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ phase: "writing", futurePhaseKey: "keep-me" }),
            expect.objectContaining({ phase: "future-post-phase", extra: 7 }),
          ]),
        );
        expect(raw.coverage).toMatchObject({
          futureCoverageFlag: "preserved",
          used: [expect.objectContaining({ id: doc.id, futureUsedFlag: true })],
        });
        expect(raw.uncitedChecks).toEqual([
          expect.objectContaining({
            sentence: uncitedLine,
            check: "contradicted",
            verdict: "The read Passages do not state the unbacked claim.",
            futureUncitedFlag: "keep-uncited",
          }),
        ]);
      } finally {
        db.close();
      }
    } finally {
      core.close();
    }
  });

  test("askMeetingQuestion discards a follow-up without changing updatedAt when no model is ready, and leaves out an earlier example turn from another Note", async () => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const model = scriptedModel(() => ({ text: "Live call answer." }));
    const { core } = await transcribingCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
      adapters: { now: clock.now },
    });
    try {
      const otherNote = await core.createMind({ title: "Example Note" });
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });

      const qEx = randomUUID();
      const aEx = randomUUID();
      const originalUpdatedAt = "2026-03-01T10:00:00.000Z";
      const conv = seedConversation(dataDir, {
        createdAt: originalUpdatedAt,
        updatedAt: originalUpdatedAt,
        questions: [
          { id: qEx, text: "Example question from other note?", askedFromMindId: otherNote.id },
        ],
        answers: [
          {
            id: aEx,
            questionId: qEx,
            text: "Example written-in-advance answer.",
            steps: {
              sentAt: null,
              finishedAt: originalUpdatedAt,
              phases: [],
              reasoning: null,
              example: true,
            },
          },
        ],
      });

      const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      const waitFinish = async (
        ask: () => Promise<Awaited<ReturnType<typeof core.askMeetingQuestion>>>,
      ) => {
        const ended = new Set<string>();
        const off = core.on("answer.finished", ({ answerId }) => ended.add(answerId));
        const res = await ask();
        expect(res.asked).toBe(true);
        if (!res.asked) throw new Error("Expected call question to be asked");
        await vi.waitFor(() => {
          expect(ended.has(res.answerId)).toBe(true);
        });
        off();
        return res;
      };

      // Bind the meeting to the existing conversation via askMeetingHelp({ conversationId }),
      // then ask a typed question in that same conversation: the example turn from another Note
      // is excluded from what the model receives (`withoutExample`).
      await waitFinish(() =>
        core.askMeetingHelp({ meetingId: meeting.id, kind: "answer", conversationId: conv.id }),
      );
      const callsBeforeTyped = model.doStreamCalls.length;
      await waitFinish(() =>
        core.askMeetingQuestion({ meetingId: meeting.id, text: "What did they say?" }),
      );
      const typedCalls = JSON.stringify(model.doStreamCalls.slice(callsBeforeTyped));
      expect(typedCalls).toContain("What did they say?");
      expect(typedCalls).not.toContain("Example question from other note?");
      expect(typedCalls).not.toContain("Example written-in-advance answer.");

      const updatedBeforeReject = (await core.getConversation(conv.id)).conversation.updatedAt;
      const countBeforeReject = (await core.getConversation(conv.id)).messages.length;

      // Remove the provider and advance the clock: a follow-up askMeetingQuestion fails readiness
      // and discards its turn, restoring the conversation's updatedAt (`discard`).
      await core.deleteChatProvider(provider.id);
      clock.advance(60_000);
      const rejected = await core.askMeetingQuestion({
        meetingId: meeting.id,
        text: "One more question?",
      });
      expect(rejected.asked).toBe(false);
      const afterDiscard = await core.getConversation(conv.id);
      expect(afterDiscard.conversation.updatedAt).toBe(updatedBeforeReject);
      expect(afterDiscard.messages).toHaveLength(countBeforeReject);
    } finally {
      core.close();
    }
  });
});
