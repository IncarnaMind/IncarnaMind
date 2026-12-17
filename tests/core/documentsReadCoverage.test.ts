/**
 * True per-run Document reading coverage, multi-Document part reads, search vs full read,
 * workbook code reads, unreadable exclusion, compaction reset, resumed-session earlier reads,
 * unread-Note safeguard on propose_changes/create_mind, and SQLite persistence/scrubbing (#3977).
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type Core, DATABASE_FILE, type Logger } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import * as readCoverage from "../../src/core/agents/readCoverage";
import * as resultBound from "../../src/core/agents/resultBound";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import {
  type AgentLaunch,
  ALL_SHARED_ID,
  type ConsentRequest,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import type { AnalysisJob } from "../../src/shared/analysis";
import { setMindScope } from "../../src/shared/mindScope";
import { hasUnreadDocuments, shouldShowReadingLine } from "../../src/shared/readingCoverage";
import {
  agentsAdapter,
  buildAgentShim,
  captureLog,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { encryptedOfficeFile, xlsxOf } from "../helpers/office";
import { plainDeck } from "../helpers/pptx";
import { brokenRow, gone, withParts } from "../helpers/workbookParts";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function makeRunner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  connect: (launch: AgentLaunch) => Promise<Agent> = connectLegacyAgent,
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connect(request.server);
      try {
        return await act(agent, request);
      } finally {
        await agent.close?.();
      }
    },
  };
  return { adapter, runs };
}

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind).toBe("started");
  if (start.kind !== "started") throw new Error("Expected started turn");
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
    }, 15_000);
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

async function readWholeDocument(agent: Agent, documentId: string): Promise<void> {
  let result = structured<{ next: string | null }>(
    await agent.callTool({ name: "read_passages", arguments: { documentId } }),
  );
  while (result.next !== null) {
    result = structured<{ next: string | null }>(
      await agent.callTool({ name: "read_passages", arguments: { from: result.next } }),
    );
  }
}

async function emitWholeFileRead(request: RunRequest, match: string, id: string): Promise<void> {
  const folder = filesFolderOf(request);
  expect(folder).not.toBeNull();
  const index = await readFile(join(folder ?? "", "library", "INDEX.txt"), "utf8");
  const rel = [...index.matchAll(/^- ([^|]+?) \| /gm)]
    .map(([, path]) => (path ?? "").trim())
    .find((path) => path.includes(match));
  expect(rel, `Expected ${match} in INDEX.txt:\n${index}`).toBeTruthy();
  const value = rel?.startsWith("library/") ? rel : `library/${rel ?? ""}`;
  request.progress?.({
    kind: "own",
    id,
    action: { kind: "read", value, inFolder: true },
    state: "done",
  });
}

async function setupFolder(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    docs: { name: string; content: string | Buffer }[];
    analysis?: (job: AnalysisJob) => FakeAnswer;
    propose?: boolean;
    log?: Logger;
    files?: boolean;
  },
) {
  const { adapter, runs } = makeRunner(act);
  const consents: ConsentRequest[] = [];
  const filesAdapters =
    options.files === undefined
      ? { ownAi: adapter }
      : options.files
        ? await ownAiWithFiles(adapter, true)
        : { ...(await ownAiWithFiles(adapter, false)), conversationFiles: false as const };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    {
      ...filesAdapters,
      ...(options.log && { log: options.log }),
      ...(options.analysis && {
        analysisRuntime: createFakeAnalysisRuntime({ answer: options.analysis }),
      }),
    },
    { modelSetUp: false },
  );
  core.on("consent.requested", (request) => {
    consents.push(request);
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour filings", description: "" });
  const sourceDir = await createSourceFolder();
  const filePaths: string[] = [];
  for (const spec of options.docs) {
    const filePath =
      typeof spec.content === "string"
        ? await writeSourceFile(sourceDir, spec.name, spec.content)
        : join(sourceDir, spec.name);
    if (Buffer.isBuffer(spec.content)) {
      await writeFile(filePath, spec.content);
    }
    filePaths.push(filePath);
  }
  const processed = await addAndProcess(core, filePaths);
  const docIds: string[] = [];
  for (const doc of processed) {
    await core.assignDocumentGroup(doc.id, folder.id);
    docIds.push(doc.id);
  }
  const mind = await core.createMind({ title: "Harbour review", folderId: folder.id });
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [ALL_SHARED_ID],
    client: options.client ?? "claude-code",
    propose: options.propose ?? true,
  });
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  return { core, dataDir, folder, mind, pairing, docIds, sourceDir, events, runs };
}

function longParagraphs(label: string, count: number): string {
  return Array.from(
    { length: count },
    (_, i) =>
      `${label} section ${i + 1}: ` +
      `The harbour inspection recorded mooring tonnage, quay depth, tidal range, and berth availability for vessel group ${i + 1}. `.repeat(
        18,
      ),
  ).join("\n\n");
}

describe("Document reading coverage and persisted turn steps (#3977)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("uses the reading and compaction of a later held request sent ahead of an earlier one", async () => {
    const running = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<string>();
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("first request")) {
          await readWholeDocument(agent, ctx.docIds[0] ?? "");
          request.own?.meanwhile?.((id) => delivered.resolve(id));
          running.resolve();
          const id = await delivered.promise;
          request.progress?.({ kind: "taken", id });
          request.progress?.({ kind: "compacting" });
          request.progress?.({ kind: "compacted" });
          await readWholeDocument(agent, ctx.docIds[1] ?? "");
          return { kind: "finished", reply: "Read after compaction." };
        }
        await readWholeDocument(agent, ctx.docIds[2] ?? "");
        return { kind: "finished", reply: "Read the last document." };
      },
      {
        docs: [
          { name: "alpha.md", content: "Alpha states the first fact." },
          { name: "beta.md", content: "Beta states the second fact." },
          { name: "gamma.md", content: "Gamma states the third fact." },
        ],
      },
    );
    try {
      const first = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        pairingId: ctx.pairing.id,
        words: "first request",
      });
      if (first.kind !== "started") throw new Error("First request did not start");
      await running.promise;
      const earlier = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        conversationId: first.conversationId,
        pairingId: ctx.pairing.id,
        words: "earlier held request",
      });
      const later = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        conversationId: first.conversationId,
        pairingId: ctx.pairing.id,
        words: "later held request",
      });
      if (earlier.kind !== "sent" || later.kind !== "sent")
        throw new Error("Requests were not held");
      await ctx.core.sendNowInNote(first.conversationId, later.turnId);
      const ended = await vi.waitFor(() => {
        const event = ctx.events.find(
          (each) => each.turnId === earlier.turnId && each.state === "landed",
        );
        expect(event).toBeDefined();
        return event;
      });
      expect(ended?.reading).toMatchObject({ total: 3, read: 2, readEarlier: 1, readThisTurn: 1 });
      expect(ended?.reading?.documents.find((d) => d.name === "alpha")?.state).toBe("untouched");
      expect(ended?.reading?.documents.find((d) => d.name === "beta")?.state).toBe("earlier");
      expect(ended?.reading?.documents.find((d) => d.name === "gamma")?.state).toBe("read");
      expect(
        (await ctx.core.noteConversation(first.conversationId)).map((turn) => turn.id),
      ).toEqual([first.turnId, earlier.turnId, later.turnId]);
      await ctx.core.close();
      const reopened = startCore(ctx.dataDir, {
        ownAi: makeRunner(async (agent) => {
          await readWholeDocument(agent, ctx.docIds[2] ?? "");
          return { kind: "finished", reply: "Read after reopening." };
        }).adapter,
        agents: await agentsAdapter(ctx.dataDir),
        conversationFiles: false,
      });
      const events: NoteTurnEvent[] = [];
      reopened.on("agents.noteTurn", (event) => events.push(event));
      try {
        const next = await reopened.askInNote({
          mindId: ctx.mind.id,
          conversationId: first.conversationId,
          pairingId: ctx.pairing.id,
          words: "after reopening",
        });
        const after = await waitTurnEnded(reopened, next, events);
        expect(after.reading?.documents.find((d) => d.name === "alpha")?.state).toBe("untouched");
        expect(after.reading?.documents.find((d) => d.name === "beta")?.state).toBe("earlier");
        expect(after.reading?.documents.find((d) => d.name === "gamma")?.state).toBe("read");
      } finally {
        await reopened.close();
      }
    } finally {
      await ctx.core.close();
    }
  }, 60_000);

  it("keeps earlier reading from a conversation saved before start times were recorded", async () => {
    const ctx = await setupFolder(
      async (agent) => {
        await readWholeDocument(agent, ctx.docIds[0] ?? "");
        return { kind: "finished", reply: "Read the first document." };
      },
      {
        docs: [
          { name: "alpha.md", content: "Alpha states the first fact." },
          { name: "beta.md", content: "Beta states the second fact." },
        ],
      },
    );
    const first = await ctx.core.askInNote({
      mindId: ctx.mind.id,
      pairingId: ctx.pairing.id,
      words: "read alpha",
    });
    await waitTurnEnded(ctx.core, first, ctx.events);
    if (first.kind !== "started") throw new Error("First request did not start");
    await ctx.core.close();
    const db = openDatabase(join(ctx.dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE own_ai_turns SET started_at = NULL WHERE id = ?", [first.turnId]);
    } finally {
      db.close();
    }
    const reopened = startCore(ctx.dataDir, {
      ownAi: makeRunner(async (agent) => {
        await readWholeDocument(agent, ctx.docIds[1] ?? "");
        return { kind: "finished", reply: "Read the second document." };
      }).adapter,
      agents: await agentsAdapter(ctx.dataDir),
      conversationFiles: false,
    });
    const events: NoteTurnEvent[] = [];
    reopened.on("agents.noteTurn", (event) => events.push(event));
    try {
      const second = await reopened.askInNote({
        mindId: ctx.mind.id,
        conversationId: first.conversationId,
        pairingId: ctx.pairing.id,
        words: "read beta",
      });
      const ended = await waitTurnEnded(reopened, second, events);
      expect(ended.reading?.documents.find((d) => d.name === "alpha")?.state).toBe("earlier");
      expect(ended.reading?.documents.find((d) => d.name === "beta")?.state).toBe("read");
      const rows = queryDatabase<{ started_at: string | null }>(
        ctx.dataDir,
        "SELECT started_at FROM own_ai_turns WHERE conversation_id = ? ORDER BY created_at, rowid",
        [first.conversationId],
      );
      expect(rows[0]?.started_at).toBeNull();
      expect(rows[1]?.started_at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    } finally {
      await reopened.close();
    }
  }, 60_000);

  // protects=true coverage distinguishes full reads across parts, partial reads, search-only matches, and untouched Documents; search never counts as read, and steps + workedMs + reading persist across restarts and scrub on delete; fails_when=search counts as read, partial reads count as full, or persisted reading/steps are lost on reopen
  it("tracks full, partial, searched, and untouched Documents, persists across restart, and scrubs on delete (switch off)", async () => {
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("first check")) {
          // Read doc 0 in full across parts, read only part 1 of doc 1 (long), search doc 2, leave doc 3 untouched.
          await readWholeDocument(agent, ctx.docIds[0] ?? "");
          const part1 = structured<{ next: string | null }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { documentId: ctx.docIds[1] ?? "" },
            }),
          );
          expect(part1.next).not.toBeNull();
          await agent.callTool({
            name: "search",
            arguments: { query: "signal lantern amber", folderIds: [ctx.folder.id] },
          });
          return { kind: "finished", reply: "Reviewed what I read." };
        }
        // Second turn in same conversation: doc 0 is remembered as earlier, read doc 1 whole, leave doc 2 & 3 unread.
        await readWholeDocument(agent, ctx.docIds[1] ?? "");
        return { kind: "finished", reply: "Read the second report in full." };
      },
      {
        docs: [
          { name: "alpha.md", content: "Alpha berth depth is 11.4 metres at low water." },
          { name: "beta.md", content: longParagraphs("Beta report", 160) },
          { name: "gamma.md", content: "Gamma signal lantern amber beacon operates from dusk." },
          { name: "delta.md", content: "Delta customs office closes at 17:30." },
        ],
        files: false,
      },
    );

    const start1 = await ctx.core.askInNote({
      mindId: ctx.mind.id,
      words: "first check across these documents",
      pairingId: ctx.pairing.id,
    });
    const end1 = await waitTurnEnded(ctx.core, start1, ctx.events);
    expect(end1.state).toBe("landed");
    expect(end1.reading).toMatchObject({
      kind: "scope",
      total: 4,
      read: 1,
      readThisTurn: 1,
      readEarlier: 0,
      partial: 1,
      searched: 1,
      untouched: 1,
    });
    expect(hasUnreadDocuments(end1.reading)).toBe(true);
    expect(shouldShowReadingLine(end1.reading)).toBe(true);
    expect(end1.reading?.documents.map((d) => [d.name, d.state])).toEqual([
      ["delta", "untouched"],
      ["gamma", "searched"],
      ["beta", "partial"],
      ["alpha", "read"],
    ]);
    expect(typeof end1.workedMs).toBe("number");

    if (start1.kind !== "started") throw new Error("Expected started");
    const convId = start1.conversationId;

    // Second turn resumes same conversation: alpha.md counts as "earlier", beta.md as "read" -> 2 of 4 read.
    const start2 = await ctx.core.askInNote({
      mindId: ctx.mind.id,
      conversationId: convId,
      words: "finish reading beta",
      pairingId: ctx.pairing.id,
    });
    const end2 = await waitTurnEnded(ctx.core, start2, ctx.events);
    expect(end2.reading).toMatchObject({
      kind: "scope",
      total: 4,
      read: 2,
      readThisTurn: 1,
      readEarlier: 1,
      partial: 0,
      searched: 0,
      untouched: 2,
    });

    // Rename delta.md, close core, reopen from disk -> persisted steps, workedMs, reading, and refreshed name survive.
    await ctx.core.renameDocument(ctx.docIds[3] ?? "", "delta-renamed.md");
    await ctx.core.close();

    const reopened = startCore(ctx.dataDir, {
      ownAi: makeRunner(async () => ({ kind: "finished", reply: "ok" })).adapter,
      agents: await agentsAdapter(ctx.dataDir),
      conversationFiles: false,
    });
    try {
      const turns = await reopened.noteConversation(convId);
      expect(turns).toHaveLength(2);
      expect(turns[0]?.steps?.length).toBeGreaterThanOrEqual(3);
      expect(typeof turns[0]?.workedMs).toBe("number");
      expect(turns[0]?.reading).toMatchObject({
        total: 4,
        read: 1,
        partial: 1,
        searched: 1,
        untouched: 1,
      });
      expect(turns[0]?.reading?.documents[0]?.name).toBe("delta-renamed.md");
      expect(turns[1]?.reading).toMatchObject({
        total: 4,
        read: 2,
        readThisTurn: 1,
        readEarlier: 1,
        untouched: 2,
      });

      // Deleting the conversation scrubs persisted steps, worked_ms, reading, and read_versions.
      await reopened.deleteNoteConversation(convId);
      const scrubbed = queryDatabase<{
        steps: string;
        worked_ms: number | null;
        reading: string | null;
        read_versions: string;
        compacted: number;
      }>(
        ctx.dataDir,
        "SELECT steps, worked_ms, reading, read_versions, compacted FROM own_ai_turns WHERE conversation_id = ?",
        [convId],
      );
      expect(scrubbed.length).toBe(2);
      for (const row of scrubbed) {
        expect(row).toEqual({
          steps: "[]",
          worked_ms: null,
          reading: null,
          read_versions: "[]",
          compacted: 0,
        });
      }
    } finally {
      await reopened.close();
    }
  });

  // protects=multi-Document read_passages(folderId) across multiple parts marks Documents full only once every part containing them has been read, and returns unreadDocuments warning on propose_changes/create_mind when Documents remain unread; fails_when=reading part 1 of a multi-part Folder marks all Documents read or propose_changes omits the unreadDocuments warning
  it("tracks multi-Document readPart across parts and warns on propose_changes when Documents are unread (switch off)", async () => {
    const captured: {
      proposeWhileUnread?: { unreadDocuments?: string };
      createWhileComplete?: { unreadDocuments?: string };
    } = {};
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("part one only")) {
          // Read only part 1 of the Folder (multiple parts required due to long docs).
          const p1 = structured<{ part: number; parts: number; plan: string }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { folderId: ctx.folder.id, part: 1 },
            }),
          );
          expect(p1.parts).toBeGreaterThan(1);
          const noteRead = structured<{ version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: ctx.mind.id, named: true },
            }),
          );
          captured.proposeWhileUnread = structured<{ unreadDocuments?: string }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: ctx.mind.id,
                version: noteRead.version,
                changes: [{ paragraph: "¶0+", text: "Summary from part 1." }],
              },
            }),
          );
          return { kind: "finished", reply: "Drafted after part 1." };
        }
        // Read EVERY part of the Folder, then create_mind -> no unreadDocuments warning and all read!
        const p1 = structured<{ parts: number; plan: string }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { folderId: ctx.folder.id, part: 1 },
          }),
        );
        for (let part = 2; part <= p1.parts; part += 1) {
          await agent.callTool({
            name: "read_passages",
            arguments: { folderId: ctx.folder.id, part, plan: p1.plan },
          });
        }
        captured.createWhileComplete = structured<{ unreadDocuments?: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Complete synthesis",
              folderId: ctx.folder.id,
              markdown: "Covered every filing in the Folder.",
            },
          }),
        );
        return { kind: "finished", reply: "Covered all filings." };
      },
      {
        docs: [
          { name: "filing-01.md", content: longParagraphs("Filing 1", 75) },
          { name: "filing-02.md", content: longParagraphs("Filing 2", 75) },
          { name: "filing-03.md", content: longParagraphs("Filing 3", 75) },
          { name: "filing-04.md", content: longParagraphs("Filing 4", 75) },
        ],
        files: false,
      },
    );

    try {
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "part one only then draft",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(e1.state).toBe("landed");
      expect(e1.reading?.total).toBe(4);
      expect(e1.reading?.read).toBeLessThan(4);
      expect(hasUnreadDocuments(e1.reading)).toBe(true);
      expect(captured.proposeWhileUnread?.unreadDocuments).toMatch(/of 4 Documents/);

      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "read every part then create note",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(e2.state).toBe("landed");
      expect(e2.reading).toMatchObject({
        total: 4,
        read: 4,
        partial: 0,
        searched: 0,
        untouched: 0,
      });
      expect(hasUnreadDocuments(e2.reading)).toBe(false);
      expect(captured.createWhileComplete?.unreadDocuments).toBeUndefined();
    } finally {
      await ctx.core.close();
    }
  });

  // protects=context compaction resets earlier read versions, unreadable Documents are excluded from total while listed in unreadable, and run_analysis workbook coverage distinguishes whole-sheet from partial-sheet/ranged reads; fails_when=compaction retains stale earlier reads, unreadable Documents inflate total, or partial workbook reads count as full
  it.each([false, true])(
    "resets coverage on compaction, excludes unreadable Documents from total, and tracks workbook code reads (conversation files %s)",
    async (files) => {
      const workbook = xlsxOf([
        {
          name: "Revenue",
          rows: [
            ["Quarter", "Amount"],
            ["Q1", 120],
            ["Q2", 145],
          ],
        },
        {
          name: "Costs",
          rows: [
            ["Quarter", "Amount"],
            ["Q1", 80],
            ["Q2", 90],
          ],
        },
      ]);
      let compactedOnce = false;
      const ctx = await setupFolder(
        async (agent, request) => {
          if (request.prompt.includes("read before compaction")) {
            if (files) {
              await emitWholeFileRead(request, "memo", "read-memo");
            } else {
              await readWholeDocument(agent, ctx.docIds[0] ?? "");
            }
            return { kind: "finished", reply: "Read memo." };
          }
          if (request.prompt.includes("trigger compaction")) {
            if (!compactedOnce) {
              compactedOnce = true;
              request.progress?.({ kind: "compacting" });
              request.progress?.({ kind: "compacted" });
            }
            // Analyse only 1 of 2 sheets of the workbook -> partial!
            await agent.callTool({
              name: "run_analysis",
              arguments: {
                title: "Check revenue sheet",
                inputs: [{ name: "rev", documentId: ctx.docIds[1] ?? "", sheet: "Revenue" }],
                code: "print('Revenue sum:', 265)",
              },
            });
            return { kind: "finished", reply: "Checked revenue sheet." };
          }
          // Read the second sheet in the next uncompacted turn -> completes the workbook across turns!
          await agent.callTool({
            name: "run_analysis",
            arguments: {
              title: "Check costs sheet",
              inputs: [{ name: "costs", documentId: ctx.docIds[1] ?? "", sheet: "Costs" }],
              code: "print('Costs sum:', 170)",
            },
          });
          return { kind: "finished", reply: "Checked costs sheet." };
        },
        {
          docs: [
            { name: "memo.md", content: "Memo confirms Q2 budget target." },
            { name: "ledger.xlsx", content: workbook },
            { name: "locked.xlsx", content: encryptedOfficeFile() },
          ],
          analysis: () => ({}),
          files,
        },
      );

      try {
        const s1 = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          words: "read before compaction",
          pairingId: ctx.pairing.id,
        });
        const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
        // locked.xlsx is unreadable -> excluded from total (total is 2: memo.md + ledger.xlsx).
        expect(e1.reading).toMatchObject({
          total: 2,
          read: 1,
          untouched: 1,
        });
        expect(e1.reading?.unreadable?.map((u) => u.name)).toEqual(["locked"]);

        if (s1.kind !== "started") throw new Error("Expected started");
        const convId = s1.conversationId;

        // Turn 2 compacts mid-turn -> memo is no longer "earlier"; ledger read only 1 of 2 sheets -> partial.
        const s2 = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          conversationId: convId,
          words: "trigger compaction and check revenue",
          pairingId: ctx.pairing.id,
        });
        const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
        expect(e2.reading).toMatchObject({
          total: 2,
          read: 0,
          readEarlier: 0,
          partial: 1,
          untouched: 1,
        });
        expect(e2.reading?.documents.find((d) => d.name === "ledger")).toMatchObject({
          state: "partial",
          via: "code",
        });

        // Turn 3 reads Costs sheet (uncompacted after Turn 2) -> ledger now completes as read via code!
        const s3 = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          conversationId: convId,
          words: "check costs sheet",
          pairingId: ctx.pairing.id,
        });
        const e3 = await waitTurnEnded(ctx.core, s3, ctx.events);
        expect(e3.reading).toMatchObject({
          total: 2,
          read: 1,
          readThisTurn: 1,
          partial: 0,
          untouched: 1,
        });
        expect(e3.reading?.documents.find((d) => d.name === "ledger")).toMatchObject({
          state: "read",
          via: "code",
        });
      } finally {
        await ctx.core.close();
      }
    },
  );

  // protects=own_ai_turns.steps persists only an allowlist of display fields (never transient said text, file paths, write bodies, diffs, command values, or raw Tool inputs); fails_when=private paths, write bodies, command values, raw Tool inputs, or said text leak into own_ai_turns.steps
  it.each([false, true])(
    "persists only allowlisted display fields in own_ai_turns.steps, never private paths, write bodies, command values, raw Tool inputs, or said text (conversation files %s)",
    async (files) => {
      const privatePath = "/Users/private/secrets/tax-2026.txt";
      const privateChangePath = "/Users/private/secrets/ledger.csv";
      const privateWriteBody = "SECRET_WRITE_BODY_9941_PRIVATE";
      const privateDiff = "- old balance\n+ SECRET_DIFF_LINE_4412";
      const privateCommand = "cat /Users/private/secrets/id_rsa";
      const privateCommandDescription = "Check totals in /Users/private/secrets/payroll-q4.csv";
      const privateFolder = "/Users/private/secrets";
      const privateReason = "SECRET_COMMAND_REASON_1182";
      const privateToolName = "secret_internal_tool";
      const privateServer = "private-mcp-server";
      const privateToolInput = "RAW_TOOL_INPUT_TOKEN_7731";
      const transientSaid = "TRANSIENT_SAID_REPLY_TEXT_5520";

      const ctx = await setupFolder(
        async (agent, request) => {
          request.progress?.({ kind: "said", text: transientSaid });
          request.progress?.({
            kind: "own",
            id: "own-write",
            action: {
              kind: "write",
              value: privatePath,
              content: privateWriteBody,
              size: { kind: "new", count: 4 },
            },
            state: "done",
          });
          request.progress?.({
            kind: "own",
            id: "own-change",
            action: {
              kind: "change",
              value: privateChangePath,
              change: privateDiff,
              size: { kind: "changes", count: 2 },
            },
            state: "done",
          });
          request.progress?.({
            kind: "own",
            id: "own-command",
            action: {
              kind: "command",
              value: privateCommand,
              description: privateCommandDescription,
              folder: privateFolder,
              reason: privateReason,
            },
            state: "done",
          });
          request.progress?.({
            kind: "own",
            id: "own-tool",
            action: {
              kind: "tool",
              value: privateToolName,
              server: privateServer,
              input: [{ name: "token", value: privateToolInput }],
            },
            state: "done",
          });
          if (files) {
            await emitWholeFileRead(request, "brief", "read-brief");
          } else {
            await readWholeDocument(agent, ctx.docIds[0] ?? "");
          }
          return { kind: "finished", reply: "Done." };
        },
        {
          docs: [{ name: "brief.md", content: "Harbour brief for Q4." }],
          files,
        },
      );

      const start = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "review brief and check files",
        pairingId: ctx.pairing.id,
      });
      const ended = await waitTurnEnded(ctx.core, start, ctx.events);
      expect(ended.state).toBe("landed");
      const liveCmd = ended.steps.find(
        (step): step is Extract<typeof step, { kind: "own" }> =>
          step.kind === "own" && step.action.kind === "command",
      );
      expect(liveCmd?.action.description).toBe(privateCommandDescription);
      if (start.kind !== "started") throw new Error("Expected started");
      const convId = start.conversationId;
      await ctx.core.close();

      const rows = queryDatabase<{ steps: string; worked_ms: number | null }>(
        ctx.dataDir,
        "SELECT steps, worked_ms FROM own_ai_turns WHERE conversation_id = ?",
        [convId],
      );
      expect(rows).toHaveLength(1);
      const rawSteps = rows[0]?.steps ?? "";
      expect(typeof rows[0]?.worked_ms).toBe("number");
      for (const secret of [
        privatePath,
        privateChangePath,
        privateWriteBody,
        privateDiff,
        privateCommand,
        privateCommandDescription,
        "payroll-q4.csv",
        privateFolder,
        privateReason,
        privateToolName,
        privateServer,
        privateToolInput,
        transientSaid,
      ]) {
        expect(rawSteps).not.toContain(secret);
      }

      const reopened = startCore(ctx.dataDir, {
        ownAi: makeRunner(async () => ({ kind: "finished", reply: "ok" })).adapter,
        agents: await agentsAdapter(ctx.dataDir),
        conversationFiles: files,
      });
      try {
        const turns = await reopened.noteConversation(convId);
        const steps = turns[0]?.steps ?? [];
        expect(steps.some((step) => step.kind === "said")).toBe(false);
        const cmdStep = steps.find(
          (step): step is Extract<typeof step, { kind: "own" }> =>
            step.kind === "own" && step.action.kind === "command",
        );
        expect(cmdStep?.action).toEqual({
          kind: "command",
          value: "",
        });
        const writeStep = steps.find(
          (step): step is Extract<typeof step, { kind: "own" }> =>
            step.kind === "own" && step.action.kind === "write",
        );
        expect(writeStep?.action).toEqual({
          kind: "write",
          value: "",
          size: { kind: "new", count: 4 },
        });
        expect(steps.some((step) => step.kind === "call" && step.tool === "read_passages")).toBe(
          true,
        );
      } finally {
        await reopened.close();
      }
    },
  );

  // protects=run_analysis over the sheets a damaged workbook still has never counts it as read in full: a damaged sheet's rows before the damage, one with no rows, or one whose part is gone, on the indexed and the whole-file path (#3963); fails_when=what was read of a damaged workbook counts as all of it
  it.each([
    { damage: "rows before the damage", sheet2: brokenRow(4), read: ["Assumptions", "DCF"] },
    { damage: "a sheet with no rows", sheet2: brokenRow(1), read: ["Assumptions"] },
    { damage: "a sheet whose part is gone", sheet2: gone, read: ["Assumptions"] },
    { damage: "the whole-file path, a sheet gone", sheet2: gone, read: ["Big"], big: true },
  ])(
    "never counts a damaged workbook that run_analysis read as read in full: $damage",
    async ({ sheet2, read, big }) => {
      const book = big
        ? xlsxOf([
            {
              name: "Big",
              rows: [["Row", "Amount"], ...Array.from({ length: 20_001 }, (_, i) => [`R${i}`, i])],
            },
            {
              name: "Gone",
              rows: [
                ["Quarter", "Amount"],
                ["Q1", 1],
              ],
            },
          ])
        : await readFile(join(import.meta.dirname, "../fixtures/workbooks/dcf.xlsx"));
      const damaged = withParts(book, { "xl/worksheets/sheet2.xml": sheet2 });
      const ctx = await setupFolder(
        async (agent) => {
          for (const sheet of read) {
            await agent.callTool({
              name: "run_analysis",
              arguments: {
                title: `Sum ${sheet}`,
                inputs: [{ name: "rows", documentId: ctx.docIds[0] ?? "", sheet }],
                code: "print(len(inputs['rows']))",
              },
            });
          }
          return { kind: "finished", reply: "Checked the sheets." };
        },
        { docs: [{ name: "Book.xlsx", content: damaged }], analysis: () => ({}) },
      );
      try {
        const started = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          words: "check the sheets",
          pairingId: ctx.pairing.id,
        });
        const ended = await waitTurnEnded(ctx.core, started, ctx.events);
        expect(ended.reading?.documents.find((d) => d.name === "Book")).toMatchObject({
          state: "partial",
          via: "code",
        });
      } finally {
        await ctx.core.close();
      }
    },
  );

  // protects=Documents whose read Tool reports undecoded/unread text (notRead) never count as read in full in single-Document, multi-Document, or passageId reads; fails_when=a Document with notRead is reported as read in full
  it("never counts a Document with undecoded text (notRead) as read in full (switch off)", async () => {
    const damagedBytes = new Uint8Array(
      new TextEncoder().encode("第一季度港口费用为一百二十万元。\nSpring tides happen.\n"),
    );
    damagedBytes[damagedBytes.findIndex((byte) => byte >= 0xe0)] = 0xff;

    let damagedPassageId = "";
    const seenNotRead: { single?: string; multi?: string; byPassage?: string } = {};
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("single reads")) {
          await readWholeDocument(agent, ctx.docIds[0] ?? "");
          const damagedRes = structured<{
            next: string | null;
            notRead?: string;
            passages: { passageId: string }[];
          }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { documentId: ctx.docIds[1] ?? "" },
            }),
          );
          expect(damagedRes.next).toBeNull();
          seenNotRead.single = damagedRes.notRead;
          damagedPassageId = damagedRes.passages[0]?.passageId ?? "";
          return { kind: "finished", reply: "Read both individually." };
        }
        if (request.prompt.includes("multi read")) {
          const batch = structured<{ parts: number; notRead?: string }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { folderId: ctx.folder.id, part: 1 },
            }),
          );
          expect(batch.parts).toBe(1);
          seenNotRead.multi = batch.notRead;
          return { kind: "finished", reply: "Read Folder part 1." };
        }
        const byPassage = structured<{ next: string | null; notRead?: string }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { passageId: damagedPassageId },
          }),
        );
        expect(byPassage.next).toBeNull();
        seenNotRead.byPassage = byPassage.notRead;
        return { kind: "finished", reply: "Read by passageId." };
      },
      {
        docs: [
          { name: "clean.md", content: "Clean harbour schedule for Q1." },
          { name: "damaged.txt", content: Buffer.from(damagedBytes) },
        ],
        files: false,
      },
    );

    try {
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "single reads across folder",
        pairingId: ctx.pairing.id,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(seenNotRead.single).toBeTruthy();
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 1,
        untouched: 0,
      });
      expect(e1.reading?.documents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "clean", state: "read" }),
          expect.objectContaining({ name: "damaged", state: "partial" }),
        ]),
      );

      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "multi read of folder",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(seenNotRead.multi).toBeTruthy();
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 1,
        untouched: 0,
      });
      expect(e2.reading?.documents.find((d) => d.name === "damaged")?.state).toBe("partial");

      const s3 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "passage read of damaged",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e3 = await waitTurnEnded(ctx.core, s3, ctx.events);
      expect(seenNotRead.byPassage).toBeTruthy();
      expect(e3.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 1,
        untouched: 1,
      });
      expect(e3.reading?.documents.find((d) => d.name === "damaged")?.state).toBe("partial");
    } finally {
      await ctx.core.close();
    }
  });

  // protects=Documents whose read Tool result was truncated by the runner (onOutputTruncated) or cut by fitResult never count as read in full until cleanly re-read; fails_when=a truncated Tool result counts as a full read or persists as readEarlier
  it("never counts a runner-truncated (onOutputTruncated) or fitResult-cut Tool result as read in full (switch off)", async () => {
    let longPassageId = "";
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("runner cuts output twice")) {
          const read1 = structured<{ next: string | null; passages: { passageId: string }[] }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { documentId: ctx.docIds[0] ?? "" },
            }),
          );
          expect(read1.next).toBeNull();
          longPassageId = read1.passages[0]?.passageId ?? "";
          request.onOutputTruncated?.();
          // A second read in the same turn whose result is also truncated by the runner must also downgrade to partial.
          const read2 = structured<{ next: string | null }>(
            await agent.callTool({
              name: "read_passages",
              arguments: { documentId: ctx.docIds[1] ?? "" },
            }),
          );
          expect(read2.next).toBeNull();
          request.onOutputTruncated?.();
          return { kind: "finished", reply: "Attempted both reads." };
        }
        if (request.prompt.includes("read second cleanly")) {
          await readWholeDocument(agent, ctx.docIds[1] ?? "");
          return { kind: "finished", reply: "Read berths." };
        }
        if (request.prompt.includes("re-read first cleanly")) {
          await readWholeDocument(agent, ctx.docIds[0] ?? "");
          return { kind: "finished", reply: "Re-read harbour cleanly." };
        }
        // fitResult-cut path: read_passages by passageId fits DEFAULT_RESULT_BOUND (32 KB)
        // internally, then fitResult cuts it against the tighter bound from resultBoundFor.
        const cutRes = structured<{ shortened?: string; passages: unknown[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { passageId: longPassageId, before: 2, after: 10 },
          }),
        );
        expect(cutRes.shortened).toBeTruthy();
        return { kind: "finished", reply: "Got shortened passage result." };
      },
      {
        docs: [
          { name: "harbour.md", content: longParagraphs("Harbour log", 5) },
          { name: "berths.md", content: "Berth 4 holds vessels up to 140 metres." },
        ],
        files: false,
      },
    );

    try {
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "runner cuts output twice",
        pairingId: ctx.pairing.id,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 2,
        untouched: 0,
      });
      expect(e1.reading?.documents.find((d) => d.name === "harbour")?.state).toBe("partial");
      expect(e1.reading?.documents.find((d) => d.name === "berths")?.state).toBe("partial");
      expect(hasUnreadDocuments(e1.reading)).toBe(true);

      if (s1.kind !== "started") throw new Error("Expected started");
      const convId = s1.conversationId;

      // Turn 2 reads berths cleanly: harbour must NOT be remembered as readEarlier from the truncated turn.
      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        conversationId: convId,
        words: "read second cleanly",
        pairingId: ctx.pairing.id,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(e2.reading).toMatchObject({
        total: 2,
        read: 1,
        readThisTurn: 1,
        readEarlier: 0,
        untouched: 1,
      });

      // Turn 3 re-reads harbour without truncation -> now reaches 2 of 2 read!
      const s3 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        conversationId: convId,
        words: "re-read first cleanly",
        pairingId: ctx.pairing.id,
      });
      const e3 = await waitTurnEnded(ctx.core, s3, ctx.events);
      expect(e3.reading).toMatchObject({
        total: 2,
        read: 2,
        readThisTurn: 1,
        readEarlier: 1,
        partial: 0,
        untouched: 0,
      });

      // Fresh conversation: fitResult cuts the read_passages(passageId) payload against a tighter bound -> partial, NOT read.
      const boundSpy = vi
        .spyOn(resultBound, "resultBoundFor")
        .mockReturnValue({ tokens: 400, bytes: 1_500 });
      try {
        const s4 = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          words: "fitResult cuts passage payload",
          pairingId: ctx.pairing.id,
          conversationId: null,
        });
        const e4 = await waitTurnEnded(ctx.core, s4, ctx.events);
        expect(e4.reading).toMatchObject({
          kind: "scope",
          total: 2,
          read: 0,
          partial: 1,
          untouched: 1,
        });
        expect(e4.reading?.documents.find((d) => d.name === "harbour")?.state).toBe("partial");
      } finally {
        boundSpy.mockRestore();
      }
    } finally {
      await ctx.core.close();
    }
  });

  // protects=writing a Note (propose_changes or create_mind) in a known Document scope without calling any Document Tool still returns unreadDocuments and settles a reading summary, while a non-writing chat reply with no Document Tools leaves reading unset; fails_when=a zero-read write omits unreadDocuments or reading summary
  it("warns with unreadDocuments and reports reading summary when a write in a known scope reads nothing", async () => {
    const captured: {
      proposeResult?: { unreadDocuments?: string };
      createResult?: { unreadDocuments?: string };
    } = {};
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("write via propose")) {
          const noteRead = structured<{ version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: ctx.mind.id, named: true },
            }),
          );
          captured.proposeResult = structured<{ unreadDocuments?: string }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: ctx.mind.id,
                version: noteRead.version,
                changes: [{ paragraph: "¶0+", text: "Written without reading any Document." }],
              },
            }),
          );
          return { kind: "finished", reply: "Proposed a paragraph." };
        }
        if (request.prompt.includes("write via create")) {
          captured.createResult = structured<{ unreadDocuments?: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title: "Unread summary",
                folderId: ctx.folder.id,
                markdown: "Created without reading any Document.",
              },
            }),
          );
          return { kind: "finished", reply: "Created a new Note." };
        }
        return { kind: "finished", reply: "Just answering a quick question." };
      },
      {
        docs: [
          { name: "first.md", content: "First filing details." },
          { name: "second.md", content: "Second filing details." },
          { name: "third.md", content: "Third filing details." },
        ],
      },
    );

    try {
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "write via propose without reading",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(e1.state).toBe("landed");
      expect(captured.proposeResult?.unreadDocuments).toMatch(/0 of 3 Documents/);
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 3,
        read: 0,
        partial: 0,
        searched: 0,
        untouched: 3,
      });
      expect(hasUnreadDocuments(e1.reading)).toBe(true);

      if (s1.kind !== "started") throw new Error("Expected started");
      const persisted1 = await ctx.core.noteConversation(s1.conversationId);
      expect(persisted1[0]?.reading).toMatchObject({
        kind: "scope",
        total: 3,
        read: 0,
        untouched: 3,
      });

      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "write via create without reading",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(e2.state).toBe("landed");
      expect(captured.createResult?.unreadDocuments).toMatch(/0 of 3 Documents/);
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 3,
        read: 0,
        partial: 0,
        searched: 0,
        untouched: 3,
      });

      // Plain non-writing reply with no Document Tools still leaves reading unset.
      const s3 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "just say hello",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e3 = await waitTurnEnded(ctx.core, s3, ctx.events);
      expect(e3.state).toBe("landed");
      expect(e3.reading ?? null).toBeNull();
    } finally {
      await ctx.core.close();
    }
  });

  // protects=read_deck marks a one-slide deck whose single oversized shape was clipped by buildClipped as partial (never whole), while pagination by complete slides still accumulates to read in full; fails_when=a clipped single-shape slide counts as whole or multi-slide pagination stops accumulating coverage
  it("marks a clipped single-shape slide partial while keeping complete-slide deck pagination accumulating to full read", async () => {
    const clippedDeck = plainDeck([
      {
        lines: [
          "Harbour berth operational log entry with vessel tonnage and quay depth details. ".repeat(
            600,
          ),
        ],
      },
    ]);
    const pagedDeck = plainDeck([
      {
        title: "Slide 1",
        lines: ["Slide one harbour berth review detail and cargo inspection record. ".repeat(340)],
      },
      {
        title: "Slide 2",
        lines: ["Slide two harbour berth review detail and tidal schedule record. ".repeat(340)],
      },
    ]);
    const seen: {
      clipped?: { truncated?: boolean; nextShape?: number };
      paged1?: { truncated?: boolean; nextSlides?: number[] };
      paged2?: { truncated?: boolean };
    } = {};

    const ctx = await setupFolder(
      async (agent) => {
        seen.clipped = structured<{ truncated?: boolean; nextShape?: number }>(
          await agent.callTool({
            name: "read_deck",
            arguments: { documentId: ctx.docIds[0] ?? "" },
          }),
        );
        seen.paged1 = structured<{ truncated?: boolean; nextSlides?: number[] }>(
          await agent.callTool({
            name: "read_deck",
            arguments: { documentId: ctx.docIds[1] ?? "" },
          }),
        );
        seen.paged2 = structured<{ truncated?: boolean }>(
          await agent.callTool({
            name: "read_deck",
            arguments: { documentId: ctx.docIds[1] ?? "", slides: [2] },
          }),
        );
        return { kind: "finished", reply: "Reviewed both decks." };
      },
      {
        docs: [
          { name: "clipped.pptx", content: clippedDeck },
          { name: "paged.pptx", content: pagedDeck },
        ],
      },
    );

    try {
      const start = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "read both decks",
        pairingId: ctx.pairing.id,
      });
      const ended = await waitTurnEnded(ctx.core, start, ctx.events);
      expect(ended.state).toBe("landed");
      expect(seen.clipped?.truncated).toBe(true);
      expect(seen.clipped?.nextShape).toBeUndefined();
      expect(seen.paged1?.truncated).toBe(true);
      expect(seen.paged1?.nextSlides).toEqual([2]);
      expect(seen.paged2?.truncated).toBeUndefined();
      expect(ended.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 1,
        partial: 1,
        untouched: 0,
      });
      expect(ended.reading?.documents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "clipped", state: "partial" }),
          expect.objectContaining({ name: "paged", state: "read" }),
        ]),
      );
    } finally {
      await ctx.core.close();
    }
  });

  // protects=a throwing coverage lookup during close still settles the turn via endTurn with reply, steps, worked time, and reading null, logging the failure; fails_when=the turn stays stuck in working or drops reply/steps/workedMs
  it.each([false, true])(
    "settles the turn and logs when coverage lookup throws during close (conversation files %s)",
    async (files) => {
      const log = captureLog();
      const ctx = await setupFolder(
        async (agent, request) => {
          if (files) {
            await emitWholeFileRead(request, "brief", "read-brief");
          } else {
            await readWholeDocument(agent, ctx.docIds[0] ?? "");
          }
          return { kind: "finished", reply: "Settled despite coverage error." };
        },
        {
          docs: [{ name: "brief.md", content: "Harbour brief for Q4." }],
          log,
          files,
        },
      );

      const boom = vi.spyOn(readCoverage, "earlierReadingFrom").mockImplementation(() => {
        throw new Error("coverage lookup boom");
      });
      try {
        const start = await ctx.core.askInNote({
          mindId: ctx.mind.id,
          words: "read brief",
          pairingId: ctx.pairing.id,
        });
        const ended = await waitTurnEnded(ctx.core, start, ctx.events);
        expect(ended.state).toBe("landed");
        expect(ended.reply).toBe("Settled despite coverage error.");
        expect(ended.reading).toBeNull();
        expect(typeof ended.workedMs).toBe("number");
        expect(
          ended.steps.some((step) => step.kind === "call" && step.tool === "read_passages"),
        ).toBe(true);
        if (start.kind !== "started") throw new Error("Expected started");
        const persisted = await ctx.core.noteConversation(start.conversationId);
        expect(persisted).toHaveLength(1);
        expect(persisted[0]?.outcome).toBe("landed");
        expect(persisted[0]?.reply).toBe("Settled despite coverage error.");
        expect(persisted[0]?.reading ?? null).toBeNull();
        expect(typeof persisted[0]?.workedMs).toBe("number");
        expect(persisted[0]?.steps?.length).toBeGreaterThanOrEqual(1);
        expect(
          log.lines.some((line) => line.includes("agents.ownAiConversation.readingFailed")),
        ).toBe(true);
      } finally {
        boom.mockRestore();
        await ctx.core.close();
      }
    },
  );

  // protects=a coverage lookup that throws after propose_changes or create_mind has written keeps the write's result, logs the failure, and omits unreadDocuments instead of returning a Tool error; fails_when=a completed write turns into a Tool error
  it("keeps propose_changes and create_mind results when coverage lookup throws after writing", async () => {
    const log = captureLog();
    const captured: {
      proposed?: { unreadDocuments?: string };
      created?: { mindId: string; unreadDocuments?: string };
    } = {};
    const ctx = await setupFolder(
      async (agent, request) => {
        if (request.prompt.includes("propose now")) {
          const noteRead = structured<{ version: string }>(
            await agent.callTool({
              name: "read_mind",
              arguments: { mindId: ctx.mind.id, named: true },
            }),
          );
          captured.proposed = structured<{ unreadDocuments?: string }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId: ctx.mind.id,
                version: noteRead.version,
                changes: [{ paragraph: "¶0+", text: "Written while coverage lookup fails." }],
              },
            }),
          );
          return { kind: "finished", reply: "Proposed change." };
        }
        captured.created = structured<{ mindId: string; unreadDocuments?: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: {
              title: "Created under coverage error",
              folderId: ctx.folder.id,
              markdown: "Body written while coverage lookup fails.",
            },
          }),
        );
        return { kind: "finished", reply: "Created Note." };
      },
      {
        docs: [{ name: "memo.md", content: "Harbour memo." }],
        log,
      },
    );

    const boom = vi.spyOn(readCoverage, "earlierReadingFrom").mockImplementation(() => {
      throw new Error("coverage lookup boom");
    });
    try {
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "propose now",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(e1.state).toBe("landed");
      expect(captured.proposed).toBeDefined();
      expect(captured.proposed?.unreadDocuments).toBeUndefined();

      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "create now",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(e2.state).toBe("landed");
      expect(captured.created?.mindId).toBeTruthy();
      expect(captured.created?.unreadDocuments).toBeUndefined();
      const minds = await ctx.core.listMinds();
      expect(minds.some((mind) => mind.id === captured.created?.mindId)).toBe(true);
      expect(
        log.lines.some((line) => line.includes("agents.ownAiConversation.readingFailed")),
      ).toBe(true);
    } finally {
      boom.mockRestore();
      await ctx.core.close();
    }
  });

  // protects=a reply that read nothing and did not write still reports an explicitly selected Document set (via request scope or saved Note scope) as unread; fails_when=explicitly selected Documents disappear with reading null
  it("reports explicitly selected Documents as unread on a reply that read nothing", async () => {
    const ctx = await setupFolder(
      async () => ({ kind: "finished", reply: "Answered without opening any Document." }),
      {
        docs: [
          { name: "alpha.md", content: "Alpha filing." },
          { name: "beta.md", content: "Beta filing." },
          { name: "gamma.md", content: "Gamma filing." },
        ],
      },
    );

    const client = await connectToMind(ctx.core, ctx.mind.id);
    try {
      // 1. Explicit request scope with zero Document Tools and no Note writes.
      const s1 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "answer using these two selected documents",
        pairingId: ctx.pairing.id,
        scope: {
          folderIds: [],
          tagIds: [],
          documentIds: [ctx.docIds[0] ?? "", ctx.docIds[1] ?? ""],
        },
        conversationId: null,
      });
      const e1 = await waitTurnEnded(ctx.core, s1, ctx.events);
      expect(e1.state).toBe("landed");
      expect(e1.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 0,
        searched: 0,
        untouched: 2,
      });
      expect(e1.reading?.documents.map((d) => [d.name, d.state])).toEqual([
        ["alpha", "untouched"],
        ["beta", "untouched"],
      ]);

      // 2. Saved Note scope with zero Document Tools and no Note writes.
      setMindScope(client.doc, {
        folderIds: [],
        tagIds: [],
        documentIds: [ctx.docIds[0] ?? "", ctx.docIds[2] ?? ""],
      });
      await client.settled();
      const s2 = await ctx.core.askInNote({
        mindId: ctx.mind.id,
        words: "answer from the saved note scope",
        pairingId: ctx.pairing.id,
        conversationId: null,
      });
      const e2 = await waitTurnEnded(ctx.core, s2, ctx.events);
      expect(e2.state).toBe("landed");
      expect(e2.reading).toMatchObject({
        kind: "scope",
        total: 2,
        read: 0,
        partial: 0,
        searched: 0,
        untouched: 2,
      });
      expect(e2.reading?.documents.map((d) => [d.name, d.state])).toEqual([
        ["alpha", "untouched"],
        ["gamma", "untouched"],
      ]);
    } finally {
      await ctx.core.close();
    }
  });
});
