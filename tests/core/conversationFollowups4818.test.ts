/**
 * Regression tests for #4818 security/reach guards:
 * 1. Stored reply Citations never skip the reach check when `citationsOf` is omitted
 *    (both `hydrateTurnRows` and `createStoredTurns().turnForCheck`).
 * 2. Moving a cited Document out of the Note's reach and then behind a wall hides the stored
 *    reply's Citation both times (holds the `usable(inScope, targetDocumentId)` check in
 *    `citationsNow.ts`).
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createStoredTurns } from "../../src/core/agents/ownAiConversations/storedTurns";
import { hydrateTurnRows, type TurnRow } from "../../src/core/agents/ownAiTurnHydrate";
import { parseTurnSteps, persistedStepsOf } from "../../src/core/agents/persistedSteps";
import {
  createReplyMarkerParser,
  type MarkerEvent,
} from "../../src/core/agents/replyWritingMarker";
import { ALL_SHARED_ID, type NoteCitation, type NoteStep } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const STORED_CITATION: NoteCitation = {
  token: "stored01",
  documentName: "Harbour.md",
  quote: "The 07:40 ferry crossing departs from Pier 2.",
  citation: {
    passageId: "p-1",
    documentId: "doc-1",
    documentName: "Harbour.md",
    contentHash: "hash-1",
    pageFrom: null,
    pageTo: null,
    location: null,
    quote: "The 07:40 ferry crossing departs from Pier 2.",
    check: "found",
    checkReason: null,
  },
};

function makeTurnRow(overrides: Partial<TurnRow> = {}): TurnRow {
  return {
    id: "turn-1",
    conversation_id: "conv-1",
    mind_id: "mind-1",
    mind_title: "Notes",
    request: "Where does the ferry leave from?",
    selection: "",
    reply: `It departs from Pier 2. [cite:${STORED_CITATION.token}]`,
    reply_citations: JSON.stringify([STORED_CITATION]),
    check_doc: null,
    outcome: "landed",
    problem: null,
    problem_detail: null,
    result_meta: null,
    seen_at: null,
    mode: null,
    purpose: null,
    request_payload: null,
    model: null,
    changed_count: 0,
    note_changes: "[]",
    ended_at_ask: 0,
    steps: "[]",
    worked_ms: 10,
    reading: null,
    created_at: "2026-12-20T00:00:00.000Z",
    updated_at: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

describe("#4818 stored reply Citations reach guards", () => {
  // protects=stored reply Citations never skip the reach check when no citationsOf callback is provided (#4818); fails_when=hydrateTurnRows or createStoredTurns falls back to returning stored reply_citations unchecked
  it("returns no Citations from hydrateTurnRows and storedTurns when citationsOf is omitted", () => {
    const fakeDb = {
      all: () => [],
      get: () => ({
        id: "turn-1",
        conversation_id: "conv-1",
        mind_id: "mind-1",
        pairing_id: "pair-1",
        reply: `It departs from Pier 2. [cite:${STORED_CITATION.token}]`,
        reply_citations: JSON.stringify([STORED_CITATION]),
        check_doc: null,
        outcome: "landed",
        problem: null,
      }),
    };
    const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

    const hydrated = hydrateTurnRows(
      {
        db: fakeDb as never,
        log,
        maxWords: 1000,
        noteStatus: () => (_id: string, fallback: string) => ({ title: fallback, deleted: false }),
        agentName: () => "Claude Code",
        heldTurnIds: () => [],
        activeQuestions: () => [],
        parseReplyCitations: (raw: string) => JSON.parse(raw) as NoteCitation[],
        parseProblemDetail: () => ({}),
        toCheckDoc: () => null,
      },
      [makeTurnRow()],
      new Map([["conv-1", "pair-1"]]),
    );
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]?.citations).toEqual([]);

    const storedTurns = createStoredTurns({
      options: {
        log,
        now: () => "2026-12-20T00:00:00.000Z",
        noteStatus: () => (_id: string, fallback: string) => ({ title: fallback, deleted: false }),
        agentName: () => "Claude Code",
      } as never,
      db: fakeDb as never,
      running: new Map(),
      lastEnded: new Map(),
      tellEndAgain: () => {},
    });
    const forCheck = storedTurns.turnForCheck("turn-1");
    expect(forCheck).not.toBeNull();
    expect(forCheck?.citations).toEqual([]);
  });

  // protects=a stored reply's Citation honours the live reach check when its Document moves out of the Note's reach or behind a wall (#4818); fails_when=citationsNow skips usable(inScope, targetDocumentId) and keeps showing the Citation after moving the Document outside reach or into a walled Folder
  it("hides a stored reply's Citation when the cited Document moves out of reach and then behind a wall", async () => {
    const conversationsDir = await createTempDataFolder();
    const folderFor = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const adapter: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      run: async () => ({ kind: "finished", reply: "Unused." }),
    };
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
    });
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: adapter, conversationFilesStore: store },
      { modelSetUp: false },
    );
    onTestFinished(async () => {
      await core.close();
    });

    const shared = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const notes = await core.createLibraryGroup({ name: "Notes", description: "" });
    const outside = await core.createLibraryGroup({ name: "Private", description: "" });
    const walled = await core.createLibraryGroup({
      name: "Walled",
      description: "",
      keepInside: true,
    });
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [shared.id, notes.id],
      propose: true,
    });

    const sources = await createSourceFolder();
    const quote = "The 07:40 ferry crossing departs from Pier 2.";
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour.md", `${quote}\n`),
    ]);
    if (!doc?.contentHash) throw new Error("Expected Harbour.md to process.");
    await core.assignDocumentGroup(doc.id, shared.id);

    const mind = await core.createMind({ title: "Reach Guard Note", folderId: notes.id });
    const [passage] = await core.findPassages({ text: quote, scope: null, mindId: mind.id });
    if (!passage) throw new Error("Expected a passage for Harbour.md.");

    const token = "reach001";
    const seeded: NoteCitation = {
      token,
      documentName: "Harbour.md",
      quote,
      citation: {
        passageId: passage.passageId,
        documentId: doc.id,
        documentName: "Harbour.md",
        contentHash: doc.contentHash,
        pageFrom: null,
        pageTo: null,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      },
    };
    const convId = "conv-reach-guard";
    const turnId = "turn-reach-guard";
    const now = "2026-12-19T00:00:00.000Z";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [convId, mind.id, pairing.id, "sess-reach-guard", "Reach guard chat", now, now],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, reply, reply_citations, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'landed', ?, ?)`,
        [
          turnId,
          convId,
          mind.id,
          "Reach Guard Note",
          "Where does the 07:40 ferry leave from?",
          `It departs from Pier 2. [cite:${token}]`,
          JSON.stringify([seeded]),
          now,
          now,
        ],
      );
    } finally {
      db.close();
    }

    // Initially in the Note's reach: stored Citation resolves live.
    const initial = await core.noteConversation(convId);
    expect(initial[0]?.citations).toHaveLength(1);
    expect(initial[0]?.citations[0]).toMatchObject({
      token,
      citation: { documentId: doc.id, check: "found" },
    });

    // Move the cited Document out of the pairing's shared Folders: Citation is gone.
    await core.assignDocumentGroup(doc.id, outside.id);
    const outOfReach = await core.noteConversation(convId);
    expect(outOfReach[0]?.citations).toEqual([]);

    // Move back into reach and widen to all shared Folders: Citation returns.
    await core.assignDocumentGroup(doc.id, shared.id);
    await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
    const backInReach = await core.noteConversation(convId);
    expect(backInReach[0]?.citations).toHaveLength(1);
    expect(backInReach[0]?.citations[0]).toMatchObject({
      token,
      citation: { documentId: doc.id, check: "found" },
    });

    // Move behind a wall (with ALL_SHARED_ID, only the wall excludes walled.id from inScope): Citation is gone.
    await core.assignDocumentGroup(doc.id, walled.id);
    const behindWall = await core.noteConversation(convId);
    expect(behindWall[0]?.citations).toEqual([]);

    // Also wall a directly-shared Folder while the Note sits in another shared Folder: Citation stays gone.
    await core.assignDocumentGroup(doc.id, shared.id);
    await core.updateAgent(pairing.id, { folderIds: [shared.id, notes.id] });
    expect((await core.noteConversation(convId))[0]?.citations).toHaveLength(1);
    await core.updateLibraryGroup(shared.id, {
      name: "Harbour",
      description: "",
      keepInside: true,
    });
    expect((await core.noteConversation(convId))[0]?.citations).toEqual([]);
  });

  // protects=a kept Citation in agent_citations honours usable(inScope, kept.documentId) in citationsNow when its Document moves out of reach or behind a wall (#4840); fails_when=citationsNow skips the reach check on kept Citations
  it("hides a kept agent_citations Citation when the cited Document moves out of reach or behind a wall", async () => {
    const conversationsDir = await createTempDataFolder();
    const folderFor = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const adapter: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      run: async () => ({ kind: "finished", reply: "Unused." }),
    };
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
    });
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: adapter, conversationFilesStore: store },
      { modelSetUp: false },
    );
    onTestFinished(async () => {
      await core.close();
    });

    const shared = await core.createLibraryGroup({ name: "Harbour", description: "" });
    const notes = await core.createLibraryGroup({ name: "Notes", description: "" });
    const outside = await core.createLibraryGroup({ name: "Private", description: "" });
    const walled = await core.createLibraryGroup({
      name: "Walled",
      description: "",
      keepInside: true,
    });
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [shared.id, notes.id],
      propose: true,
    });

    const sources = await createSourceFolder();
    const quote = "The 07:40 ferry crossing departs from Pier 2.";
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour.md", `${quote}\n`),
    ]);
    if (!doc?.contentHash) throw new Error("Expected Harbour.md to process.");
    await core.assignDocumentGroup(doc.id, shared.id);

    const mind = await core.createMind({ title: "Kept Reach Note", folderId: notes.id });
    const [passage] = await core.findPassages({ text: quote, scope: null, mindId: mind.id });
    if (!passage) throw new Error("Expected a passage for Harbour.md.");

    const token = "kept0001";
    const convId = "conv-kept-reach";
    const turnId = "turn-kept-reach";
    const now = "2026-12-19T00:00:00.000Z";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `INSERT INTO agent_citations (id, token, pairing_id, passage_id, document_id, document_name, content_hash, page_from, page_to, location, quote, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
        [
          "ac-kept-1",
          token,
          pairing.id,
          passage.passageId,
          doc.id,
          "Harbour.md",
          doc.contentHash,
          quote,
          now,
          now,
        ],
      );
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [convId, mind.id, pairing.id, "sess-kept-reach", "Kept reach chat", now, now],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, reply, reply_citations, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '[]', 'landed', ?, ?)`,
        [
          turnId,
          convId,
          mind.id,
          "Kept Reach Note",
          "Where does the 07:40 ferry leave from?",
          `It departs from Pier 2. [cite:${token}]`,
          now,
          now,
        ],
      );
    } finally {
      db.close();
    }

    // Initially in reach: kept Citation resolves live.
    const initial = await core.noteConversation(convId);
    expect(initial[0]?.citations).toHaveLength(1);
    expect(initial[0]?.citations[0]).toMatchObject({
      token,
      citation: { documentId: doc.id, check: "found" },
    });

    // Move Document out of reach: kept Citation is gone.
    await core.assignDocumentGroup(doc.id, outside.id);
    expect((await core.noteConversation(convId))[0]?.citations).toEqual([]);

    // Move back into reach under all-shared reach: kept Citation returns.
    await core.assignDocumentGroup(doc.id, shared.id);
    await core.updateAgent(pairing.id, { folderIds: [ALL_SHARED_ID] });
    expect((await core.noteConversation(convId))[0]?.citations).toHaveLength(1);

    // Move behind a wall: kept Citation is gone.
    await core.assignDocumentGroup(doc.id, walled.id);
    expect((await core.noteConversation(convId))[0]?.citations).toEqual([]);
  });
});

function parseChunks(chunks: readonly string[]): MarkerEvent[] {
  const parser = createReplyMarkerParser();
  const events: MarkerEvent[] = [];
  for (const chunk of chunks) {
    events.push(...parser.push(chunk));
  }
  events.push(...parser.flush());
  return events;
}

function summaryOf(events: readonly MarkerEvent[]) {
  return {
    opens: events.filter((e) => e.kind === "open").map((e) => e.place),
    closes: events.filter((e) => e.kind === "close").length,
    prose: events
      .filter((e): e is { kind: "prose"; text: string } => e.kind === "prose")
      .map((e) => e.text)
      .join(""),
    write: events
      .filter((e): e is { kind: "write"; text: string } => e.kind === "write")
      .map((e) => e.text)
      .join(""),
    reconstructed: events
      .map((e) => (e.kind === "prose" || e.kind === "write" ? e.text : e.rawLine))
      .join(""),
  };
}

describe("#4818 CommonMark code fences in lists and marker streaming invariants", () => {
  // protects=an unclosed code fence opened inside a bullet or ordered list item ends when a later line leaves the list, so <<note ¶end+>> at column 0 still opens Note writing (#4818); fails_when=an unclosed list-item fence swallows subsequent Note markers as prose
  it("ends an unclosed list-item code fence when a later line leaves the list", () => {
    const bullet = ["- ```", "  code", "<<note ¶end+>>", "Added from bullet."].join("\n");
    const bulletResult = summaryOf(parseChunks([bullet]));
    expect(bulletResult.opens).toEqual(["¶end+"]);
    expect(bulletResult.write).toBe("Added from bullet.");
    expect(bulletResult.prose).toBe("- ```\n  code\n");

    const ordered = ["1. ```md", "   code", "<<note ¶end+>>", "Added from ordered."].join("\n");
    const orderedResult = summaryOf(parseChunks([ordered]));
    expect(orderedResult.opens).toEqual(["¶end+"]);
    expect(orderedResult.write).toBe("Added from ordered.");
    expect(orderedResult.prose).toBe("1. ```md\n   code\n");
  });

  // protects=an unindented ``` after "- ```" closes the list item and opens a new top-level CommonMark fence so a following marker stays prose until that top-level fence closes (#4818); fails_when=the unindented ``` merely closes the list fence and lets the following marker open Note writing
  it("treats an unindented ``` after a list-item fence as closing the list and opening a new top-level fence", () => {
    const input = [
      "- ```",
      "```",
      "<<note ¶0+>>",
      "Still inside the new top-level fence.",
      "```",
      "<<note ¶end+>>",
      "After top-level fence.",
    ].join("\n");
    const result = summaryOf(parseChunks([input]));
    expect(result.opens).toEqual(["¶end+"]);
    expect(result.write).toBe("After top-level fence.");
    expect(result.prose).toContain("<<note ¶0+>>");
    expect(result.prose).toContain("Still inside the new top-level fence.");
  });

  // protects=CommonMark thematic breaks (* * *, * **, - - -, ___) do not push a list indent so a following 5-space ``` does not open a fence and indented markers still open Note writing (#4818, #4840); fails_when=a thematic break is mistaken for a bullet list marker and causes a 5-space ``` to swallow a following indented Note marker
  it("does not treat thematic breaks (* * *, - - -) as list markers before a five-space ```", () => {
    for (const [rule, marker] of [
      ["* * *", "  <<note ¶0+>>"],
      ["* * *", "    <<note ¶0+>>"],
      ["* **", "  <<note ¶0+>>"],
      ["- - -", "    <<note ¶0+>>"],
      ["___", "  <<note ¶0+>>"],
      ["  *  *  *", "      <<note ¶0+>>"],
    ]) {
      const input = [rule, "     ```", marker, "Note body after rule."].join("\n");
      const result = summaryOf(parseChunks([input]));
      expect(result.opens, rule).toEqual(["¶0+"]);
      expect(result.write, rule).toBe("Note body after rule.");
    }
  });

  // protects=flushPending handles a marker or incomplete marker at EOF in prose and while writing without losing held characters (#4818, #4840); fails_when=flushPending drops lineBuf at EOF
  it("flushes buffered text or a marker at EOF right after an unclosed list-item fence and while writing", () => {
    const openAtEof = parseChunks(["- ```\n", "<<note ¶end+>>"]);
    expect(summaryOf(openAtEof).opens).toEqual(["¶end+"]);

    const partialAtEof = parseChunks(["- ```\n", " <<no"]);
    const partialSummary = summaryOf(partialAtEof);
    expect(partialSummary.opens).toEqual([]);
    expect(partialSummary.prose).toBe("- ```\n <<no");

    const partialCloseWhileWriting = "<<note ¶0+>>\nBody line.\n<</no";
    const closeSummary = summaryOf(parseChunks([partialCloseWhileWriting]));
    expect(closeSummary.opens).toEqual(["¶0+"]);
    expect(closeSummary.closes).toBe(0);
    expect(closeSummary.write).toBe("Body line.\n<</no");
    expect(closeSummary.reconstructed).toBe(partialCloseWhileWriting);

    const partialCloseAfterListFence = "<<note ¶0+>>\n- ```\n  code\n<</no";
    const listCloseSummary = summaryOf(parseChunks([partialCloseAfterListFence]));
    expect(listCloseSummary.opens).toEqual(["¶0+"]);
    expect(listCloseSummary.closes).toBe(0);
    expect(listCloseSummary.write).toBe("- ```\n  code\n<</no");
    expect(listCloseSummary.reconstructed).toBe(partialCloseAfterListFence);
  });

  // protects=CommonMark 0.31.2 lazy continuation lines keep the enclosing list item open so a following indented fence stays inside that list item, while paragraph-interrupting blocks close it (#4840); fails_when=a lazy continuation line pops the list indent prematurely
  it("preserves list indents across CommonMark lazy continuation lines", () => {
    // Lazy continuation keeps indent=2 open, so 5-space ``` opens a list fence and 2-space marker stays inside it.
    const lazyKeepsList = ["- item", "lazy line", "     ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([lazyKeepsList])).opens).toEqual([]);

    // Because lazy continuation kept indent=2, a 2-space fence has containerIndent=2 and a col-0 marker exits it.
    const lazyThenCol0Marker = [
      "- item",
      "lazy line",
      "  ```",
      "<<note ¶0+>>",
      "Landed after list fence.",
    ].join("\n");
    const exitResult = summaryOf(parseChunks([lazyThenCol0Marker]));
    expect(exitResult.opens).toEqual(["¶0+"]);
    expect(exitResult.write).toBe("Landed after list fence.");

    // A col-0 fence interrupts the paragraph and closes the list item, opening a top-level fence.
    const col0FenceInterrupts = ["- item", "lazy line", "```", "<<note ¶0+>>", "```"].join("\n");
    expect(summaryOf(parseChunks([col0FenceInterrupts])).opens).toEqual([]);

    // An ATX heading at col 0 interrupts the paragraph and closes the list item, so 5-space ``` is not a fence.
    const headingClosesList = [
      "- item",
      "# Heading",
      "     ```",
      "  <<note ¶0+>>",
      "After heading.",
    ].join("\n");
    const headingResult = summaryOf(parseChunks([headingClosesList]));
    expect(headingResult.opens).toEqual(["¶0+"]);
    expect(headingResult.write).toBe("After heading.");
  });

  // protects=CommonMark 0.31.2 ordered list items not starting at 1 cannot interrupt a paragraph, while start=1 and sibling items in an existing list still open items (#4840); fails_when=2. or 14. after a paragraph pushes a list indent or opens an inline fence
  it("refuses ordered list markers not starting at 1 when interrupting a paragraph", () => {
    // CommonMark §5.2: 14. cannot interrupt a paragraph, so neither list nor inline fence opens.
    const fourteenFence = [
      "The number of windows in my house is",
      "14. ```",
      "    <<note ¶0+>>",
      "    ```",
    ].join("\n");
    expect(summaryOf(parseChunks([fourteenFence])).opens).toEqual(["¶0+"]);

    // 2. item after a paragraph pushes no list indent, so 5-space ``` does not open a fence.
    const twoItem = ["A paragraph line.", "2. item", "     ```", "   <<note ¶0+>>", "Body."].join(
      "\n",
    );
    const twoResult = summaryOf(parseChunks([twoItem]));
    expect(twoResult.opens).toEqual(["¶0+"]);
    expect(twoResult.write).toBe("Body.");

    // Start number 1 CAN interrupt a paragraph.
    const oneFence = ["A paragraph line.", "1. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([oneFence])).opens).toEqual([]);

    // Sibling item 2. at col 0 inside an existing list does not interrupt a paragraph and DOES open a fence.
    const siblingTwo = ["1. first", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([siblingTwo])).opens).toEqual([]);

    // Indented 2. inside item 1's paragraph interrupts that paragraph, so it is refused.
    const nestedTwo = ["1. first", "   2. ```", "      <<note ¶0+>>", "      ```"].join("\n");
    expect(summaryOf(parseChunks([nestedTwo])).opens).toEqual(["¶0+"]);
  });

  // protects=CommonMark 0.31.2 §5.2 Example 279: an empty list item followed by a blank line ends the item, while one without a blank line keeps the item open (#4840); fails_when=an empty list item keeps its indent past a blank line
  it("ends an empty list item when followed by a blank line", () => {
    // Blank line ends "-", so 2-space ``` is top-level (containerIndent=0) and col-0 marker stays inside it.
    const emptyThenBlankTopFence = ["-", "", "  ```", "<<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([emptyThenBlankTopFence])).opens).toEqual([]);

    // Blank line ends "-", so 5-space ``` is an indented code block, not a fence.
    const emptyThenBlankFiveSpace = ["-", "", "     ```", "  <<note ¶0+>>", "After blank."].join(
      "\n",
    );
    const fiveResult = summaryOf(parseChunks([emptyThenBlankFiveSpace]));
    expect(fiveResult.opens).toEqual(["¶0+"]);
    expect(fiveResult.write).toBe("After blank.");

    // Without a blank line (CommonMark Example 278), the item stays open: 2-space marker stays inside, col-0 exits.
    const emptyNoBlankInside = ["-", "  ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([emptyNoBlankInside])).opens).toEqual([]);
    const emptyNoBlankExit = ["-", "  ```", "<<note ¶0+>>", "Exited item."].join("\n");
    expect(summaryOf(parseChunks([emptyNoBlankExit])).opens).toEqual(["¶0+"]);

    // Nested empty item ended by blank line while outer item stays open (indent=2).
    const nestedEmptyBlank = ["- -", "", "     ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([nestedEmptyBlank])).opens).toEqual([]);

    // Once filled, an item no longer counts as empty, so a following blank line keeps its indent.
    const filledNotEmpty = ["-", "  filled", "", "     ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([filledNotEmpty])).opens).toEqual([]);
  });

  // protects=a plain line under a block quote lazily continues the quote's paragraph rather than opening an outer paragraph, so a following 2. code block starts normally (#4840); fails_when=the plain line opens an outer paragraph and blocks 2. from starting a list
  it("handles block quote lazy continuation and list-closing block quotes per CommonMark 0.31.2", () => {
    const quotedThenTwo = [
      "> Quoted line.",
      "Next line.",
      "2. ```",
      "   <<note ¶end+>>",
      "   Sample text",
      "   <</note>>",
      "   ```",
    ].join("\n");
    const quotedResult = summaryOf(parseChunks([quotedThenTwo]));
    expect(quotedResult.opens).toEqual([]);
    expect(quotedResult.prose).toBe(quotedThenTwo);

    // A blank line ends the block quote, so Next line. opens an outer paragraph and 2. is refused.
    const blankEndsQuote = ["> Quoted line.", "", "Next line.", "2. ```", "   <<note ¶end+>>"].join(
      "\n",
    );
    expect(summaryOf(parseChunks([blankEndsQuote])).opens).toEqual(["¶end+"]);

    // A fence inside a block quote opens no quote paragraph, so Next line. opens an outer paragraph.
    const fencedInQuote = [
      "> ```",
      "> Quoted line.",
      "Next line.",
      "2. ```",
      "   <<note ¶end+>>",
    ].join("\n");
    expect(summaryOf(parseChunks([fencedInQuote])).opens).toEqual(["¶end+"]);

    // A block quote at column 0 closes an enclosing list item so 5-space ``` is not a fence.
    const quoteEndsList = ["- item", "> q", "     ```", "  <<note ¶0+>>", "After quote."].join(
      "\n",
    );
    const quoteEndsListResult = summaryOf(parseChunks([quoteEndsList]));
    expect(quoteEndsListResult.opens).toEqual(["¶0+"]);
    expect(quoteEndsListResult.write).toBe("After quote.");
  });

  // protects=CommonMark 0.31.2 §4.6 HTML blocks (types 1-7) prevent fences/lists/paragraphs inside them, close lists on types 1-6, cannot interrupt paragraphs on type 7, and never treat << markers as HTML (#4840); fails_when=<details> or <!-- c --> is read as paragraph text or type 7 interrupts a paragraph
  it("tracks CommonMark 0.31.2 section 4.6 HTML blocks and never treats << as HTML", () => {
    // 2a: <details> closes "- item" and opens a type-6 HTML block so 4-space ``` is not a fence.
    const detailsAfterList = [
      "- item",
      "<details>",
      "    ```",
      "  <<note ¶0+>>",
      "Real text.",
    ].join("\n");
    const detailsResult = summaryOf(parseChunks([detailsAfterList]));
    expect(detailsResult.opens).toEqual(["¶0+"]);
    expect(detailsResult.write).toBe("Real text.");

    // 2b: <!-- c --> starts and ends a type-2 HTML block on one line (no paragraph), so 2. ``` opens a fence.
    const commentThenTwo = ["<!-- c -->", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([commentThenTwo])).opens).toEqual([]);

    // Type 1 (<pre>), Type 2 (multi-line comment), Type 3 (<?), Type 4 (<!DOCTYPE>), Type 5 (<![CDATA[).
    const preBlock = ["<pre>", "```", "<<note ¶0+>>", "</pre>"].join("\n");
    expect(summaryOf(parseChunks([preBlock])).opens).toEqual(["¶0+"]);
    const oneLinePre = ["<pre>x</pre>", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([oneLinePre])).opens).toEqual([]);
    const multiComment = ["<!--", "```", "-->", "<<note ¶0+>>", "After comment."].join("\n");
    expect(summaryOf(parseChunks([multiComment])).opens).toEqual(["¶0+"]);
    const piBlock = ["<?php", "```", "?>", "<<note ¶0+>>", "After PI."].join("\n");
    expect(summaryOf(parseChunks([piBlock])).opens).toEqual(["¶0+"]);
    const declLine = ["<!DOCTYPE html>", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([declLine])).opens).toEqual([]);
    const cdataBlock = ["<![CDATA[", "```", "]]>", "<<note ¶0+>>", "After CDATA."].join("\n");
    expect(summaryOf(parseChunks([cdataBlock])).opens).toEqual(["¶0+"]);

    // Type 6 ends at a blank line, after which a fence opens normally.
    const detailsThenBlank = ["<details>", "```", "", "```", "<<note ¶0+>>", "```"].join("\n");
    expect(summaryOf(parseChunks([detailsThenBlank])).opens).toEqual([]);

    // Type 7 (<span>) cannot interrupt a paragraph (top-level or inside a list), but starts outside one.
    const spanInterrupts = ["Plain prose.", "<span>", "2. ```", "   <<note ¶0+>>", "   ```"].join(
      "\n",
    );
    expect(summaryOf(parseChunks([spanInterrupts])).opens).toEqual(["¶0+"]);
    const spanAfterList = ["- item", "<span>", "     ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([spanAfterList])).opens).toEqual([]);
    const spanOwnBlock = ["<span>", "```", "<<note ¶0+>>", "Body."].join("\n");
    expect(summaryOf(parseChunks([spanOwnBlock])).opens).toEqual(["¶0+"]);

    // Lines beginning with << never start an HTML block (they open a normal paragraph).
    const doubleLt = ["<<not-a-marker", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([doubleLt])).opens).toEqual(["¶0+"]);
  });

  // protects=every CommonMark paragraph-interruption and list-indent rule fails a test if removed: empty *, +, 1. markers and their indent check, setext underline, indented code after a marker, 4-space indented code, and indentAt for outer containers (#4840); fails_when=any of these guards is removed from replyWritingFence.ts
  it("enforces empty-item, setext, indented-code, and outer-indent checks", () => {
    // Empty *, +, 1. cannot interrupt a paragraph, so 3-space ``` stays top-level over col-0 marker.
    for (const marker of ["*", "+", "1."]) {
      const input = ["Plain prose.", marker, "   ```", "<<note ¶0+>>", "```"].join("\n");
      expect(summaryOf(parseChunks([input])).opens, marker).toEqual([]);
    }

    // Empty-item indent check: col-0 "*" closes "1. item" (indent=3) and opens indent=2, while col-3 "*" cannot interrupt it.
    const siblingStar = ["1. item", "*", "  ```", "<<note ¶0+>>", "Exited."].join("\n");
    expect(summaryOf(parseChunks([siblingStar])).opens).toEqual(["¶0+"]);
    const nestedStar = ["1. item", "   *", "     ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([nestedStar])).opens).toEqual([]);

    // Setext underline ends the paragraph so 2. ``` opens a list fence; col-0 "===" under "- item" is lazy text.
    const setextEnds = ["Plain prose.", "===", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([setextEnds])).opens).toEqual([]);
    const lazyEquals = ["- item", "===", "     ```", "  <<note ¶0+>>", "  ```"].join("\n");
    expect(summaryOf(parseChunks([lazyEquals])).opens).toEqual([]);

    // Indented code after a list marker (5+ spaces) opens no paragraph, so nested 2. ``` at col 2 opens a fence.
    const indentedAfterMarker = ["-     code", "  2. ```", "     <<note ¶0+>>", "     ```"].join(
      "\n",
    );
    expect(summaryOf(parseChunks([indentedAfterMarker])).opens).toEqual([]);

    // Top-level 4-space indented code opens no paragraph, so 2. ``` opens a list fence.
    const fourSpaceCode = ["    code", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n");
    expect(summaryOf(parseChunks([fourSpaceCode])).opens).toEqual([]);

    // Outer-container indent check (indentAt): 4-space ``` under a 6-indent item after a blank line is top-level indented code, not a fence.
    const outerIndentCheck = ["1000. item", "", "    ```", "<<note ¶0+>>", "Real text."].join("\n");
    const outerResult = summaryOf(parseChunks([outerIndentCheck]));
    expect(outerResult.opens).toEqual(["¶0+"]);
    expect(outerResult.write).toBe("Real text.");
  });

  // protects=a lone "-" or "- " line directly after a paragraph line does not push a list indent so a following code block keeps column-0 markers inside it (#4840); fails_when=an empty dash line interrupting a paragraph pushes a list indent and causes the code block to close early
  it("keeps a code block closed over column-0 markers after a paragraph and lone dash", () => {
    for (const dashLine of ["-", "- "]) {
      const input = [
        "Plain prose line.",
        dashLine,
        "   ```",
        "   <</note>>",
        "<<note ¶0+>>",
        "```",
      ].join("\n");
      const result = summaryOf(parseChunks([input]));
      expect(result.opens).toEqual([]);
      expect(result.write).toBe("");
      expect(result.prose).toBe(input);
      expect(result.reconstructed).toBe(input);
    }
  });

  // protects=the marker parser produces identical events and never loses or doubles a character across every chunk split (#4818); fails_when=chunk boundaries alter fence state, marker matching, or drop/duplicate text
  it("never loses or doubles text and stays invariant across every split boundary", () => {
    const samples = [
      ["- ```", "  code", "<<note ¶end+>>", "Note body.", "<</note>>", "Tail."].join("\n"),
      ["1. ```md", "   <<note ¶0+>>", "   ```", "<<note ¶0+>>", "Real note."].join("\n"),
      [
        "- ```",
        "```",
        "<<note ¶0+>>",
        "Inside new fence.",
        "```",
        "<<note ¶end+>>",
        "Landed.",
      ].join("\n"),
      ["* * *", "     ```", "  <<note ¶0+>>", "After rule."].join("\n"),
      ["- * * *", "  <<note ¶0+>>", "  body", "<<note ¶end+>>", "Outside bullet."].join("\n"),
      ["<<note ¶0+>>", "- ```", "  <</note>>", "<</note>>", "Back to prose."].join("\n"),
      ["Plain prose line.", "-", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
      ["Plain prose line.", "- ", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
      ["- item", "lazy line", "     ```", "  <<note ¶0+>>", "  ```"].join("\n"),
      ["A paragraph line.", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
      ["-", "", "  ```", "<<note ¶0+>>", "  ```"].join("\n"),
      [
        "> Quoted line.",
        "Next line.",
        "2. ```",
        "   <<note ¶end+>>",
        "   Sample text",
        "   <</note>>",
        "   ```",
      ].join("\n"),
      ["- item", "<details>", "    ```", "  <<note ¶0+>>", "Real text."].join("\n"),
      ["<!-- c -->", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
      ["<pre>", "```", "<<note ¶0+>>", "</pre>"].join("\n"),
      ["Plain prose.", "<span>", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
      ["<<not-a-marker", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
      "<<note ¶0+>>\nBody line.\n<</no",
      "- ```\n <<note ¶end+>>",
      "- ```\n <<no",
    ];

    for (const sample of samples) {
      const baseline = summaryOf(parseChunks([sample]));
      expect(baseline.reconstructed).toBe(sample);

      // Every single-character split.
      const byOne = summaryOf(parseChunks([...sample]));
      expect(byOne).toEqual(baseline);

      // Every 2-piece split position 1..len-1.
      for (let cut = 1; cut < sample.length; cut += 1) {
        const split = summaryOf(parseChunks([sample.slice(0, cut), sample.slice(cut)]));
        expect(split).toEqual(baseline);
      }

      // Fixed-size chunks of size 2, 3, 5.
      for (const step of [2, 3, 5]) {
        const chunks: string[] = [];
        for (let i = 0; i < sample.length; i += step) {
          chunks.push(sample.slice(i, i + step));
        }
        expect(summaryOf(parseChunks(chunks))).toEqual(baseline);
      }
    }
  });
});

describe("#4818 persisted pre-#4811 read_passages steps", () => {
  // protects=stored read_passages steps from before #4811 keep their readBatch, part, and next detail across parseTurnSteps and persistedStepsOf (#4818); fails_when=parseTurnSteps or persistedStepsOf strips readBatch, part, or next from historical read_passages steps
  it("preserves readBatch, part, and next on persisted read_passages steps", () => {
    const oldStep: NoteStep = {
      kind: "call",
      tool: "read_passages",
      summary: "Harbour (3 files)",
      documentIds: ["d1", "d2", "d3"],
      readBatch: {
        names: ["Harbour.md", "Ferry.md"],
        total: 3,
        folderId: "f-harbour",
        folder: "Harbour",
      },
      part: 50,
      next: "p-next-2",
      durationMs: 420,
    };

    const parsed = parseTurnSteps(JSON.stringify([oldStep]));
    expect(parsed).toEqual([oldStep]);

    const repersisted = persistedStepsOf(parsed);
    expect(repersisted).toEqual([oldStep]);
  });
});
