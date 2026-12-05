/**
 * True per-run Document reading coverage, multi-Document part reads, search vs full read,
 * workbook code reads, unreadable exclusion, compaction reset, resumed-session earlier reads,
 * unread-Note safeguard on propose_changes/create_mind, and SQLite persistence/scrubbing (#3977).
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import {
  type AgentLaunch,
  ALL_SHARED_ID,
  type ConsentRequest,
  type NoteRequestStart,
  type NoteTurnEvent,
} from "../../src/core/api";
import type { AnalysisJob } from "../../src/shared/analysis";
import { hasUnreadDocuments, shouldShowReadingLine } from "../../src/shared/readingCoverage";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { encryptedOfficeFile, xlsxOf } from "../helpers/office";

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

async function setupFolder(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    client?: OwnAiClient;
    docs: { name: string; content: string | Buffer }[];
    analysis?: (job: AnalysisJob) => FakeAnswer | Promise<FakeAnswer>;
    propose?: boolean;
  },
) {
  const { adapter, runs } = makeRunner(act);
  const consents: ConsentRequest[] = [];
  const { core, dataDir } = await startAgentsCore(
    checkingModel(),
    {
      ownAi: adapter,
      ...(options.analysis && { analysisRuntime: createFakeAnalysisRuntime(options.analysis) }),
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

  // protects=true coverage distinguishes full reads across parts, partial reads, search-only matches, and untouched Documents; search never counts as read, and steps + workedMs + reading persist across restarts and scrub on delete; fails_when=search counts as read, partial reads count as full, or persisted reading/steps are lost on reopen
  it("tracks full, partial, searched, and untouched Documents, persists across restart, and scrubs on delete", async () => {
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
          { name: "beta.md", content: longParagraphs("Beta report", 30) },
          { name: "gamma.md", content: "Gamma signal lantern amber beacon operates from dusk." },
          { name: "delta.md", content: "Delta customs office closes at 17:30." },
        ],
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
      chatModel: checkingModel(),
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
  it("tracks multi-Document readPart across parts and warns on propose_changes when Documents are unread", async () => {
    let proposeWhileUnread: { unreadDocuments?: string } | null = null;
    let createWhileComplete: { unreadDocuments?: string } | null = null;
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
          proposeWhileUnread = structured<{ unreadDocuments?: string }>(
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
        createWhileComplete = structured<{ unreadDocuments?: string }>(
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
      expect(proposeWhileUnread?.unreadDocuments).toMatch(/of 4 Documents/);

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
      expect(createWhileComplete?.unreadDocuments).toBeUndefined();
    } finally {
      await ctx.core.close();
    }
  });

  // protects=context compaction resets earlier read versions, unreadable Documents are excluded from total while listed in unreadable, and run_analysis workbook coverage distinguishes whole-sheet from partial-sheet/ranged reads; fails_when=compaction retains stale earlier reads, unreadable Documents inflate total, or partial workbook reads count as full
  it("resets coverage on compaction, excludes unreadable Documents from total, and tracks workbook code reads", async () => {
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
          await readWholeDocument(agent, ctx.docIds[0] ?? "");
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
        analysis: (job) => ({
          kind: "ok",
          stdout: `Ran ${job.inputs.length} input(s)`,
          stderr: "",
          files: [],
        }),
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
  });
});
