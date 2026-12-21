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
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { ALL_SHARED_ID, type NoteCitation, type NoteStep } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import type { NodeJSON } from "../../src/shared/blockJson";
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

function markerPlacementInBlocks(
  blocks: readonly NodeJSON[],
  marker: string,
): { inCodeBlock: boolean; outsideCodeBlock: boolean } {
  let inCodeBlock = false;
  let outsideCodeBlock = false;
  const walk = (nodes: readonly NodeJSON[], insideCode: boolean) => {
    for (const node of nodes) {
      const code = insideCode || node.type === "codeBlock";
      if (node.type === "text" && typeof node.text === "string" && node.text.includes(marker)) {
        if (code) inCodeBlock = true;
        else outsideCodeBlock = true;
      }
      if (node.content) walk(node.content, code);
    }
  };
  walk(blocks, false);
  return { inCodeBlock, outsideCodeBlock };
}

const GENERATED_LINE_KINDS = [
  "Plain prose.",
  "",
  "```",
  "  ```",
  "   ```",
  "    ```",
  "     ```",
  "~~~",
  "````",
  "- item",
  "-",
  "- ",
  "*",
  "1. item",
  "2. item",
  "- ```",
  "1. ```",
  "2. ```",
  "- - ```",
  "* * *",
  "---",
  "===",
  "# Heading",
  "> quoted",
  "> ```",
  ">\tquoted",
  ">\t```",
  "> > ```",
  "  > quoted",
  "<details>",
  "</details>",
  "<pre>",
  "</pre>",
  "<!-- comment -->",
  "<!-- open",
  "-->",
  "<span>",
  "<?php",
  "<!DOCTYPE html>",
] as const;

function buildGeneratedPrefixes(): string[] {
  let seed = 48402026;
  const nextInt = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const prefixes: string[] = [];
  for (const a of GENERATED_LINE_KINDS) prefixes.push(a);
  for (const a of GENERATED_LINE_KINDS) {
    for (const b of GENERATED_LINE_KINDS) prefixes.push(`${a}\n${b}`);
  }
  for (let i = 0; i < 1500; i += 1) {
    const lineCount = 3 + nextInt(2);
    const lines: string[] = [];
    for (let j = 0; j < lineCount; j += 1) {
      lines.push(GENERATED_LINE_KINDS[nextInt(GENERATED_LINE_KINDS.length)] as string);
    }
    prefixes.push(lines.join("\n"));
  }
  return prefixes;
}

interface MarkerShapeCase {
  readonly name: string;
  readonly input: string;
  readonly opens: readonly ("¶0+" | "¶end+")[];
  readonly closes?: number;
  readonly write?: string;
  readonly prose?: string;
}

const MARKER_SHAPE_CASES: readonly MarkerShapeCase[] = [
  // Round 1 & round 2 review shapes, follow-ups, and lone dash (#4840).
  {
    name: "round 1: lazy quote continuation then 2. fence",
    input: [
      "> Quoted line.",
      "Next line.",
      "2. ```",
      "   <<note ¶end+>>",
      "   Sample text",
      "   <</note>>",
      "   ```",
    ].join("\n"),
    opens: [],
  },
  {
    name: "round 1: <details> after list item then 4-space fence",
    input: ["- item", "<details>", "    ```", "  <<note ¶0+>>", "Real text."].join("\n"),
    opens: [],
  },
  {
    name: "round 1: one-line comment then 2. fence",
    input: ["<!-- c -->", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: fence inside <details>",
    input: ["<details>", "```", "<<note ¶0+>>", "```", "</details>"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: fence inside <pre>",
    input: ["<pre>", "```", "<<note ¶0+>>", "```", "</pre>"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: fence after an open HTML comment",
    input: ["<!-- open", "```", "<<note ¶0+>>", "```", "-->"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: tab after quote before 2. fence",
    input: [">\tquoted", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: tab after quote with list item fence",
    input: [">\t- item", "  ```", "  <<note ¶0+>>", "  ```"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: five quote levels around fence",
    input: ["> > > > > ```", "<<note ¶0+>>"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: five quote levels before 2. fence",
    input: ["> > > > > quoted", "Next.", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: quote whose > moves before col-0 marker",
    input: ["> ```", "  > line", "<<note ¶0+>>"].join("\n"),
    opens: [],
  },
  {
    name: "round 2: quote whose > moves before 2. fence",
    input: ["> q1", "  > q2", "Next.", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
    opens: [],
  },
  {
    name: "Steps: then 2. fence",
    input: ["Steps:", "2. ```", "   <<note ¶0+>>", "   ```"].join("\n"),
    opens: [],
  },
  {
    name: "#4840: lone dash after paragraph before code block",
    input: ["Plain prose line.", "-", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
    opens: [],
    write: "",
  },
  {
    name: "#4840: lone dash-space after paragraph before code block",
    input: ["Plain prose line.", "- ", "   ```", "   <</note>>", "<<note ¶0+>>", "```"].join("\n"),
    opens: [],
    write: "",
  },
  // Real markers that must open writing.
  {
    name: "real marker after a closed fence",
    input: ["```", "sample", "```", "<<note ¶0+>>", "Real."].join("\n"),
    opens: ["¶0+"],
    write: "Real.",
  },
  {
    name: "real marker after a list",
    input: ["- one", "- two", "", "<<note ¶0+>>", "Real."].join("\n"),
    opens: ["¶0+"],
    write: "Real.",
  },
  {
    name: "real marker after </details>",
    input: [
      "<details>",
      "<summary>S</summary>",
      "```",
      "sample",
      "```",
      "</details>",
      "<<note ¶0+>>",
      "Real.",
    ].join("\n"),
    opens: ["¶0+"],
    write: "Real.",
  },
  {
    name: "real marker after an unclosed HTML comment",
    input: ["<!-- open", "comment", "<<note ¶0+>>", "Real."].join("\n"),
    opens: ["¶0+"],
    write: "Real.",
  },
  // Shapes already in conversationFollowups4818.test.ts on main.
  {
    name: "#4818: bullet unclosed fence then col-0 marker (app view keeps inside codeBlock)",
    input: ["- ```", "  code", "<<note ¶end+>>", "Added from bullet."].join("\n"),
    opens: [],
  },
  {
    name: "#4818: ordered unclosed fence then col-0 marker (app view keeps inside codeBlock)",
    input: ["1. ```md", "   code", "<<note ¶end+>>", "Added from ordered."].join("\n"),
    opens: [],
  },
  {
    name: "#4818: unindented ``` after - ``` closes list and opens top-level fence",
    input: [
      "- ```",
      "```",
      "<<note ¶0+>>",
      "Still inside the new top-level fence.",
      "```",
      "<<note ¶end+>>",
      "After top-level fence.",
    ].join("\n"),
    opens: ["¶end+"],
    write: "After top-level fence.",
  },
  {
    name: "#4818/#4840: thematic break * * * before 5-space ``` and 2-space marker",
    input: ["* * *", "     ```", "  <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  {
    name: "#4818/#4840: thematic break * * * before 5-space ``` and 4-space marker",
    input: ["* * *", "     ```", "    <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  {
    name: "#4818/#4840: thematic break * ** before 5-space ```",
    input: ["* **", "     ```", "  <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  {
    name: "#4818/#4840: thematic break - - - before 5-space ```",
    input: ["- - -", "     ```", "    <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  {
    name: "#4818/#4840: thematic break ___ before 5-space ```",
    input: ["___", "     ```", "  <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  {
    name: "#4818/#4840: indented thematic break before 5-space ```",
    input: ["  *  *  *", "     ```", "      <<note ¶0+>>", "Note body after rule."].join("\n"),
    opens: ["¶0+"],
    write: "Note body after rule.",
  },
  // EOF flush cases in prose and while writing.
  {
    name: "#4818: EOF marker directly after - ``` (app view keeps inside codeBlock)",
    input: "- ```\n<<note ¶end+>>",
    opens: [],
    prose: "- ```\n<<note ¶end+>>",
  },
  {
    name: "#4818: EOF marker after - ``` and blank line opens writing",
    input: "- ```\n\n<<note ¶end+>>",
    opens: ["¶end+"],
    prose: "- ```\n\n",
  },
  {
    name: "flushPending keeps EOF open marker inside unclosed fence as prose",
    input: "```\n<<note ¶0+>>",
    opens: [],
    prose: "```\n<<note ¶0+>>",
  },
  {
    name: "#4818: EOF partial open marker keeps held text",
    input: "- ```\n <<no",
    opens: [],
    prose: "- ```\n <<no",
  },
  {
    name: "#4840: EOF partial close marker while writing keeps held text",
    input: "<<note ¶0+>>\nBody line.\n<</no",
    opens: ["¶0+"],
    closes: 0,
    write: "Body line.\n<</no",
  },
  {
    name: "#4840: EOF partial close marker after list fence while writing keeps held text",
    input: "<<note ¶0+>>\n- ```\n  code\n<</no",
    opens: ["¶0+"],
    closes: 0,
    write: "- ```\n  code\n<</no",
  },
  {
    name: "flushPending keeps EOF close marker inside unclosed fence as written text",
    input: "<<note ¶0+>>\n```\n<</note>>",
    opens: ["¶0+"],
    closes: 0,
    write: "```\n<</note>>",
  },
  {
    name: "flushPending closes writing on EOF close marker after closed fence",
    input: "<<note ¶0+>>\n```\ncode\n```\n<</note>>",
    opens: ["¶0+"],
    closes: 1,
    write: "```\ncode\n```\n",
  },
];

describe("#4840 reply marker parser aligned with the app Markdown view", () => {
  // protects=every reviewed shape (round 1, round 2, #4818, #4840, and EOF flush) is classified as sample text when the app Markdown view draws it in a codeBlock and as a real marker otherwise (#4840); fails_when=createReplyMarkerParser disagrees with the app view or loses held EOF text
  it("handles the table of reviewed shapes and EOF flushes", () => {
    for (const tc of MARKER_SHAPE_CASES) {
      const result = summaryOf(parseChunks([tc.input]));
      expect(result.opens, tc.name).toEqual(tc.opens);
      if (tc.closes !== undefined) expect(result.closes, tc.name).toBe(tc.closes);
      if (tc.write !== undefined) expect(result.write, tc.name).toBe(tc.write);
      if (tc.prose !== undefined) expect(result.prose, tc.name).toBe(tc.prose);
      expect(result.reconstructed, tc.name).toBe(tc.input);
    }
  });

  // protects=for generated short replies mixing prose, lists, quotes, fences, rules, and HTML lines, <<note ¶0+>> opens writing if and only if markdownToBlocks does not put it inside a codeBlock (#4840); fails_when=markdownBlockRanges in createReplyMarkerParser diverges from markdownToBlocks
  it("opens writing on generated short replies iff markdownToBlocks keeps the marker outside a codeBlock", () => {
    const prefixes = buildGeneratedPrefixes();
    let inCodeCount = 0;
    let realOpenCount = 0;

    for (let i = 0; i < prefixes.length; i += 1) {
      const prefix = prefixes[i] as string;
      const indent = i % 3 === 0 ? "  " : "";
      const markerLine = `${indent}<<note ¶0+>>`;
      const atEof = i % 4 === 0;
      const input = atEof ? `${prefix}\n${markerLine}` : `${prefix}\n${markerLine}\nBody.`;

      const opened = parseChunks([input]).some((event) => event.kind === "open");
      const placement = markerPlacementInBlocks(
        markdownToBlocks(`${prefix}\n${markerLine}`),
        "<<note ¶0+>>",
      );
      expect(
        placement.inCodeBlock || placement.outsideCodeBlock,
        `marker missing from markdownToBlocks for:\n${prefix}\n${markerLine}`,
      ).toBe(true);

      if (placement.inCodeBlock) inCodeCount += 1;
      else realOpenCount += 1;

      expect(opened, `mismatch for open marker after:\n${prefix}`).toBe(!placement.inCodeBlock);
    }

    expect(inCodeCount).toBeGreaterThan(500);
    expect(realOpenCount).toBeGreaterThan(500);
  });

  // protects=for generated short written stretches, <</note>> closes writing if and only if markdownToBlocks does not put it inside a codeBlock (#4840); fails_when=closing marker detection diverges from markdownToBlocks
  it("closes writing on <</note>> over generated short stretches iff markdownToBlocks keeps it outside a codeBlock", () => {
    const prefixes = buildGeneratedPrefixes();
    let inCodeCount = 0;
    let realCloseCount = 0;

    for (let i = 0; i < prefixes.length; i += 1) {
      const prefix = prefixes[i] as string;
      const indent = i % 3 === 0 ? "  " : "";
      const closeLine = `${indent}<</note>>`;
      const atEof = i % 4 === 0;
      const input = atEof
        ? `<<note ¶0+>>\n${prefix}\n${closeLine}`
        : `<<note ¶0+>>\n${prefix}\n${closeLine}\nTail.`;

      const closed = parseChunks([input]).some((event) => event.kind === "close");
      const placement = markerPlacementInBlocks(
        markdownToBlocks(`${prefix}\n${closeLine}`),
        "<</note>>",
      );
      expect(
        placement.inCodeBlock || placement.outsideCodeBlock,
        `close marker missing from markdownToBlocks for:\n${prefix}\n${closeLine}`,
      ).toBe(true);

      if (placement.inCodeBlock) inCodeCount += 1;
      else realCloseCount += 1;

      expect(closed, `mismatch for close marker after:\n${prefix}`).toBe(!placement.inCodeBlock);
    }

    expect(inCodeCount).toBeGreaterThan(500);
    expect(realCloseCount).toBeGreaterThan(500);
  });

  // protects=the marker parser produces identical events and never loses or doubles a character across every chunk split (#4818, #4840); fails_when=chunk boundaries alter marker classification or drop/duplicate text
  it("never loses or doubles text and stays invariant across every split boundary", () => {
    const samples = [
      ...MARKER_SHAPE_CASES.map((tc) => tc.input),
      ["<<note ¶0+>>", "- ```", "  <</note>>", "  ```", "<</note>>", "Back to prose."].join("\n"),
      ["```", "<<note ¶0+>>", "```", "<<note ¶0+>>", "CRLF body.", "<</note>>", "Tail."].join(
        "\r\n",
      ),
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
