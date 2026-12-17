/**
 * A Check the User presses on a Note in no Folder runs on their own AI against what that AI was
 * given, even when the AI may not read the Note otherwise (#4292). Only the press sends the
 * sentences; a Note in a Folder the AI wasn't given, or in a walled Folder, stays refused.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  MIND_CONTENT_FIELD,
  NOT_IN_A_FOLDER_ID,
  type OwnAiCheckEnd,
  type SearchScope,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkedScope } from "../../src/shared/claimChecks";
import { setMindScope } from "../../src/shared/mindScope";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
const CLAIM = "The beacon flashes every six seconds at the north pier.";
const PRIVATE = "Private planning words the AI was never given.";

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

/** The AI judges every sentence it is handed, following `next` until nothing is left. */
async function judgeAll(agent: Agent, request: RunRequest, seen: string[]) {
  const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  for (let round = 0; round < 5; round += 1) {
    const given = structured<{ task?: string; sentences?: { n: number; text: string }[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    if (!given.task || !given.sentences?.length) return;
    seen.push(...given.sentences.map((each) => `handed: ${each.text}`));
    const report = structured<{ next?: string | null }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: given.task,
          results: given.sentences.map(({ n }) => ({ n, verdict: "not found", cites: [] })),
        },
      }),
    );
    if (!report.next) return;
  }
}

/** The AI checks the one sentence it is given against what it finds, and tries to read more. */
async function checkAsTold(agent: Agent, request: RunRequest, seen: string[]) {
  const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  seen.push(JSON.stringify(given));
  const readMind = (await agent.callTool({ name: "read_mind", arguments: { mindId } })) as {
    isError?: boolean;
    content?: { text?: string }[];
  };
  seen.push(`read_mind: ${readMind.isError ? "refused" : JSON.stringify(readMind.content)}`);
  const { passages } = structured<{ passages: { passageId: string; documentId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "beacon flashes six seconds" } }),
  );
  seen.push(JSON.stringify(passages));
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote: CLAIM })) },
    }),
  );
  const cite = citations.find((each) => each.cite !== null)?.cite;
  await agent.callTool({
    name: "report_check",
    arguments: {
      mindId,
      task: given.task,
      results: [{ n: given.sentences[0]?.n ?? 1, verdict: "supported", cites: [cite] }],
    },
  });
}

async function setup(judge = checkAsTold) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const shim = await buildAgentShim();
  const prompts: string[] = [];
  const seen: string[] = [];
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
        await judge(agent, request, seen);
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "Checked." };
    },
    purge: async () => true,
  };
  const core = startCore(dataDir, {
    ownAi: adapter,
    agents: { ...(await agentsAdapter(dataDir)), shimScript: shim },
  });
  const harbor = await core.createLibraryGroup({ name: "Harbor", description: "" });
  const desert = await core.createLibraryGroup({ name: "Desert", description: "" });
  const empty = await core.createLibraryGroup({ name: "Empty", description: "" });
  const [docA, docC] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbor-A.md", `# Harbor A\n\n${CLAIM}\n`),
    await writeSourceFile(sources, "Desert-C.md", "# Desert C\n\nThe tower flashes red at dusk.\n"),
  ]);
  if (!docA || !docC) throw new Error("Documents were not added.");
  await core.assignDocumentGroup(docA.id, harbor.id);
  await core.assignDocumentGroup(docC.id, desert.id);
  await core.setOwnAiProgram("claude-code", true);
  const pairing = (await core.getAgents()).pairings.find((each) => each.client === "claude-code");
  if (!pairing) throw new Error("Claude Code pairing missing.");
  const ended: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ended.push(end));
  let claimBlockId = "";
  let lastClient: Awaited<ReturnType<typeof connectToMind>> | null = null;
  const noteIn = async (folderId: string | null, title: string, scope?: SearchScope) => {
    const mind = await core.createMind({ title, ...(folderId && { folderId }) });
    const client = await connectToMind(core, mind.id);
    lastClient = client;
    const claim = note(CLAIM);
    claimBlockId = String(claim.attrs?.id);
    writeMind(client, [claim, note(PRIVATE)]);
    if (scope) setMindScope(client.doc, scope);
    await client.settled();
    return mind.id;
  };
  const press = async (mindId: string) => {
    const start = await core.checkWithOwnAi(mindId);
    if (start.kind === "started") {
      const deadline = Date.now() + 15_000;
      while (!ended.some((end) => end.mindId === mindId) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    return { start, end: ended.find((end) => end.mindId === mindId) ?? null };
  };
  const claimBlock = () => claimBlockId;
  const marks = async () => {
    if (!lastClient) return [];
    await lastClient.settled();
    return claimSpans(readMind(lastClient), null).map((span) => span.check);
  };
  return {
    core,
    sources,
    pairing,
    ended,
    harbor,
    desert,
    empty,
    docA,
    docC,
    prompts,
    seen,
    noteIn,
    press,
    claimBlock,
    marks,
  };
}

describe("a Check pressed on a Note in no Folder (#4292)", () => {
  it.each([
    ["one Folder", (env: Awaited<ReturnType<typeof setup>>) => [env.harbor.id]],
    [
      "one Folder and Not in a Folder",
      (env: Awaited<ReturnType<typeof setup>>) => [env.harbor.id, NOT_IN_A_FOLDER_ID],
    ],
  ])("runs on an AI given %s, against what it was given", async (_label, reach) => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: reach(env) });
      const mindId = await env.noteIn(null, "Unfiled plan");
      expect(env.prompts).toEqual([]);
      const { start, end } = await env.press(mindId);
      expect(start.kind).toBe("started");
      expect(end).toMatchObject({ outcome: "landed", problem: null });
      const told = env.seen.join("\n");
      expect(told).toContain(CLAIM);
      expect(told).toContain("read_mind: refused");
      expect(told).not.toContain(env.docC.id);
      expect(told).not.toContain("tower flashes red");
    } finally {
      await env.core.close();
    }
  });

  it("lands a second press with nothing new to check", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const mindId = await env.noteIn(null, "Unfiled plan");
      expect((await env.press(mindId)).end).toMatchObject({ outcome: "landed", problem: null });
      const first = env.ended.length;
      expect((await env.core.checkWithOwnAi(mindId)).kind).toBe("started");
      await expect.poll(() => env.ended.length > first, { timeout: 15_000 }).toBe(true);
      expect(env.ended.at(-1)).toMatchObject({ mindId, outcome: "landed", problem: null });
    } finally {
      await env.core.close();
    }
  });

  it("refuses, as main does, a file in no Folder and a sentence of it, sending none of its text", async () => {
    const env = await setup();
    try {
      const words = "The unfiled survey counts nine hundred gulls on the breakwater.";
      const [file] = await addAndProcess(env.core, [
        await writeSourceFile(env.sources, "Gull survey.md", `# Gull survey\n\n${words}\n`),
      ]);
      if (!file) throw new Error("Not added.");
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const pressed = await env.core.checkItem({ item: { kind: "file", documentId: file.id } });
      expect(pressed.kind).toBe("ask");
      expect(env.prompts).toEqual([]);

      // Checked once while the AI was given everything, its card's sentence stays out after.
      await env.core.updateAgent(env.pairing.id, { folderIds: ["all"] });
      const first = await env.core.checkItem({ item: { kind: "file", documentId: file.id } });
      if (first.kind !== "own-ai") throw new Error(`Checked by ${first.kind}.`);
      await expect.poll(() => env.ended.some((end) => end.mindId === first.targetId)).toBe(true);
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const kept = await env.core.readCheckDoc({
        kind: "file",
        documentId: file.id,
        contentHash: file.contentHash,
      });
      const doc = new Y.Doc();
      if (kept) Y.applyUpdate(doc, kept.state);
      const line = doc
        .getXmlFragment(MIND_CONTENT_FIELD)
        .toArray()
        .find((each) => each instanceof Y.XmlElement && each.toString().includes("gulls"));
      const blockId = line instanceof Y.XmlElement ? String(line.getAttribute("id")) : "";
      expect(blockId).not.toBe("");
      const told = env.prompts.length;
      const seen = env.seen.length;
      const one = await env.core.checkSentences({
        requestId: "req-unfiled-file",
        mindId: first.targetId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: words.length },
        action: "check-against-documents",
      });
      expect(one).not.toMatchObject({ kind: "checked" });
      expect(env.prompts.slice(told)).toEqual([]);
      expect(env.seen.slice(seen).join("\n")).not.toContain("gulls");
    } finally {
      await env.core.close();
    }
  });

  it("checks one sentence from its card the same way", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const mindId = await env.noteIn(null, "Unfiled plan");
      const blockId = env.claimBlock();
      const result = await env.core.checkSentences({
        requestId: "req-unfiled-one",
        mindId,
        from: { blockId, offset: 0 },
        to: { blockId, offset: CLAIM.length },
        action: "check-against-documents",
      });
      expect(result).toMatchObject({ kind: "checked", checked: 1 });
      const told = env.seen.join("\n");
      expect(told).toContain(CLAIM);
      expect(told).not.toContain(PRIVATE);
      expect(told).not.toContain("tower flashes red");
    } finally {
      await env.core.close();
    }
  });

  it("refuses, as today, a Note in a Folder the AI wasn't given or in a walled Folder", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const inDesert = await env.noteIn(env.desert.id, "Desert plan");
      expect((await env.press(inDesert)).start.kind).toBe("link");
      await env.core.updateAgent(env.pairing.id, { folderIds: ["all"] });
      await env.core.updateLibraryGroup(env.desert.id, {
        name: "Desert",
        description: "",
        keepInside: true,
      });
      expect((await env.press(inDesert)).start.kind).toBe("link");
      expect(env.prompts).toEqual([]);
    } finally {
      await env.core.close();
    }
  });

  it("refuses with nothing to check against when the AI was given nothing to search", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.empty.id] });
      const mindId = await env.noteIn(null, "Unfiled plan");
      const { start, end } = await env.press(mindId);
      expect(start.kind === "problem" ? start.problem : end?.problem).toBe("no-documents");
      expect(env.seen.join("\n")).not.toContain(CLAIM);
    } finally {
      await env.core.close();
    }
  });

  it("refuses at the press a Search scope the AI reaches only in part, as in a Folder", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const scope = { folderIds: [env.harbor.id, env.desert.id], tagIds: [], documentIds: [] };
      const mindId = await env.noteIn(null, "Unfiled plan", scope);
      const { start } = await env.press(mindId);
      expect(start).toMatchObject({ kind: "problem", problem: "beyond-reach" });
      expect(env.prompts).toEqual([]);
      expect(await env.marks()).toEqual([]);
    } finally {
      await env.core.close();
    }
  });

  it.each([
    ["in no Folder, with a Search scope within reach", false, true],
    ["in no Folder, with no Search scope", false, false],
    ["in a Folder, with that Folder as its Search scope", true, true],
  ])("hands each sentence over once a press, %s", async (_label, filed, scoped) => {
    const env = await setup(judgeAll);
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const scope = { folderIds: [env.harbor.id], tagIds: [], documentIds: [] };
      const mindId = await env.noteIn(
        filed ? env.harbor.id : null,
        "Plan",
        scoped ? scope : undefined,
      );
      for (const press of [1, 2]) {
        const before = env.ended.length;
        expect((await env.core.checkWithOwnAi(mindId)).kind).toBe("started");
        await expect.poll(() => env.ended.length > before, { timeout: 15_000 }).toBe(true);
        expect(env.ended.at(-1)).toMatchObject({ outcome: "landed" });
        const handed = env.seen.filter((line) => line.startsWith("handed: "));
        const once = [`handed: ${CLAIM}`, `handed: ${PRIVATE}`];
        expect(handed, `press ${press}`).toEqual(press === 1 ? once : []);
        env.seen.length = 0;
      }
    } finally {
      await env.core.close();
    }
  });

  it("counts on its card only the Documents the AI was given", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const mindId = await env.noteIn(null, "Unfiled plan");
      expect(await env.core.countScopeDocuments(null)).toBe(2);
      expect(await env.core.checkReach(mindId)).toEqual({ agent: env.pairing.name, documents: 1 });
      await env.core.updateAgent(env.pairing.id, { folderIds: ["all"] });
      expect(await env.core.checkReach(mindId)).toBeNull();
    } finally {
      await env.core.close();
    }
  });

  it("names the Note's own Search scope when its only Document was deleted", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: ["all"] });
      const scope = { folderIds: [], tagIds: [], documentIds: [env.docC.id] };
      const mindId = await env.noteIn(env.harbor.id, "Harbor plan", scope);
      await env.core.deleteDocument(env.docC.id);
      const { start } = await env.press(mindId);
      expect(start).toMatchObject({
        kind: "problem",
        problem: "no-documents",
        chosen: { scope: { documentIds: [env.docC.id] } },
      });
      expect(env.prompts).toEqual([]);
    } finally {
      await env.core.close();
    }
  });

  it("records only the chosen Documents it searched, not one deleted before the press", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: ["all"] });
      const scope = { folderIds: [], tagIds: [], documentIds: [env.docA.id, env.docC.id] };
      const mindId = await env.noteIn(env.harbor.id, "Harbor plan", scope);
      await env.core.deleteDocument(env.docC.id);
      expect((await env.press(mindId)).end).toMatchObject({ outcome: "landed" });
      const [mark] = await env.marks();
      expect(mark?.scope.chosen?.documentIds).toEqual([env.docA.id, env.docC.id]);
      expect(mark && checkedScope(mark.scope)?.documentIds).toEqual([env.docA.id]);
    } finally {
      await env.core.close();
    }
  });

  it("lists an agreement the User took back as taken back, not as never asked", async () => {
    const env = await setup();
    try {
      const service = `agent:${env.pairing.id}`;
      const hosted = async () =>
        (await env.core.listRegisteredDataFlows())
          .find((flow) => flow.id === "hosted-agents")
          ?.services.find((each) => each.flow.service.id === service);
      expect((await hosted())?.takenBack).toBeUndefined();
      await env.core.revokeConsent("hosted-agents", service);
      expect(await hosted()).toMatchObject({ consent: "not-asked", takenBack: true });
    } finally {
      await env.core.close();
    }
  });

  it("still can't ask in such a Note", async () => {
    const env = await setup();
    try {
      await env.core.updateAgent(env.pairing.id, { folderIds: [env.harbor.id] });
      const mindId = await env.noteIn(null, "Unfiled plan");
      expect(await env.core.listAgentsToAsk(mindId)).toEqual([]);
    } finally {
      await env.core.close();
    }
  });
});
