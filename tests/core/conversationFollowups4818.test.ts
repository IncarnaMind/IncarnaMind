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

  // protects=CommonMark thematic breaks (* * *, - - -, ___) do not push a list indent so a following 5-space ``` does not open a fence (#4818); fails_when=* * * is mistaken for a bullet list marker and causes a 5-space ``` to swallow a following Note marker
  it("does not treat thematic breaks (* * *, - - -) as list markers before a five-space ```", () => {
    for (const rule of ["* * *", "- - -", "___", "  *  *  *"]) {
      const input = [rule, "     ```", "<<note ¶0+>>", "Note body after rule."].join("\n");
      const result = summaryOf(parseChunks([input]));
      expect(result.opens).toEqual(["¶0+"]);
      expect(result.write).toBe("Note body after rule.");
    }
  });

  // protects=flushPending handles a marker or incomplete marker at EOF after a list-item fence without losing buffered characters (#4818); fails_when=flushPending drops lineBuf when fence.inFence is true
  it("flushes buffered text or a marker at EOF right after an unclosed list-item fence", () => {
    const openAtEof = parseChunks(["- ```\n", "<<note ¶end+>>"]);
    expect(summaryOf(openAtEof).opens).toEqual(["¶end+"]);

    const partialAtEof = parseChunks(["- ```\n", " <<no"]);
    const partialSummary = summaryOf(partialAtEof);
    expect(partialSummary.opens).toEqual([]);
    expect(partialSummary.prose).toBe("- ```\n <<no");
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
      ["* * *", "     ```", "<<note ¶0+>>", "After rule."].join("\n"),
      ["- * * *", "  <<note ¶0+>>", "  body", "<<note ¶end+>>", "Outside bullet."].join("\n"),
      ["<<note ¶0+>>", "- ```", "  <</note>>", "<</note>>", "Back to prose."].join("\n"),
      ["Plain prose line.", "-", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
      ["Plain prose line.", "- ", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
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
