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
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { promptOf } from "../../src/core/agents/noteRequestPrompt";
import {
  ALL_SHARED_ID,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
  type SearchScope,
} from "../../src/core/api";
import { setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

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
) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const shim = await buildAgentShim();
  const run = scriptedRunner(handler);
  const core = startCore(dataDir, {
    ownAi: run.adapter,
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

  return { core, stop, run, harbor, desert, docA, docB, docC, pairing, turns, waitForTurn };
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

  it("defaults search to the Note's chosen Search scope, keeps it on follow-up, allows explicit folderIds, and widens when cleared", async () => {
    const searchDocIdsByTurn: string[][] = [];
    const explicitDesertDocIds: string[][] = [];
    let turnIndex = 0;

    const env = await setupScopedCore(async (agent) => {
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
    });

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
      expect(started).toEqual({ kind: "started", pairing: covered.pairing });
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
});
