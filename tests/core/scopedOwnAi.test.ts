/**
 * Scoped asks and Checks on a ticked-only own AI (#4275):
 * - `promptOf` is byte-identical when unscoped and names the Note's chosen Search scope when set;
 * - `search` and `searchPhrases` without `folderIds` default to the Note's chosen Search scope
 *   (a default, never a permission: explicit `folderIds` still searches any Folder the pairing reaches);
 * - follow-up turns keep the Note's scope, and clearing `mindScope` widens subsequent turns at once;
 * - Check on a scoped Note succeeds when the pairing's reach covers the scope, and refuses
 *   `beyond-reach` when a chosen Document lies outside the pairing's reach;
 * - `getAgents().consentTakenBack` reports pairings whose consent was revoked in Privacy.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { promptOf } from "../../src/core/agents/noteRequestPrompt";
import {
  createNoteScopeCallbacks,
  resolveNoteSearchScope,
} from "../../src/core/agents/noteSearchScope";
import {
  isChosenScopeWithinReach,
  isMarkScopeBeyondReach,
  omittedChosenNotices,
  toldCheckRow,
} from "../../src/core/answers/checks/chosenScopeReach";
import {
  ALL_SHARED_ID,
  MIND_CONTENT_FIELD,
  NOT_IN_A_FOLDER_ID,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
  type SearchScope,
} from "../../src/core/api";
import type { openDatabase } from "../../src/core/storage";
import { decideNoneNotice } from "../../src/renderer/src/askNoneNotice";
import { readNoteState } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { setMindScope } from "../../src/shared/mindScope";
import { type CheckRow, checkRows } from "../../src/shared/noteHealth";
import { decideProposals } from "../../src/shared/proposals";
import { NO_SCOPE } from "../../src/shared/searchScope";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  startAgentsCore,
  startMeetingAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { seedDocumentTag, seedTag } from "../helpers/tags";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

function scriptedRunner(handler: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const prompts: string[] = [];
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      prompts.push(request.prompt);
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await handler(agent, request);
      } finally {
        await agent.close();
      }
    },
    purge: async () => true,
  };
  return { adapter, prompts };
}

async function setupScopedCore(
  handler: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  folderIds: string[] = [ALL_SHARED_ID],
  files?: boolean,
) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const shim = await buildAgentShim();
  const run = scriptedRunner(handler);
  const filesAdapters =
    files === undefined
      ? { ownAi: run.adapter }
      : files
        ? await ownAiWithFiles(run.adapter, true)
        : { ...(await ownAiWithFiles(run.adapter, false)), conversationFiles: false as const };
  const core = startCore(dataDir, {
    ...filesAdapters,
    agents: {
      ...(await agentsAdapter(dataDir)),
      shimScript: shim,
    },
  });
  const stop = () => core.close();

  const harbor = await core.createLibraryGroup({ name: "Harbor", description: "Coastal logs." });
  const desert = await core.createLibraryGroup({ name: "Desert", description: "Inland logs." });
  const [docA, docB, docC] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbor-A.md",
      "# Harbor A\n\nThe beacon flashes every six seconds at the north pier.\n",
    ),
    await writeSourceFile(
      sources,
      "Harbor-B.md",
      "# Harbor B\n\nThe beacon lantern runs on solar batteries in winter.\n",
    ),
    await writeSourceFile(
      sources,
      "Desert-C.md",
      "# Desert C\n\nThe beacon tower in the dunes flashes red at dusk.\n",
    ),
  ]);
  if (!docA || !docB || !docC) throw new Error("Documents were not added.");
  await core.assignDocumentGroup(docA.id, harbor.id);
  await core.assignDocumentGroup(docB.id, harbor.id);
  await core.assignDocumentGroup(docC.id, desert.id);

  await core.setOwnAiProgram("claude-code", true);
  const agents = await core.getAgents();
  const pairing = agents.pairings.find((each) => each.client === "claude-code");
  if (!pairing) throw new Error("Claude Code pairing missing.");
  if (folderIds.length !== 1 || folderIds[0] !== ALL_SHARED_ID) {
    await core.updateAgent(pairing.id, { folderIds });
  }

  const turns: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => {
    if (event.state !== "working") turns.push(event);
  });
  const waitForTurn = async (count: number) => {
    const deadline = Date.now() + 15_000;
    while (turns.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(turns.length).toBeGreaterThanOrEqual(count);
  };

  return {
    core,
    dataDir,
    sources,
    stop,
    run,
    harbor,
    desert,
    docA,
    docB,
    docC,
    pairing,
    turns,
    waitForTurn,
  };
}

describe("scoped asks and Checks on a ticked-only own AI (#4275)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("keeps promptOf byte-identical when unscoped and names Folders and Documents when scoped", () => {
    const withoutArg = promptOf(
      "Draft",
      "mind-1",
      "Summarize the beacon logs.",
      "",
      "",
      null,
      "English",
      true,
      null,
      false,
      true,
      undefined,
    );
    const withNull = promptOf(
      "Draft",
      "mind-1",
      "Summarize the beacon logs.",
      "",
      "",
      null,
      "English",
      true,
      null,
      false,
      true,
      undefined,
      null,
    );
    expect(withNull).toBe(withoutArg);
    expect(withNull).not.toContain("Search scope is narrowed");

    const withDocs = promptOf(
      "Draft",
      "mind-1",
      "Summarize the beacon logs.",
      "",
      "",
      null,
      "English",
      true,
      null,
      false,
      true,
      undefined,
      {
        folders: [],
        documents: [
          { id: "doc-a", name: "Harbor-A.md" },
          { id: "doc-b", name: "Harbor-B.md" },
        ],
      },
    );
    expect(withDocs).toContain(
      "This note's Search scope is narrowed to: “Harbor-A.md” (documentId: doc-a); “Harbor-B.md” (documentId: doc-b).",
    );

    const withFolder = promptOf(
      "Draft",
      "mind-1",
      "Summarize the beacon logs.",
      "",
      "",
      null,
      "English",
      true,
      null,
      false,
      true,
      undefined,
      {
        folders: [{ id: "folder-h", name: "Harbor" }],
        documents: [],
      },
    );
    expect(withFolder).toContain(
      "This note's Search scope is narrowed to: Folder “Harbor” (folderId: folder-h).",
    );
  });

  it("defaults search to the Note's chosen Search scope, keeps it on follow-up, allows explicit folderIds, and widens when cleared (switch off)", async () => {
    const searchDocIdsByTurn: string[][] = [];
    const explicitDesertDocIds: string[][] = [];
    let turnIndex = 0;

    const env = await setupScopedCore(
      async (agent) => {
        turnIndex += 1;
        const defaultHit = structured<{ passages: { documentId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "beacon" } }),
        );
        searchDocIdsByTurn.push([...new Set(defaultHit.passages.map((p) => p.documentId))].sort());
        if (turnIndex === 1) {
          // Explicit folderIds is NOT refused: Note scope is a search default, not a permission.
          const explicitHit = structured<{ passages: { documentId: string }[] }>(
            await agent.callTool({
              name: "search",
              arguments: { query: "beacon", folderIds: [env.desert.id] },
            }),
          );
          explicitDesertDocIds.push(
            [...new Set(explicitHit.passages.map((p) => p.documentId))].sort(),
          );
        }
        return { kind: "finished", reply: `Turn ${turnIndex} done.` };
      },
      [ALL_SHARED_ID],
      false,
    );

    try {
      const scope: SearchScope = {
        folderIds: [],
        tagIds: [],
        documentIds: [env.docA.id, env.docB.id],
      };
      const created = await env.core.createMind({
        title: "Beacon Summary",
        folderId: env.harbor.id,
        scope,
      });

      // Turn 1: scoped prompt + default search hits Harbor-A & Harbor-B only; explicit folderIds reaches Desert-C.
      const first = await env.core.askInNote({ mindId: created.id, words: "What about beacons?" });
      expect(first.kind).toBe("started");
      await env.waitForTurn(1);
      expect(env.run.prompts[0]).toContain("“Harbor-A”");
      expect(env.run.prompts[0]).toContain("“Harbor-B”");
      expect(env.run.prompts[0]).not.toContain("Desert-C");
      expect(searchDocIdsByTurn[0]).toEqual([env.docA.id, env.docB.id].sort());
      expect(explicitDesertDocIds[0]).toEqual([env.docC.id]);

      // Turn 2 (follow-up): keeps the Note's scope automatically.
      const second = await env.core.askInNote({ mindId: created.id, words: "And in winter?" });
      expect(second.kind).toBe("started");
      await env.waitForTurn(2);
      expect(env.run.prompts[1]).toContain("“Harbor-A”");
      expect(env.run.prompts[1]).toContain("“Harbor-B”");
      expect(searchDocIdsByTurn[1]).toEqual([env.docA.id, env.docB.id].sort());

      // Clear the Note's Search scope (removing the chip on the Note's foot): Turn 3 widens immediately.
      const client = await connectToMind(env.core, created.id);
      setMindScope(client.doc, NO_SCOPE);
      await client.settled();

      const third = await env.core.askInNote({ mindId: created.id, words: "Check everywhere." });
      expect(third.kind).toBe("started");
      await env.waitForTurn(3);
      expect(env.run.prompts[2]).not.toContain("Search scope is narrowed");
      expect(searchDocIdsByTurn[2]).toEqual([env.docA.id, env.docB.id, env.docC.id].sort());
    } finally {
      await env.stop();
    }
  });

  it("lays out only the Note's chosen Search scope in library/INDEX.txt, keeps it on follow-up, and widens when cleared (conversation files true)", async () => {
    const indexesByTurn: string[] = [];
    let turnIndex = 0;

    const env = await setupScopedCore(
      async (_agent, request) => {
        turnIndex += 1;
        const folder = filesFolderOf(request);
        expect(folder).not.toBeNull();
        indexesByTurn.push(readFileSync(join(folder ?? "", "library", "INDEX.txt"), "utf8"));
        return { kind: "finished", reply: `Turn ${turnIndex} done.` };
      },
      [ALL_SHARED_ID],
      true,
    );

    try {
      const scope: SearchScope = {
        folderIds: [],
        tagIds: [],
        documentIds: [env.docA.id, env.docB.id],
      };
      const created = await env.core.createMind({
        title: "Beacon Summary",
        folderId: env.harbor.id,
        scope,
      });

      const first = await env.core.askInNote({ mindId: created.id, words: "What about beacons?" });
      expect(first.kind).toBe("started");
      await env.waitForTurn(1);
      expect(env.run.prompts[0]).toContain("“Harbor-A”");
      expect(env.run.prompts[0]).toContain("“Harbor-B”");
      expect(env.run.prompts[0]).not.toContain("Desert-C");
      expect(indexesByTurn[0]).toContain("Harbor-A");
      expect(indexesByTurn[0]).toContain("Harbor-B");
      expect(indexesByTurn[0]).not.toContain("Desert-C");

      const second = await env.core.askInNote({ mindId: created.id, words: "And in winter?" });
      expect(second.kind).toBe("started");
      await env.waitForTurn(2);
      expect(env.run.prompts[1]).toContain("“Harbor-A”");
      expect(env.run.prompts[1]).toContain("“Harbor-B”");
      expect(indexesByTurn[1]).toContain("Harbor-A");
      expect(indexesByTurn[1]).toContain("Harbor-B");
      expect(indexesByTurn[1]).not.toContain("Desert-C");

      const client = await connectToMind(env.core, created.id);
      setMindScope(client.doc, NO_SCOPE);
      await client.settled();

      const third = await env.core.askInNote({ mindId: created.id, words: "Check everywhere." });
      expect(third.kind).toBe("started");
      await env.waitForTurn(3);
      expect(env.run.prompts[2]).not.toContain("Search scope is narrowed");
      expect(indexesByTurn[2]).toContain("Harbor-A");
      expect(indexesByTurn[2]).toContain("Harbor-B");
      expect(indexesByTurn[2]).toContain("Desert-C");
    } finally {
      await env.stop();
    }
  });

  it("checks a scoped Note when the AI's reach covers its scope, and refuses beyond-reach when it does not", async () => {
    const CLAIM = "The beacon flashes every six seconds at the north pier.";
    const checkHandler = async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "beacon flashes six seconds" },
        }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: {
            citations: passages.map(({ passageId }) => ({
              passageId,
              quote: "The beacon flashes every six seconds at the north pier.",
            })),
          },
        }),
      );
      const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
      const n = given.sentences.find((each) => each.text === CLAIM)?.n;
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n, verdict: "supported", cites: [cite] }],
          },
        }),
      );
      return { kind: "finished", reply: "" };
    };

    // Case 1: AI reaches Harbor (all Documents) -> Check on a Note scoped to Harbor-A + Harbor-B succeeds.
    const covered = await setupScopedCore(checkHandler);
    try {
      const mind = await covered.core.createMind({
        title: "Scoped Check OK",
        folderId: covered.harbor.id,
        scope: { folderIds: [], tagIds: [], documentIds: [covered.docA.id, covered.docB.id] },
      });
      const client = await connectToMind(covered.core, mind.id);
      writeMind(client, [note(CLAIM)]);
      await client.settled();
      const ended: OwnAiCheckEnd[] = [];
      covered.core.on("agents.ownCheck", (end) => ended.push(end));

      const started = await covered.core.checkWithOwnAi(mind.id);
      expect(started).toEqual({
        kind: "started",
        pairing: covered.pairing,
        progress: { done: 0, total: 1 },
      });
      const deadline = Date.now() + 15_000;
      while (ended.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(ended).toEqual([
        expect.objectContaining({ mindId: mind.id, outcome: "landed", problem: null }),
      ]);
    } finally {
      await covered.stop();
    }

    // Case 2: AI reaches Harbor ONLY, Note's chosen scope includes Desert-C -> check_mind_yourself refuses beyond-reach.
    let partialRefusal = "";
    const partial = await setupScopedCore(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const res = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      })) as { isError?: boolean; content?: { text?: string }[] };
      if (res.isError) partialRefusal = res.content?.[0]?.text ?? "";
      return { kind: "finished", reply: "" };
    }, []);
    try {
      await partial.core.updateAgent(partial.pairing.id, { folderIds: [partial.harbor.id] });
      const mind = await partial.core.createMind({
        title: "Scoped Check Beyond Reach",
        folderId: partial.harbor.id,
        scope: { folderIds: [], tagIds: [], documentIds: [partial.docA.id, partial.docC.id] },
      });
      const client = await connectToMind(partial.core, mind.id);
      writeMind(client, [note(CLAIM)]);
      await client.settled();

      const ended: OwnAiCheckEnd[] = [];
      partial.core.on("agents.ownCheck", (end) => ended.push(end));
      const result = await partial.core.checkWithOwnAi(mind.id);
      if (result.kind === "started") {
        const deadline = Date.now() + 15_000;
        while (ended.length === 0 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(ended).toEqual([
          expect.objectContaining({ mindId: mind.id, outcome: "failed", problem: "beyond-reach" }),
        ]);
        expect(partialRefusal).not.toBe("");
      } else {
        expect(result).toMatchObject({ kind: "problem", problem: "beyond-reach" });
      }
    } finally {
      await partial.stop();
    }
  });

  // protects=after report_check ends a conversation check on a Note with a chosen Search scope within the AI's reach, the counts returned to the AI match the marks on the page rather than masking every chosen-scope mark as notChecked/unseen, while a mark whose chosen scope reaches beyond the AI still stays masked (#4275); fails_when=report_check returns supported: 0 and notChecked: 2 with countedUnseen on a scoped Note the AI itself just checked
  it.each([false, true])(
    "returns page-matching counts from report_check on a scoped Note within reach, and masks chosen scopes beyond reach (conversation files %s)",
    async (files) => {
      const CLAIM_1 = "The beacon flashes every six seconds at the north pier.";
      const CLAIM_2 = "The beacon lantern runs on solar batteries in winter.";
      const reportedResults: {
        counts?: {
          supported: number;
          needLook: number;
          notChecked: number;
          canBeCited: number;
          ownViews: number;
        };
        next?: string;
      }[] = [];

      let handlerError: unknown = null;
      const env = await setupScopedCore(
        async (agent, request) => {
          try {
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const filesFolder = filesFolderOf(request);
            if (request.prompt.includes("Write both beacon claims")) {
              let text = `${CLAIM_1}\n\n${CLAIM_2}`;
              if (!files) {
                const { passages: p1 } = structured<{ passages: { passageId: string }[] }>(
                  await agent.callTool({
                    name: "search",
                    arguments: { query: "beacon flashes six seconds" },
                  }),
                );
                const { passages: p2 } = structured<{ passages: { passageId: string }[] }>(
                  await agent.callTool({
                    name: "search",
                    arguments: { query: "beacon lantern solar batteries" },
                  }),
                );
                const { citations: c1 } = structured<{ citations: { cite: string | null }[] }>(
                  await agent.callTool({
                    name: "cite",
                    arguments: {
                      citations: p1.map(({ passageId }) => ({ passageId, quote: CLAIM_1 })),
                    },
                  }),
                );
                const { citations: c2 } = structured<{ citations: { cite: string | null }[] }>(
                  await agent.callTool({
                    name: "cite",
                    arguments: {
                      citations: p2.map(({ passageId }) => ({ passageId, quote: CLAIM_2 })),
                    },
                  }),
                );
                const cite1 = c1.find((each) => each.cite !== null)?.cite ?? "";
                const cite2 = c2.find((each) => each.cite !== null)?.cite ?? "";
                text = `${CLAIM_1.slice(0, -1)} ${cite1}.\n\n${CLAIM_2.slice(0, -1)} ${cite2}.`;
              }
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId,
                    changes: [{ paragraph: "¶0+", text }],
                  },
                }),
              );
              return { kind: "finished", reply: "Wrote both claims." };
            }
            const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            const results = [];
            for (const s of given.sentences) {
              const isPier = s.text.includes("north pier");
              const query = isPier
                ? "beacon flashes six seconds"
                : "beacon lantern solar batteries";
              const quote = isPier ? CLAIM_1 : CLAIM_2;
              let cite: string | { file: string; quote: string } | null = null;
              if (filesFolder) {
                cite = await fileCitation(filesFolder, quote);
              } else {
                const { passages } = structured<{ passages: { passageId: string }[] }>(
                  await agent.callTool({ name: "search", arguments: { query } }),
                );
                const { citations } = structured<{ citations: { cite: string | null }[] }>(
                  await agent.callTool({
                    name: "cite",
                    arguments: {
                      citations: passages.map(({ passageId }) => ({ passageId, quote })),
                    },
                  }),
                );
                cite = citations.find((each) => each.cite !== null)?.cite ?? null;
              }
              results.push(
                cite
                  ? { n: s.n, verdict: "supported", cites: [cite] }
                  : { n: s.n, verdict: "not found", explanation: "Not in shared Documents." },
              );
            }
            reportedResults.push(
              structured(
                await agent.callTool({
                  name: "report_check",
                  arguments: { mindId, task: given.task, results },
                }),
              ),
            );
            return { kind: "finished", reply: "Checked." };
          } catch (err) {
            handlerError = err;
            throw err;
          }
        },
        [ALL_SHARED_ID],
        files,
      );

      try {
        const mind = await env.core.createMind({
          title: "Scoped Conversation Check Counts",
          folderId: env.desert.id,
          scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docB.id] },
        });

        const writeStart = await env.core.askInNote({
          mindId: mind.id,
          words: "Write both beacon claims into this Note with Citations.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(writeStart.kind).toBe("started");
        await env.waitForTurn(1);
        expect(handlerError).toBeNull();
        expect(env.turns[0]?.state, env.turns[0]?.problem ?? "").toBe("landed");

        const client = await connectToMind(env.core, mind.id);
        client.doc.transact(() => {
          decideProposals(client.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
        });
        await client.settled();

        const conversationId = writeStart.kind === "started" ? writeStart.conversationId : null;
        const checkStart = await env.core.askInNote({
          mindId: mind.id,
          words: "Check this Note.",
          pairingId: env.pairing.id,
          conversationId,
        });
        expect(checkStart.kind).toBe("started");
        await env.waitForTurn(2);
        expect(handlerError).toBeNull();
        expect(env.turns[1]?.state, env.turns[1]?.problem ?? "").toBe("landed");

        expect(reportedResults[0]).toMatchObject({
          counts: files
            ? { supported: 0, needLook: 0, notChecked: 0, canBeCited: 2, ownViews: 0 }
            : { supported: 2, needLook: 0, notChecked: 0, canBeCited: 0, ownViews: 0 },
          next: translate("en", "agents.check.counted"),
        });

        // Confirm the marks actually on the Note page equal the counts handed back to the AI.
        const snapshots = await env.core.readMindContents([mind.id]);
        const snap = snapshots[0];
        expect(snap).toBeDefined();
        const { health } = readNoteState({
          doc: client.doc,
          cellFigures: snap?.cellFigures ?? [],
          footing: snap?.footing ?? [],
          judged: snap?.judged ?? undefined,
          documents: await env.core.listDocuments(),
          keptCitationTexts: [],
          folderId: env.desert.id,
        });
        const rows = checkRows(health);
        const rowCount = (name: CheckRow) =>
          rows.find((each) => each.row === name)?.places.length ?? 0;
        expect(reportedResults[0]?.counts).toEqual({
          supported: rowCount("supported"),
          needLook: rowCount("look"),
          notChecked: rowCount("toCheck") + rowCount("cantCheck"),
          canBeCited: rowCount("notYetCited"),
          ownViews: rowCount("ownViews"),
        });
      } finally {
        await env.stop();
      }
    },
  );

  it("reports pairings whose consent was taken back in Privacy via getAgents().consentTakenBack", async () => {
    const env = await setupScopedCore(async () => ({ kind: "finished", reply: "ok" }));
    try {
      expect((await env.core.getAgents()).consentTakenBack ?? []).toEqual([]);
      await env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`);
      const after = await env.core.getAgents();
      expect(after.consentTakenBack).toContain(env.pairing.id);
    } finally {
      await env.stop();
    }
  });

  it.each([false, true])(
    "handles stored Tag scopes (one Tag only, Tag + Document, and deleted Tag) without naming Tags or widening search (conversation files %s)",
    async (files) => {
      const foundDocs: string[][] = [];
      const indexes: string[] = [];
      const env = await setupScopedCore(
        async (agent, request) => {
          if (files) {
            const folder = filesFolderOf(request);
            expect(folder).not.toBeNull();
            indexes.push(readFileSync(join(folder ?? "", "library", "INDEX.txt"), "utf8"));
          } else {
            const res = structured<{ passages: { documentId: string }[] }>(
              await agent.callTool({ name: "search", arguments: { query: "beacon" } }),
            );
            foundDocs.push([...new Set(res.passages.map((p) => p.documentId))]);
          }
          return { kind: "finished", reply: "ok" };
        },
        [ALL_SHARED_ID],
        files,
      );
      try {
        const [docD] = await addAndProcess(env.core, [
          await writeSourceFile(
            env.sources,
            "Harbor-D.md",
            "# Harbor D\n\nThe beacon log records spare buoys in the south shed.\n",
          ),
        ]);
        if (!docD) throw new Error("Harbor-D was not added.");
        await env.core.assignDocumentGroup(docD.id, env.harbor.id);

        const secretTag = seedTag(env.dataDir, { name: "SecretBravoTag" });
        const harborTag = seedTag(env.dataDir, { name: "HarborSignalTag" });
        const goneAt = "2026-10-06T09:05:00.000Z";
        const goneTag = seedTag(env.dataDir, { name: "GoneSignalTag", deletedAt: goneAt });
        seedDocumentTag(env.dataDir, env.docC.id, secretTag.id);
        seedDocumentTag(env.dataDir, env.docA.id, harborTag.id);
        seedDocumentTag(env.dataDir, env.docA.id, goneTag.id, { deletedAt: goneAt });
        // Restrict pairing to Harbor only: SecretBravoTag sits only on Desert's docC.
        await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });

        const outNote = await env.core.createMind({
          title: "Out-of-reach tag",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [secretTag.id], documentIds: [] },
        });
        const outStart = await env.core.askInNote({
          mindId: outNote.id,
          words: "What is in this scope?",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(outStart.kind).toBe("started");
        await env.waitForTurn(1);
        expect(env.run.prompts[0]).not.toContain("SecretBravoTag");
        if (files) {
          expect(indexes[0]).not.toContain("SecretBravoTag");
          expect(indexes[0]).not.toContain(env.docC.name);
        } else {
          expect(foundDocs[0]).toEqual([]);
        }

        // (a) One Tag only: never names the Tag, leaves out the Search scope line, and narrows search and library/ to the Tag's Documents only.
        const inNote = await env.core.createMind({
          title: "In-reach tag",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [harborTag.id], documentIds: [] },
        });
        const inStart = await env.core.askInNote({
          mindId: inNote.id,
          words: "Check the beacon.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(inStart.kind).toBe("started");
        await env.waitForTurn(2);
        expect(env.run.prompts[1]).not.toContain("HarborSignalTag");
        expect(env.run.prompts[1]).not.toContain("Tag “");
        expect(env.run.prompts[1]).not.toContain("This note's Search scope");
        if (files) {
          expect(indexes[1]).toContain("Scope: this note’s Search scope");
          expect(indexes[1]).not.toContain("HarborSignalTag");
          expect(indexes[1]).not.toContain("Tag “");
          expect(indexes[1]).toContain(env.docA.name);
          expect(indexes[1]).not.toContain(env.docB.name);
          expect(indexes[1]).not.toContain(docD.name);
        } else {
          expect(foundDocs[1]).toEqual([env.docA.id]);
        }

        // (b) A Tag and a Document: never treats the scope as Document-only, names no Tag, and covers both the Tag's Document and the scoped Document (not unscoped docD).
        const mixedNote = await env.core.createMind({
          title: "Tag and Document",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [harborTag.id], documentIds: [env.docB.id] },
        });
        const mixedStart = await env.core.askInNote({
          mindId: mixedNote.id,
          words: "Check the beacon across both.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(mixedStart.kind).toBe("started");
        await env.waitForTurn(3);
        expect(env.run.prompts[2]).not.toContain("HarborSignalTag");
        expect(env.run.prompts[2]).not.toContain("Tag “");
        expect(env.run.prompts[2]).toContain(
          `This note's Search scope includes: “${env.docB.name}”`,
        );
        expect(env.run.prompts[2]).toContain("plus other Documents in this note's scope");
        expect(env.run.prompts[2]).not.toContain("read them directly with read_passages");
        expect(env.run.prompts[2]).not.toContain("holds only those files");
        if (files) {
          expect(indexes[2]).toContain("Scope: this note’s Search scope");
          expect(indexes[2]).toContain(env.docA.name);
          expect(indexes[2]).toContain(env.docB.name);
          expect(indexes[2]).not.toContain(docD.name);
        } else {
          expect(new Set(foundDocs[2])).toEqual(new Set([env.docA.id, env.docB.id]));
        }

        // (c) A deleted Tag: returns nothing (never widens to Harbor's readable Documents) and lays out no Document files.
        const deletedNote = await env.core.createMind({
          title: "Deleted tag",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [goneTag.id], documentIds: [] },
        });
        const deletedStart = await env.core.askInNote({
          mindId: deletedNote.id,
          words: "Check the deleted tag beacon.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(deletedStart.kind).toBe("started");
        await env.waitForTurn(4);
        expect(env.run.prompts[3]).not.toContain("GoneSignalTag");
        expect(env.run.prompts[3]).not.toContain("This note's Search scope");
        if (files) {
          expect(indexes[3]).toContain("Scope: this note’s Search scope");
          expect(indexes[3]).not.toContain(env.docA.name);
          expect(indexes[3]).not.toContain(env.docB.name);
          expect(indexes[3]).not.toContain(docD.name);
        } else {
          expect(foundDocs[3]).toEqual([]);
        }
      } finally {
        await env.stop();
      }
    },
  );

  it.each([false, true])(
    "intersects the search default with the pairing's reach and omits out-of-reach items from the request (M3c, M2d) (conversation files %s)",
    async (files) => {
      const foundDocs: string[][] = [];
      const indexes: string[] = [];
      const env = await setupScopedCore(
        async (agent, request) => {
          if (files) {
            const folder = filesFolderOf(request);
            expect(folder).not.toBeNull();
            indexes.push(readFileSync(join(folder ?? "", "library", "INDEX.txt"), "utf8"));
          } else {
            const res = structured<{ passages: { documentId: string }[] }>(
              await agent.callTool({ name: "search", arguments: { query: "beacon" } }),
            );
            foundDocs.push([...new Set(res.passages.map((p) => p.documentId))]);
          }
          return { kind: "finished", reply: "done" };
        },
        [ALL_SHARED_ID],
        files,
      );
      try {
        await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });

        // Scope is Desert (outside reach): default search returns nothing from Desert, prompt omits Desert.
        const desertScoped = await env.core.createMind({
          title: "Out-of-reach scope note",
          folderId: env.harbor.id,
          scope: { folderIds: [env.desert.id], tagIds: [], documentIds: [env.docC.id] },
        });
        const start1 = await env.core.askInNote({
          mindId: desertScoped.id,
          words: "Search for beacons.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(start1.kind).toBe("started");
        await env.waitForTurn(1);
        if (files) {
          expect(indexes[0]).not.toContain("Desert");
          expect(indexes[0]).not.toContain(env.docC.name);
        } else {
          expect(foundDocs[0]).toEqual([]);
        }
        expect(env.run.prompts[0]).not.toContain("Desert");
        expect(env.run.prompts[0]).not.toContain(env.docC.name);

        // Mixed scope (Harbor + Desert, docA + docC): prompt names only Harbor and docA.
        const mixedScoped = await env.core.createMind({
          title: "Mixed scope note",
          folderId: env.harbor.id,
          scope: {
            folderIds: [env.harbor.id, env.desert.id],
            tagIds: [],
            documentIds: [env.docA.id, env.docC.id],
          },
        });
        const start2 = await env.core.askInNote({
          mindId: mixedScoped.id,
          words: "Search mixed scope.",
          pairingId: env.pairing.id,
          conversationId: null,
        });
        expect(start2.kind).toBe("started");
        await env.waitForTurn(2);
        if (files) {
          expect(indexes[1]).toContain(env.docA.name);
          expect(indexes[1]).not.toContain("Desert");
          expect(indexes[1]).not.toContain(env.docC.name);
        } else {
          expect(foundDocs[1]?.every((id) => id !== env.docC.id)).toBe(true);
        }
        expect(env.run.prompts[1]).toContain("Folder “Harbor”");
        expect(env.run.prompts[1]).toContain(env.docA.name);
        expect(env.run.prompts[1]).not.toContain("Desert");
        expect(env.run.prompts[1]).not.toContain(env.docC.name);
      } finally {
        await env.stop();
      }
    },
  );

  it("reports scopeOutside on askInNote for wholly outside, partly outside, walled-with-All, and omits it when inside", async () => {
    const env = await setupScopedCore(async () => ({ kind: "finished", reply: "ok" }));
    try {
      const [docD] = await addAndProcess(env.core, [
        await writeSourceFile(
          env.sources,
          "Desert-D.md",
          "# Desert D\n\nSecond desert outpost log.\n",
        ),
      ]);
      if (!docD) throw new Error("Seeded Desert-D missing.");
      await env.core.moveToFolder({
        documentIds: [docD.id],
        mindIds: [],
        folderId: env.desert.id,
      });

      const walledFolder = await env.core.createLibraryGroup({
        name: "WalledVault",
        description: "Private vault.",
        keepInside: true,
      });

      // With AI given ALL: walled Folder scope reports walled: true, inside Folder reports undefined.
      const walledNote = await env.core.createMind({
        title: "Walled scope note",
        folderId: env.harbor.id,
        scope: { folderIds: [walledFolder.id], tagIds: [], documentIds: [] },
      });
      const walledStart = await env.core.askInNote({
        mindId: walledNote.id,
        words: "Ask about vault.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(walledStart.kind).toBe("started");
      if (walledStart.kind === "started") {
        expect(walledStart.scopeOutside).toEqual({ target: "folder", walled: true });
      }
      await env.waitForTurn(1);

      // Restrict AI to Harbor only.
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });

      // 1. Wholly outside (Folder Desert).
      const whollyOutside = await env.core.createMind({
        title: "Wholly outside",
        folderId: env.harbor.id,
        scope: { folderIds: [env.desert.id], tagIds: [], documentIds: [] },
      });
      const s1 = await env.core.askInNote({
        mindId: whollyOutside.id,
        words: "Ask wholly outside.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(s1.kind).toBe("started");
      if (s1.kind === "started") expect(s1.scopeOutside).toEqual({ target: "folder" });
      await env.waitForTurn(2);

      // 2. Partly outside (1 Doc inside + 1 Doc outside -> target: "document").
      const partlyOne = await env.core.createMind({
        title: "Partly outside one",
        folderId: env.harbor.id,
        scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docC.id] },
      });
      const s2 = await env.core.askInNote({
        mindId: partlyOne.id,
        words: "Ask partly outside one.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(s2.kind).toBe("started");
      if (s2.kind === "started") expect(s2.scopeOutside).toEqual({ target: "document" });
      await env.waitForTurn(3);

      // 3. Partly outside (1 Doc inside + 2 Docs outside -> target: "documents").
      const partlyMany = await env.core.createMind({
        title: "Partly outside many",
        folderId: env.harbor.id,
        scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docC.id, docD.id] },
      });
      const s3 = await env.core.askInNote({
        mindId: partlyMany.id,
        words: "Ask partly outside many.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(s3.kind).toBe("started");
      if (s3.kind === "started") expect(s3.scopeOutside).toEqual({ target: "documents" });
      await env.waitForTurn(4);

      // 4. Inside (Folder Harbor and docA).
      const inside = await env.core.createMind({
        title: "Inside scope",
        folderId: env.harbor.id,
        scope: { folderIds: [env.harbor.id], tagIds: [], documentIds: [env.docA.id] },
      });
      const s4 = await env.core.askInNote({
        mindId: inside.id,
        words: "Ask inside.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(s4.kind).toBe("started");
      if (s4.kind === "started") expect(s4.scopeOutside).toBeUndefined();
      await env.waitForTurn(5);

      // 5. Tag scope whose tagged Document is outside reach (pins resolveNoteScopeOutside tagDocs, N12).
      const outTag = seedTag(env.dataDir, { name: "DesertOnlyTag" });
      seedDocumentTag(env.dataDir, env.docC.id, outTag.id);
      const taggedOutside = await env.core.createMind({
        title: "Tagged outside scope",
        folderId: env.harbor.id,
        scope: { folderIds: [], tagIds: [outTag.id], documentIds: [] },
      });
      const s5 = await env.core.askInNote({
        mindId: taggedOutside.id,
        words: "Ask tagged outside.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(s5.kind).toBe("started");
      if (s5.kind === "started") expect(s5.scopeOutside).toEqual({ target: "document" });
      await env.waitForTurn(6);
    } finally {
      await env.stop();
    }
  });

  it("reports scopeOutside on a queued turn sent while a run is still in progress (N14)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const env = await setupScopedCore(async () => {
      await gate;
      return { kind: "finished", reply: "ok" };
    });
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const outNote = await env.core.createMind({
        title: "Queued outside scope",
        folderId: env.harbor.id,
        scope: { folderIds: [env.desert.id], tagIds: [], documentIds: [] },
      });
      const first = await env.core.askInNote({
        mindId: outNote.id,
        words: "First turn while running.",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") return;
      const queued = await env.core.askInNote({
        mindId: outNote.id,
        words: "Second turn queued behind first.",
        pairingId: env.pairing.id,
        conversationId: first.conversationId,
      });
      expect(queued.kind).toBe("sent");
      if (queued.kind === "sent") expect(queued.scopeOutside).toEqual({ target: "folder" });
      release();
      await env.waitForTurn(2);
    } finally {
      release();
      await env.stop();
    }
  });

  it.each([false, true])(
    "keeps a meeting Note's own Transcript findable when the Note's Search scope is narrowed elsewhere (conversation files %s)",
    async (files) => {
      const searchHits: { transcript: string[]; harbor: string[] } = {
        transcript: [],
        harbor: [],
      };
      let transcriptInFiles = false;
      let harborInFiles = false;
      const run = scriptedRunner(async (agent, request) => {
        if (files) {
          const folder = filesFolderOf(request);
          if (!folder) throw new Error("Conversation files were not laid out.");
          transcriptInFiles =
            (await fileCitation(
              folder,
              "The quartzite dredging schedule begins on Tuesday morning.",
            )) !== null;
          harborInFiles =
            (await fileCitation(folder, "The north pier beacon flashes every six seconds.")) !==
            null;
          return { kind: "finished", reply: "Found transcript." };
        }
        const tRes = structured<{ passages: { documentId: string }[] }>(
          await agent.callTool({
            name: "search",
            arguments: { query: "quartzite dredging schedule" },
          }),
        );
        searchHits.transcript = [...new Set(tRes.passages.map((p) => p.documentId))];
        const hRes = structured<{ passages: { documentId: string }[] }>(
          await agent.callTool({ name: "search", arguments: { query: "north pier beacon" } }),
        );
        searchHits.harbor = [...new Set(hRes.passages.map((p) => p.documentId))];
        return { kind: "finished", reply: "Found transcript." };
      });
      const { core, recordMeeting } = await startMeetingAgentsCore(
        {
          mine: ["The quartzite dredging schedule begins on Tuesday morning."],
          theirs: ["Confirmed for berth three."],
        },
        { ...(await ownAiWithFiles(run.adapter, files)), conversationFiles: files },
      );
      const sources = await createSourceFolder();
      try {
        const harbor = await core.createLibraryGroup({ name: "Harbor", description: "Harbor." });
        const desert = await core.createLibraryGroup({ name: "Desert", description: "Desert." });
        const [harborDoc, desertDoc] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Harbor-log.md",
            "# Harbor\n\nThe north pier beacon flashes every six seconds.\n",
          ),
          await writeSourceFile(
            sources,
            "Desert-log.md",
            "# Desert\n\nSolar panels power the desert relay station.\n",
          ),
        ]);
        if (!harborDoc || !desertDoc) throw new Error("Seeded meeting test docs missing.");
        await core.moveToFolder({ documentIds: [harborDoc.id], mindIds: [], folderId: harbor.id });
        await core.moveToFolder({ documentIds: [desertDoc.id], mindIds: [], folderId: desert.id });

        const recorded = await recordMeeting(harbor.id, "Dredging sync");
        await core.setOwnAiProgram("claude-code", true);
        const pairing = (await core.getAgents()).pairings.find(
          (each) => each.client === "claude-code",
        );
        if (!pairing) throw new Error("Claude Code pairing missing.");

        // Narrow the meeting Note's Search scope to Folder Desert (elsewhere).
        const client = await connectToMind(core, recorded.mindId);
        setMindScope(client.doc, { folderIds: [desert.id], tagIds: [], documentIds: [] });
        await client.settled();

        const turns: NoteTurnEvent[] = [];
        core.on("agents.noteTurn", (event) => {
          if (event.state !== "working") turns.push(event);
        });
        const start = await core.askInNote({
          mindId: recorded.mindId,
          words: "What did we agree about the dredging schedule?",
          pairingId: pairing.id,
          conversationId: null,
        });
        expect(start.kind).toBe("started");
        const deadline = Date.now() + 15_000;
        while (turns.length < 1 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(turns[0]?.state).toBe("landed");
        if (files) {
          expect(transcriptInFiles).toBe(true);
          expect(harborInFiles).toBe(false);
        } else {
          expect(searchHits.transcript).toContain(recorded.transcriptId);
          expect(searchHits.harbor).not.toContain(harborDoc.id);
        }
      } finally {
        await core.close();
      }
    },
  );

  it.each([false, true])(
    "checks an unfiled Note with cleared scope against everything the AI was given (#4292 item 4) (conversation files %s)",
    async (files) => {
      const CLAIM = "The beacon flashes every six seconds at the north pier.";
      let reported: { counts?: { supported: number; notChecked: number } } | null = null;
      const env = await setupScopedCore(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          );
          const filesFolder = filesFolderOf(request);
          let cite: string | { file: string; quote: string } | null = null;
          if (filesFolder) {
            cite = await fileCitation(filesFolder, CLAIM);
          } else {
            const { passages } = structured<{ passages: { passageId: string }[] }>(
              await agent.callTool({
                name: "search",
                arguments: { query: "beacon flashes six seconds" },
              }),
            );
            const { citations } = structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: {
                  citations: passages.map(({ passageId }) => ({ passageId, quote: CLAIM })),
                },
              }),
            );
            cite = citations.find((each) => each.cite !== null)?.cite ?? null;
          }
          expect(cite).not.toBeNull();
          reported = structured<{ counts?: { supported: number; notChecked: number } }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: given.task,
                results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
              },
            }),
          );
          return { kind: "finished", reply: "Checked." };
        },
        [ALL_SHARED_ID],
        files,
      );
      try {
        // Give the AI only Harbor (Desert stays unshared in the Library).
        await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
        // Create an unfiled Note (no Folder) with a scope, then clear its scope.
        const mind = await env.core.createMind({
          title: "Unfiled cleared scope",
          scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id] },
        });
        const client = await connectToMind(env.core, mind.id);
        writeMind(client, [note(CLAIM)]);
        setMindScope(client.doc, null);
        await client.settled();

        // check_mind_yourself on an unfiled Note with no scope when Desert is unshared checks
        // against Harbor (everything the AI was given) instead of refusing.
        await env.core.setAgentsEnabled(true);
        const standalone = await env.core.connectAgent({
          name: "Harbor AI",
          folderIds: [env.harbor.id, NOT_IN_A_FOLDER_ID],
          propose: true,
        });
        const agent = await connectLegacyAgent(standalone.launch);
        try {
          const created = structured<{ mindId: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: { title: "Unfiled own note", markdown: CLAIM },
            }),
          );
          // Move the Note out of Harbor into no Folder (folderId: null) with no chosen scope.
          await env.core.moveToFolder({
            documentIds: [],
            mindIds: [created.mindId],
            folderId: null,
          });
          const given = structured<{ task: string; sentences: { n: number }[] }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: created.mindId },
            }),
          );
          expect(given.sentences).toHaveLength(1);
          const { passages } = structured<{ passages: { passageId: string }[] }>(
            await agent.callTool({
              name: "search",
              arguments: { query: "beacon flashes six seconds" },
            }),
          );
          const { citations } = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: passages.map(({ passageId }) => ({
                  passageId,
                  quote: "The beacon flashes every six seconds at the north pier.",
                })),
              },
            }),
          );
          const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
          const rep = structured<{
            counts?: { supported: number; canBeCited: number; notChecked: number };
          }>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: created.mindId,
                task: given.task,
                results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
              },
            }),
          );
          expect(rep.counts).toMatchObject({ canBeCited: 1, notChecked: 0 });
          // Check record reports the actual narrowed subset (Harbor-A / Harbor-B), never "All Documents".
          const outDir = await createTempDataFolder();
          await env.core.setOutputLocation(outDir);
          const saved = await env.core.saveCheckRecord(created.mindId);
          if (saved.status !== "saved")
            throw new Error(`Expected saved check record, got ${saved.status}`);
          const csv = readFileSync(
            join(outDir, saved.file.name.replace(/\.(pdf|csv)$/, ".csv")),
            "utf8",
          );
          expect(csv).toContain("Harbor-A");
          expect(csv).toContain("Harbor-B");
          expect(csv).not.toContain("All Documents");
        } finally {
          await agent.close();
        }
        // Also verify an unfiled Note checked by a ticked AI with ALL_SHARED_ID works after clearing scope.
        await env.core.updateAgent(env.pairing.id, { folderIds: [ALL_SHARED_ID] });
        const started = await env.core.askInNote({ mindId: mind.id, words: "Check this note." });
        expect(started.kind).toBe("started");
        await env.waitForTurn(1);
        expect(reported).toMatchObject({ counts: { canBeCited: 1, notChecked: 0 } });
      } finally {
        await env.stop();
      }
    },
  );

  it.each([false, true])(
    "reports real verdicts and explains omitted Documents when a chosen Document was deleted or walled (#4292 item 5) (conversation files %s)",
    async (files) => {
      const CLAIM = "The beacon flashes every six seconds at the north pier.";
      const seen: {
        reports: {
          next?: string | null;
          counts?: { supported: number; canBeCited: number; notChecked: number };
        }[];
        nothingLeftHow: string;
        error: string;
      } = { reports: [], nothingLeftHow: "", error: "" };
      const env = await setupScopedCore(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          seen.error = "";
          const raw = (await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId },
          })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
          if (raw.isError) {
            seen.error = raw.content?.[0]?.text ?? "";
            return { kind: "finished", reply: seen.error };
          }
          const given = raw.structuredContent as {
            task: string;
            how: string;
            sentences: { n: number }[];
          };
          if (given.sentences.length === 0) {
            seen.nothingLeftHow = given.how;
            return { kind: "finished", reply: "Already checked." };
          }
          const filesFolder = filesFolderOf(request);
          let cite: string | { file: string; quote: string } | null = null;
          if (filesFolder) {
            cite = await fileCitation(filesFolder, CLAIM);
          } else {
            const { passages } = structured<{ passages: { passageId: string }[] }>(
              await agent.callTool({
                name: "search",
                arguments: { query: "beacon flashes six seconds" },
              }),
            );
            const { citations } = structured<{ citations: { cite: string | null }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: {
                  citations: passages.map(({ passageId }) => ({ passageId, quote: CLAIM })),
                },
              }),
            );
            cite = citations.find((each) => each.cite !== null)?.cite ?? null;
          }
          expect(cite).not.toBeNull();
          seen.reports.push(
            structured<{
              next?: string | null;
              counts?: { supported: number; canBeCited: number; notChecked: number };
            }>(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task: given.task,
                  results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
                },
              }),
            ),
          );
          return { kind: "finished", reply: "Checked." };
        },
        [ALL_SHARED_ID],
        files,
      );
      try {
        const writeClaim = async (mindId: string) => {
          const client = await connectToMind(env.core, mindId);
          writeMind(client, [note(CLAIM)]);
          await client.settled();
        };
        // Sub-case A: 2 chosen Documents [docA, docB], then docB is deleted -> check runs on docA,
        // counts show canBeCited: 1 (not notChecked), and note says 1 Document was deleted.
        const deletedNote = await env.core.createMind({
          title: "Partial deleted scope",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docB.id] },
        });
        await writeClaim(deletedNote.id);
        await env.core.deleteDocument(env.docB.id);

        await env.core.askInNote({ mindId: deletedNote.id, words: "Check partial deleted." });
        await env.waitForTurn(1);
        expect(seen.reports[0]?.counts).toMatchObject({ canBeCited: 1, notChecked: 0 });
        expect(seen.reports[0]?.next).toContain(
          "Some Documents in this note’s Search scope weren’t searched.",
        );
        expect(seen.reports[0]?.next).not.toContain("Documents you can’t read");
        expect(seen.reports[0]?.next).not.toContain("deleted");

        // Nothing-left check_mind_yourself also carries the unified omitted-chosen notice in `how`.
        await env.core.askInNote({ mindId: deletedNote.id, words: "Check again." });
        await env.waitForTurn(2);
        expect(seen.nothingLeftHow).toContain(
          "Some Documents in this note’s Search scope weren’t searched.",
        );

        // Sub-case B: only chosen Document [docB] was deleted -> refusal uses the reason-free sentence.
        const allDeletedNote = await env.core.createMind({
          title: "All deleted scope",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [], documentIds: [env.docB.id] },
        });
        await writeClaim(allDeletedNote.id);
        await env.core.askInNote({ mindId: allDeletedNote.id, words: "Check all deleted." });
        await env.waitForTurn(3);
        expect(seen.error).toBe(
          "None of the Documents in this note’s Search scope could be searched here.",
        );

        // Sub-case C: 2 chosen Documents [docA, docC], then docC is moved behind a wall ->
        // counts show canBeCited: 1 (not notChecked), and the omission sentence is byte-equal
        // to deleted with no count, no reason, and no wall/Document name.
        const vault = await env.core.createLibraryGroup({
          name: "Secret Vault",
          description: "",
          keepInside: true,
        });
        await env.core.moveToFolder({
          documentIds: [env.docC.id],
          mindIds: [],
          folderId: vault.id,
        });
        const walledNote = await env.core.createMind({
          title: "Partial walled scope",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docC.id] },
        });
        await writeClaim(walledNote.id);
        await env.core.askInNote({ mindId: walledNote.id, words: "Check partial walled." });
        await env.waitForTurn(4);
        expect(seen.reports[1]?.counts).toMatchObject({ canBeCited: 1, notChecked: 0 });
        expect(seen.reports[1]?.next).toContain(
          "Some Documents in this note’s Search scope weren’t searched.",
        );
        expect(seen.reports[1]?.next).not.toContain("Secret Vault");
        expect(seen.reports[1]?.next).not.toContain("Desert-C");
        expect(seen.reports[1]?.next).not.toContain("another Folder");

        // Sub-case D: only chosen Document [docC] is walled -> refusal uses the exact same
        // reason-free, count-free sentence as all-deleted, in Simplified Chinese too.
        await env.core.updateSettings({ user: { language: "zh-CN" } });
        const allWalledNote = await env.core.createMind({
          title: "All walled scope",
          folderId: env.harbor.id,
          scope: { folderIds: [], tagIds: [], documentIds: [env.docC.id] },
        });
        await writeClaim(allWalledNote.id);
        await env.core.askInNote({ mindId: allWalledNote.id, words: "Check all walled." });
        await env.waitForTurn(5);
        expect(seen.error).toBe("这篇笔记搜索范围中的文档无法在这里搜索。");
      } finally {
        await env.stop();
      }
    },
  );

  it("renders one byte-equal, reason-free, count-free omission sentence across deleted and walled cases (#4292 B1)", () => {
    const cases = [
      { deleted: 1, walled: 0 },
      { deleted: 3, walled: 0 },
      { deleted: 0, walled: 1 },
      { deleted: 0, walled: 4 },
      { deleted: 2, walled: 2 },
    ];
    for (const lang of ["en", "zh-CN"] as const) {
      const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate(lang, key, params);
      const partialLines = cases.map((omitted) => omittedChosenNotices(omitted, t, false));
      const allGoneLines = cases.map((omitted) => omittedChosenNotices(omitted, t, true));
      const expectedPartial =
        lang === "en"
          ? ["Some Documents in this note’s Search scope weren’t searched."]
          : ["这篇笔记搜索范围中的部分文档未参与搜索。"];
      const expectedAllGone =
        lang === "en"
          ? ["None of the Documents in this note’s Search scope could be searched here."]
          : ["这篇笔记搜索范围中的文档无法在这里搜索。"];
      for (const line of partialLines) expect(line).toEqual(expectedPartial);
      for (const line of allGoneLines) expect(line).toEqual(expectedAllGone);
      expect(omittedChosenNotices({ deleted: 0, walled: 0 }, t, false)).toEqual([]);
      expect(omittedChosenNotices(undefined, t, true)).toEqual([]);
    }
  });

  it("returns the same omission notice from check_mind for deleted and walled chosen Documents (#4292)", async () => {
    const sources = await createSourceFolder();
    const { core } = await startAgentsCore(checkingModel({}));
    try {
      const [openA, openB, walledC] = await addAndProcess(core, [
        await writeSourceFile(
          sources,
          "Open-A.md",
          "# Open A\n\nThe north pier beacon flashes every six seconds.\n",
        ),
        await writeSourceFile(
          sources,
          "Open-B.md",
          "# Open B\n\nThe south buoy rings every twelve seconds.\n",
        ),
        await writeSourceFile(
          sources,
          "Walled-C.md",
          "# Walled C\n\nVault records show nine deliveries.\n",
        ),
      ]);
      if (!openA || !openB || !walledC) throw new Error("Expected check_mind test docs.");
      const openFolder = await core.createLibraryGroup({ name: "Open", description: "" });
      const vault = await core.createLibraryGroup({
        name: "Vault",
        description: "",
        keepInside: true,
      });
      await core.assignDocumentGroup(openA.id, openFolder.id);
      await core.assignDocumentGroup(openB.id, openFolder.id);
      await core.assignDocumentGroup(walledC.id, vault.id);
      await core.setAgentsEnabled(true);
      const { launch } = await core.connectAgent({
        name: "Claude Code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(launch);
      try {
        const makeNote = async (title: string, scope: SearchScope) => {
          const created = structured<{ mindId: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title,
                folderId: openFolder.id,
                markdown: "The north pier beacon flashes every six seconds.",
              },
            }),
          );
          const client = await connectToMind(core, created.mindId);
          setMindScope(client.doc, scope);
          await client.settled();
          return created.mindId;
        };

        // 1. Clean scope -> check_mind has no omission message.
        const cleanId = await makeNote("Clean scope", {
          folderIds: [],
          tagIds: [],
          documentIds: [openA.id],
        });
        const cleanRes = structured<{ status: string; message?: string }>(
          await agent.callTool({ name: "check_mind", arguments: { mindId: cleanId } }),
        );
        expect(cleanRes.status).toBe("checked");
        expect(cleanRes.message).toBeUndefined();

        // 2. Partial deleted chosen Document -> check_mind carries the unified omission sentence.
        const partialDeletedId = await makeNote("Partial deleted check_mind", {
          folderIds: [],
          tagIds: [],
          documentIds: [openA.id, openB.id],
        });
        await core.deleteDocument(openB.id);
        const partialDeletedRes = structured<{ status: string; message?: string }>(
          await agent.callTool({ name: "check_mind", arguments: { mindId: partialDeletedId } }),
        );
        expect(partialDeletedRes.status).toBe("checked");
        expect(partialDeletedRes.message).toBe(
          "Some Documents in this note’s Search scope weren’t searched.",
        );

        // 3. Partial walled chosen Document -> byte-equal omission sentence, no wall or doc leak.
        const partialWalledId = await makeNote("Partial walled check_mind", {
          folderIds: [],
          tagIds: [],
          documentIds: [openA.id, walledC.id],
        });
        const partialWalledRes = structured<{ status: string; message?: string }>(
          await agent.callTool({ name: "check_mind", arguments: { mindId: partialWalledId } }),
        );
        expect(partialWalledRes.status).toBe("checked");
        expect(partialWalledRes.message).toBe(partialDeletedRes.message);

        // 4. All deleted and all walled -> byte-equal refusal from check_mind.
        const allDeletedId = await makeNote("All deleted check_mind", {
          folderIds: [],
          tagIds: [],
          documentIds: [openB.id],
        });
        const allWalledId = await makeNote("All walled check_mind", {
          folderIds: [],
          tagIds: [],
          documentIds: [walledC.id],
        });
        const allDeletedRaw = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId: allDeletedId },
        })) as { isError?: boolean; content?: { text?: string }[] };
        const allWalledRaw = (await agent.callTool({
          name: "check_mind",
          arguments: { mindId: allWalledId },
        })) as { isError?: boolean; content?: { text?: string }[] };
        expect(allDeletedRaw.isError).toBe(true);
        expect(allWalledRaw.isError).toBe(true);
        expect(allDeletedRaw.content?.[0]?.text).toBe(
          "None of the Documents in this note’s Search scope could be searched here.",
        );
        expect(allWalledRaw.content?.[0]?.text).toBe(allDeletedRaw.content?.[0]?.text);
      } finally {
        await agent.close();
      }
    } finally {
      await core.close();
    }
  });

  it.each([false, true])(
    "tells the AI with one reason-free sentence when a meeting Note's chosen scope has nothing searched, byte-equal across all six reaches (#4292 item 8) (conversation files %s)",
    async (files) => {
      const NARROWED_LINE = files
        ? "Part of this note's Search scope isn't available here; tell the User."
        : "Part of this note's Search scope wasn't searched here; tell the User.";
      const run = scriptedRunner(async () => ({ kind: "finished", reply: "Noted." }));
      const filesAdapters = files
        ? await ownAiWithFiles(run.adapter, true)
        : { ...(await ownAiWithFiles(run.adapter, false)), conversationFiles: false as const };
      const { core, dataDir, recordMeeting } = await startMeetingAgentsCore(
        {
          mine: ["The quartzite dredging schedule begins on Tuesday morning."],
          theirs: ["Confirmed for berth three."],
        },
        filesAdapters,
      );
      const sources = await createSourceFolder();
      try {
        const harbor = await core.createLibraryGroup({ name: "Harbor", description: "Harbor." });
        const desert = await core.createLibraryGroup({ name: "Desert", description: "Desert." });
        const emptyUnshared = await core.createLibraryGroup({
          name: "Empty Unshared",
          description: "Empty.",
        });
        const deletedFolder = await core.createLibraryGroup({
          name: "Gone Folder",
          description: "Will be deleted.",
        });
        const vault = await core.createLibraryGroup({
          name: "Vault",
          description: "Walled.",
          keepInside: true,
        });
        const emptyVault = await core.createLibraryGroup({
          name: "Empty Vault",
          description: "Empty walled.",
          keepInside: true,
        });
        const [harborDoc, desertDoc, vaultDoc, deletedDoc] = await addAndProcess(core, [
          await writeSourceFile(
            sources,
            "Harbor-log.md",
            "# Harbor\n\nThe north pier beacon flashes every six seconds.\n",
          ),
          await writeSourceFile(
            sources,
            "Desert-log.md",
            "# Desert\n\nSolar panels power the desert relay station.\n",
          ),
          await writeSourceFile(
            sources,
            "Vault-log.md",
            "# Vault\n\nVault inspection cleared berth five.\n",
          ),
          await writeSourceFile(
            sources,
            "Gone-log.md",
            "# Gone\n\nTemporary note to be deleted.\n",
          ),
        ]);
        if (!harborDoc || !desertDoc || !vaultDoc || !deletedDoc) {
          throw new Error("Seeded meeting test docs missing.");
        }
        await core.moveToFolder({ documentIds: [harborDoc.id], mindIds: [], folderId: harbor.id });
        await core.moveToFolder({ documentIds: [desertDoc.id], mindIds: [], folderId: desert.id });
        await core.moveToFolder({ documentIds: [vaultDoc.id], mindIds: [], folderId: vault.id });
        await core.moveToFolder({ documentIds: [deletedDoc.id], mindIds: [], folderId: harbor.id });

        const recorded = await recordMeeting(harbor.id, "Dredging sync");
        const walledMeeting = await recordMeeting(vault.id, "Vault sync");
        await core.setOwnAiProgram("claude-code", true);
        const tickedPairing = (await core.getAgents()).pairings.find(
          (each) => each.client === "claude-code",
        );
        if (!tickedPairing) throw new Error("Claude Code pairing missing.");
        await core.updateAgent(tickedPairing.id, { folderIds: [harbor.id] });
        const outside = await core.connectAgent({
          name: "Outside Claude",
          client: "claude-code",
          folderIds: [harbor.id],
        });
        await core.updateAgent(outside.pairing.id, { propose: true });

        const turns: NoteTurnEvent[] = [];
        core.on("agents.noteTurn", (event) => {
          if (event.state !== "working") turns.push(event);
        });
        const askAndGetPrompt = async (
          mindId: string,
          words: string,
          pairingId = tickedPairing.id,
        ) => {
          const before = turns.length;
          const start = await core.askInNote({
            mindId,
            words,
            pairingId,
            conversationId: null,
          });
          expect(start.kind).toBe("started");
          const deadline = Date.now() + 15_000;
          while (turns.length <= before && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          expect(turns[before]?.state).toBe("landed");
          return run.prompts[before] ?? "";
        };

        const client = await connectToMind(core, recorded.mindId);

        // 1. Non-empty unshared Folder on a meeting Note -> reason-free narrowed sentence, no Folder leak.
        setMindScope(client.doc, { folderIds: [desert.id], tagIds: [], documentIds: [] });
        await client.settled();
        const p1 = await askAndGetPrompt(recorded.mindId, "What did we agree?");
        expect(p1).toContain(NARROWED_LINE);
        expect(p1).not.toContain("Desert");
        expect(p1).not.toContain("aren't shared with you");
        expect(p1).not.toContain("only its Transcript is searched here");

        // 2. Stored Tag scope with readable Document -> search covers it, no Tag name and no narrowed sentence.
        const harborTag = seedTag(dataDir, { name: "Harbor Tag" });
        seedDocumentTag(dataDir, harborDoc.id, harborTag.id);
        const mixedTag = seedTag(dataDir, { name: "Mixed Tag" });
        seedDocumentTag(dataDir, harborDoc.id, mixedTag.id);
        seedDocumentTag(dataDir, desertDoc.id, mixedTag.id);
        setMindScope(client.doc, { folderIds: [], tagIds: [harborTag.id], documentIds: [] });
        await client.settled();
        const pTagReadable = await askAndGetPrompt(recorded.mindId, "Check the harbor tag.");
        expect(pTagReadable).not.toContain("Harbor Tag");
        expect(pTagReadable).not.toContain(NARROWED_LINE);

        // Partly-searched Tag (1 readable + 1 unshared) -> carries no Tag name and no narrowed sentence.
        setMindScope(client.doc, { folderIds: [], tagIds: [mixedTag.id], documentIds: [] });
        await client.settled();
        const pTagPartly = await askAndGetPrompt(recorded.mindId, "Check the mixed tag.");
        expect(pTagPartly).not.toContain("Mixed Tag");
        expect(pTagPartly).not.toContain(NARROWED_LINE);

        // 3. Partly-searched Document scope ([harborDoc, deletedDoc] / [harborDoc, vaultDoc]) -> no line.
        const emptyTag = seedTag(dataDir, { name: "Empty Tag" });
        await core.deleteDocument(deletedDoc.id);
        await core.deleteLibraryGroup(deletedFolder.id);

        for (const partial of [
          { folderIds: [], tagIds: [], documentIds: [harborDoc.id, deletedDoc.id] },
          { folderIds: [], tagIds: [], documentIds: [harborDoc.id, vaultDoc.id] },
        ]) {
          setMindScope(client.doc, partial);
          await client.settled();
          const prompt = await askAndGetPrompt(recorded.mindId, "Check partial scope.");
          expect(prompt).not.toContain(NARROWED_LINE);
        }

        // 4. Plain Note never carries the line for any of the six unsearched scopes.
        const plain = await core.createMind({
          title: "Plain harbor note",
          folderId: harbor.id,
        });
        const plainClient = await connectToMind(core, plain.id);
        const sixUnsearched = (allReach: boolean) => [
          { folderIds: [], tagIds: [], documentIds: [deletedDoc.id] },
          { folderIds: [], tagIds: [], documentIds: [vaultDoc.id] },
          { folderIds: [vault.id], tagIds: [], documentIds: [] },
          { folderIds: [deletedFolder.id], tagIds: [], documentIds: [] },
          { folderIds: [allReach ? emptyVault.id : emptyUnshared.id], tagIds: [], documentIds: [] },
          { folderIds: [], tagIds: [emptyTag.id], documentIds: [] },
        ];
        for (const scope of sixUnsearched(false)) {
          setMindScope(plainClient.doc, scope);
          await plainClient.settled();
          const prompt = await askAndGetPrompt(plain.id, "Check plain note.");
          expect(prompt).not.toContain(NARROWED_LINE);
        }

        // 5. Across all six reaches (ticked and outside × Harbor, Harbor+Unfiled, All), all six
        // unsearched scopes ([deleted], [walled], walled Folder, deleted Folder, empty Folder,
        // empty Tag) produce byte-equal request text on the meeting Note, all carrying NARROWED_LINE.
        const reaches: readonly {
          pairingId: string;
          folderIds: string[];
          allReach: boolean;
        }[] = [
          { pairingId: tickedPairing.id, folderIds: [harbor.id], allReach: false },
          {
            pairingId: tickedPairing.id,
            folderIds: [harbor.id, NOT_IN_A_FOLDER_ID],
            allReach: false,
          },
          { pairingId: tickedPairing.id, folderIds: [ALL_SHARED_ID], allReach: true },
          { pairingId: outside.pairing.id, folderIds: [harbor.id], allReach: false },
          {
            pairingId: outside.pairing.id,
            folderIds: [harbor.id, NOT_IN_A_FOLDER_ID],
            allReach: false,
          },
          { pairingId: outside.pairing.id, folderIds: [ALL_SHARED_ID], allReach: true },
        ];
        for (const reach of reaches) {
          await core.updateAgent(reach.pairingId, { folderIds: reach.folderIds });
          const prompts: string[] = [];
          for (const scope of sixUnsearched(reach.allReach)) {
            setMindScope(client.doc, scope);
            await client.settled();
            const prompt = await askAndGetPrompt(
              recorded.mindId,
              "Same question.",
              reach.pairingId,
            );
            expect(prompt).toContain(NARROWED_LINE);
            expect(prompt).not.toContain("Vault");
            expect(prompt).not.toContain("Gone");
            expect(prompt).not.toContain("Empty");
            prompts.push(prompt);
          }
          expect(new Set(prompts).size).toBe(1);
        }

        // 6. Meeting Note inside a wall asked by an AI given that wall: outside Folder gets the line.
        await core.updateAgent(tickedPairing.id, { folderIds: [vault.id] });
        const walledClient = await connectToMind(core, walledMeeting.mindId);
        setMindScope(walledClient.doc, { folderIds: [desert.id], tagIds: [], documentIds: [] });
        await walledClient.settled();
        const p8 = await askAndGetPrompt(walledMeeting.mindId, "Check from inside wall.");
        expect(p8).toContain(NARROWED_LINE);
        expect(p8).not.toContain("only its Transcript is searched here");
        expect(p8).not.toContain("Desert");
      } finally {
        await core.close();
      }
    },
  );

  it("does not query Transcripts when a Note has no Search scope or already has reachable scope items (#4292)", () => {
    const hasTranscript = vi.fn(() => true);
    const reads = vi.fn(() => ({ folderIds: [], documentIds: [] }));
    expect(
      resolveNoteSearchScope({
        chosen: null,
        reads,
        folders: () => [],
        documents: () => [],
        folderParts: () => null,
        hasTranscript,
      }),
    ).toBeNull();
    expect(hasTranscript).not.toHaveBeenCalled();
    expect(reads).not.toHaveBeenCalled();

    // Scoped Note with reachable items also skips the lazy Transcript check.
    const reachedResult = resolveNoteSearchScope({
      chosen: { folderIds: [], tagIds: [], documentIds: ["doc-1"] },
      reads: () => ({ folderIds: [], documentIds: ["doc-1"] }),
      folders: () => [],
      documents: () => [{ id: "doc-1", name: "Report.md" }],
      folderParts: () => null,
      hasTranscript,
    });
    expect(reachedResult).toEqual({
      folders: [],
      documents: [{ id: "doc-1", name: "Report.md" }],
    });
    expect(hasTranscript).not.toHaveBeenCalled();

    // Through createNoteScopeCallbacks, an unscoped Note makes zero db.all / db.get reads.
    const dbAll = vi.fn(() => []);
    const dbGet = vi.fn(() => undefined);
    const callbacks = createNoteScopeCallbacks({
      db: { all: dbAll, get: dbGet } as unknown as ReturnType<typeof openDatabase>,
      readMindScope: () => null,
      agents: {
        reads: () => ({ folderIds: [], documentIds: [] }),
        settings: () => ({ pairings: [] }),
        folderParts: () => null,
      },
      library: {
        folders: () => [],
        wallOf: () => null,
        folderOfDocument: () => null,
      },
      documents: () => [],
    });
    expect(callbacks.noteSearchScope("pairing-1", "mind-unscoped")).toBeNull();
    expect(dbAll).not.toHaveBeenCalled();
    expect(dbGet).not.toHaveBeenCalled();
  });

  it("pins isMarkScopeBeyondReach on scope.searched and isChosenScopeWithinReach on every vs some (#4292)", async () => {
    // 1. Unit guard: isChosenScopeWithinReach requires EVERY resolved Document in reach (fails if `every` -> `some`).
    const chosen: SearchScope = { folderIds: [], tagIds: [], documentIds: ["doc-in", "doc-out"] };
    expect(isChosenScopeWithinReach(chosen, ["doc-in", "doc-out"], new Set(["doc-in"]))).toBe(
      false,
    );
    expect(
      isChosenScopeWithinReach(chosen, ["doc-in", "doc-out"], new Set(["doc-in", "doc-out"])),
    ).toBe(true);
    expect(isChosenScopeWithinReach(chosen, [], new Set(["doc-in"]))).toBe(false);
    expect(isChosenScopeWithinReach(chosen, null, new Set(["doc-in"]))).toBe(false);

    // 2. Unit guard: isMarkScopeBeyondReach honours scope.searched when scope.chosen is absent
    // (fails if `scope.searched` is ignored).
    const searchedSubset: SearchScope = {
      folderIds: [],
      tagIds: [],
      documentIds: ["doc-harbor", "doc-desert"],
    };
    const markScope = { folderId: null, widened: false, searched: searchedSubset };
    const narrowReach = new Set(["doc-harbor"]);
    const fullReach = new Set(["doc-harbor", "doc-desert"]);
    expect(
      isMarkScopeBeyondReach(markScope, false, (s) =>
        isChosenScopeWithinReach(s, s.documentIds, narrowReach),
      ),
    ).toBe(true);
    expect(
      toldCheckRow({ scope: markScope, row: "supported" }, (s) =>
        isChosenScopeWithinReach(s, s.documentIds, narrowReach),
      ),
    ).toBe("toCheck");
    expect(
      isMarkScopeBeyondReach(markScope, false, (s) =>
        isChosenScopeWithinReach(s, s.documentIds, fullReach),
      ),
    ).toBe(false);
    expect(
      toldCheckRow({ scope: markScope, row: "supported" }, (s) =>
        isChosenScopeWithinReach(s, s.documentIds, fullReach),
      ),
    ).toBe("supported");

    // 3. Core end-to-end: a narrower AI reading another AI's narrowed unfiled mark (scope.searched)
    // and a narrower AI reading a multi-Document chosen-scope mark both treat the mark as beyond reach.
    const CLAIM = "The beacon flashes every six seconds at the north pier.";
    const seenChecks: { sentences: number; isError: boolean; error: string }[] = [];
    const env = await setupScopedCore(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const raw = (await agent.callTool({
        name: "check_mind_yourself",
        arguments: { mindId },
      })) as {
        isError?: boolean;
        content?: { text?: string }[];
        structuredContent?: { task: string; sentences: { n: number }[] };
      };
      if (raw.isError) {
        seenChecks.push({
          sentences: 0,
          isError: true,
          error: raw.content?.[0]?.text ?? "",
        });
        return { kind: "finished", reply: "refused" };
      }
      const given = raw.structuredContent;
      if (!given) throw new Error("Expected check_mind_yourself structuredContent.");
      seenChecks.push({ sentences: given.sentences.length, isError: false, error: "" });
      if (request.prompt.includes("RECORD_MARK") && given.sentences.length > 0) {
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({
            name: "search",
            arguments: { query: "beacon flashes six seconds" },
          }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: passages.map(({ passageId }) => ({
                passageId,
                quote: "The beacon flashes every six seconds at the north pier.",
              })),
            },
          }),
        );
        const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
          },
        });
      }
      return { kind: "finished", reply: "ok" };
    });
    try {
      const meadow = await env.core.createLibraryGroup({ name: "Meadow", description: "" });
      const [meadowDoc] = await addAndProcess(env.core, [
        await writeSourceFile(
          env.sources,
          "Meadow-D.md",
          "# Meadow D\n\nMeadow creek rises in spring.\n",
        ),
      ]);
      if (!meadowDoc) throw new Error("Missing Meadow doc.");
      await env.core.assignDocumentGroup(meadowDoc.id, meadow.id);

      // 3a. Narrowed unfiled mark (scope.searched): an agent with Harbor + Desert (while Meadow is
      // unshared) checks an unfiled Note -> mark records scope.searched = [docA, docB, docC].
      // Once Desert is removed from that agent's reach, check_mind_yourself must treat that mark
      // as beyond reach (1 sentence left to judge, not 0). Fails if scope.searched is ignored.
      await env.core.setAgentsEnabled(true);
      const standalone = await env.core.connectAgent({
        name: "Narrowing AI",
        folderIds: [env.harbor.id, env.desert.id, NOT_IN_A_FOLDER_ID],
        propose: true,
      });
      const agent = await connectLegacyAgent(standalone.launch);
      try {
        const unfiled = structured<{ mindId: string }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Unfiled narrowed mark", folderId: env.harbor.id, markdown: CLAIM },
          }),
        );
        await env.core.moveToFolder({
          documentIds: [],
          mindIds: [unfiled.mindId],
          folderId: null,
        });
        const given = structured<{ task: string; sentences: { n: number }[] }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: unfiled.mindId },
          }),
        );
        expect(given.sentences).toHaveLength(1);
        const { passages } = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({
            name: "search",
            arguments: { query: "beacon flashes six seconds" },
          }),
        );
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: passages.map(({ passageId }) => ({
                passageId,
                quote: "The beacon flashes every six seconds at the north pier.",
              })),
            },
          }),
        );
        const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
        const rep = structured<{ counts?: { canBeCited: number; notChecked: number } }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: unfiled.mindId,
              task: given.task,
              results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
            },
          }),
        );
        expect(rep.counts).toMatchObject({ canBeCited: 1, notChecked: 0 });

        // Still covering Harbor + Desert -> mark is within reach (canBeCited: 1, notChecked: 0).
        const stillWide = structured<{
          sentences: { n: number }[];
          checked?: { canBeCited: number; notChecked: number };
        }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: unfiled.mindId },
          }),
        );
        expect(stillWide.sentences).toHaveLength(0);
        expect(stillWide.checked).toMatchObject({ canBeCited: 1, notChecked: 0 });

        // Remove Desert from the pairing -> mark's scope.searched now exceeds reach -> verdict is
        // masked as notChecked: 1, canBeCited: 0 (fails if isMarkScopeBeyondReach ignores searched).
        await env.core.updateAgent(standalone.pairing.id, {
          folderIds: [env.harbor.id, NOT_IN_A_FOLDER_ID],
        });
        const nowNarrow = structured<{
          sentences: { n: number }[];
          checked?: { canBeCited: number; notChecked: number };
        }>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: unfiled.mindId },
          }),
        );
        expect(nowNarrow.sentences).toHaveLength(0);
        expect(nowNarrow.checked).toMatchObject({ canBeCited: 0, notChecked: 1 });
      } finally {
        await agent.close();
      }

      // 3b. Multi-Document chosen scope [docA, docC]: Wide AI (Harbor + Desert) checks a Note in
      // Harbor; Narrow AI (Harbor only, so docA is in reach while docC is not) must NOT treat the
      // chosen scope as within reach (`every` vs `some`).
      await env.core.updateAgent(env.pairing.id, {
        folderIds: [env.harbor.id, env.desert.id],
      });
      await env.core.setOwnAiProgram("codex", true);
      const narrowPairing = (await env.core.getAgents()).pairings.find(
        (each) => each.client === "codex",
      );
      if (!narrowPairing) throw new Error("Missing codex pairing.");
      await env.core.updateAgent(narrowPairing.id, { folderIds: [env.harbor.id] });

      const multiScopeNote = await env.core.createMind({
        title: "Multi chosen scope",
        folderId: env.harbor.id,
        scope: { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docC.id] },
      });
      const multiClient = await connectToMind(env.core, multiScopeNote.id);
      writeMind(multiClient, [note(CLAIM)]);
      await multiClient.settled();
      const wideStart = await env.core.askInNote({
        mindId: multiScopeNote.id,
        words: "RECORD_MARK",
        pairingId: env.pairing.id,
        conversationId: null,
      });
      expect(wideStart.kind).toBe("started");
      await env.waitForTurn(1);
      expect(seenChecks[0]).toEqual({ sentences: 1, isError: false, error: "" });

      const narrowStart = await env.core.askInNote({
        mindId: multiScopeNote.id,
        words: "RECHECK_NARROW",
        pairingId: narrowPairing.id,
        conversationId: null,
      });
      expect(narrowStart.kind).toBe("started");
      await env.waitForTurn(2);
      expect(seenChecks[1]?.isError).toBe(true);
    } finally {
      await env.stop();
    }
  });

  it("distinguishes missing program from local listener failure in getAgents and decideNoneNotice (#4292 item 7)", async () => {
    const dataDir = await createTempDataFolder();
    const base = await agentsAdapter(dataDir);
    if (!base) throw new Error("No agent adapter.");
    const installedRunner: OwnAiRunner = {
      choosesModes: () => false,
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      purge: async () => false,
      run: async () => ({ kind: "finished", reply: "Done." }),
    };
    const missingRunner: OwnAiRunner = {
      choosesModes: () => false,
      installed: async () => false,
      status: async () => ({ kind: "missing" }),
      purge: async () => false,
      run: async () => ({ kind: "failed", reason: "missing" }),
    };

    // 1. Seed a connected Claude Code pairing on a healthy socket.
    const seed = startCore(dataDir, { agents: base, ownAi: installedRunner });
    try {
      await seed.setOwnAiProgram("claude-code", true);
      expect((await seed.getAgents()).listenerUnavailable).toBeUndefined();
    } finally {
      await seed.close();
    }

    // 2. Program not found on a healthy socket: listenerUnavailable stays absent -> "wasn't found", never "can't be reached".
    const missingCore = startCore(dataDir, { agents: base, ownAi: missingRunner });
    try {
      const agents = await missingCore.getAgents();
      expect(agents.listenerUnavailable).toBeUndefined();
      expect(await missingCore.listNoteAgents(null)).toEqual([]);
      const decision = decideNoneNotice(
        {
          pairings: agents.pairings,
          askable: [],
          hosted: [],
          enabled: agents.enabled,
          paused: agents.paused,
          tickedOnly: agents.tickedOnly ?? [],
          consentTakenBack: agents.consentTakenBack ?? [],
          listenerUnavailable: agents.listenerUnavailable === true,
        },
        {},
      );
      expect(decision).toEqual({
        kind: "paused",
        reason: "unavailable",
        wording: { key: "noteAsk.paused.unavailable.one", values: { agent: "Claude Code" } },
        settings: "ai",
        actionLabel: "meetings.notesAgent.settings",
      });
    } finally {
      await missingCore.close();
    }

    // 3. Program installed, but local agent listener cannot open: listenerUnavailable is true -> "can't be reached", never "wasn't found".
    const brokenSocket = join(dataDir, "no-such-folder", "agents.sock");
    const brokenCore = startCore(dataDir, {
      agents: { ...base, socketPath: brokenSocket },
      ownAi: installedRunner,
    });
    try {
      await vi.waitFor(async () => {
        expect((await brokenCore.getAgents()).listenerUnavailable).toBe(true);
      });
      expect(await brokenCore.listNoteAgents(null)).toEqual([]);
      const agents = await brokenCore.getAgents();
      const decision = decideNoneNotice(
        {
          pairings: agents.pairings,
          askable: [],
          hosted: [],
          enabled: agents.enabled,
          paused: agents.paused,
          tickedOnly: agents.tickedOnly ?? [],
          consentTakenBack: agents.consentTakenBack ?? [],
          listenerUnavailable: agents.listenerUnavailable === true,
        },
        {},
      );
      expect(decision).toEqual({
        kind: "paused",
        reason: "unreachable",
        wording: { key: "noteAsk.paused.unreachable.one", values: { agent: "Claude Code" } },
        settings: "ai",
        actionLabel: "meetings.notesAgent.settings",
      });
    } finally {
      await brokenCore.close();
    }
  });
});
