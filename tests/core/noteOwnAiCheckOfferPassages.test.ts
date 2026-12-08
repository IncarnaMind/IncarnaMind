import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type {
  AgentCheckPassage,
  AgentCheckSentence,
  AgentCheckTask,
} from "../../src/core/agents/access";
import type { AgentLaunch, NoteTurnEvent } from "../../src/core/api";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const extractPreloadedOffer = (prompt: string): AgentCheckTask => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  if (!match?.[1]) {
    throw new Error(`No preloaded check offer found in prompt:\n${prompt}`);
  }
  return JSON.parse(match[1]) as AgentCheckTask;
};

const citedParagraph = (text: string, citations: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text: `${text} ` }, ...citations],
});

beforeAll(async () => {
  await buildAgentShim();
});

async function setupHarness(
  files: { name: string; content: string }[],
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  client: "antigravity" | "claude-code" = "antigravity",
) {
  const runs: RunRequest[] = [];
  let runError: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      try {
        return await act(await connectLegacyAgent(request.server as AgentLaunch), request);
      } catch (error) {
        runError = error;
        throw error;
      }
    },
  };
  const { core, log } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: adapter },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const writtenPaths: string[] = [];
  for (const file of files) {
    writtenPaths.push(await writeSourceFile(sources, file.name, file.content));
  }
  const docs = await addAndProcess(core, writtenPaths);
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  for (const doc of docs) {
    await core.assignDocumentGroup(doc.id, group.id);
  }
  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: client,
    client,
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());
  const mind = await core.createMind({ title: "Q3 Brief", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);

  const events: NoteTurnEvent[] = [];
  let doneCount = 0;
  let resolveDone: (() => void) | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") {
      doneCount += 1;
      resolveDone?.();
    }
  });
  onTestFinished(() => off());

  const waitDone = async (target: number) => {
    while (doneCount < target) {
      await new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
    }
    if (runError) throw runError;
    const ended = events.filter((event) => event.state !== "working");
    if (ended[target - 1]?.state !== "landed") {
      throw new Error(
        `Expected landed, got ${JSON.stringify(ended[target - 1])}; logs=${log.lines.join(" | ")}`,
      );
    }
  };

  return {
    core,
    sources,
    docs,
    folderId: group.id,
    pairingId: paired.pairing.id,
    mindId: mind.id,
    mindClient,
    runs,
    events,
    waitDone,
  };
}

describe("Preloaded conversation Check offer with cited Passages (#4213)", () => {
  it("gives the exact same cited Passages as the sealed Check button run and lands verdicts without reading Passages", async () => {
    const docAText =
      "# Northwind Q3 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year. Operating margin reached 18.4% across twelve hubs.\n";
    const docBText =
      "# Fleet Expansion\n\nThe fleet grew to 1,420 delivery vehicles in September 2026. Electric vans now make up 34% of active vehicles.\n";

    let offerTask: AgentCheckTask | null = null;
    let sealedTask: AgentCheckTask | null = null;
    const calledTools: string[] = [];

    const { core, docs, mindId, mindClient, folderId, pairingId, runs, waitDone } =
      await setupHarness(
        [
          { name: "Northwind-Q3-2026.md", content: docAText },
          { name: "Fleet-2026.md", content: docBText },
        ],
        async (agent, request) => {
          if (request.prompt.includes("The User pressed Check")) {
            if (!sealedTask) {
              sealedTask = structured<AgentCheckTask>(
                await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
              );
            }
            return { kind: "finished", reply: "Sealed inspected." };
          }
          offerTask = extractPreloadedOffer(request.prompt);
          const results = offerTask.sentences.map((sentence) => ({
            n: sentence.n,
            verdict: "supported",
            cites: sentence.cited ?? [],
          }));
          calledTools.push("report_check");
          const reported = structured<Record<string, unknown>>(
            await agent.callTool({
              name: "report_check",
              arguments: { mindId, task: offerTask.task, results },
            }),
          );
          expect(reported.counts).toMatchObject({ supported: 2, needLook: 0, notChecked: 0 });
          return { kind: "finished", reply: "Checked directly from cited Passages." };
        },
      );

    const docA = docs[0];
    const docB = docs[1];
    if (!docA || !docB) throw new Error("Expected two indexed documents");

    const quoteA =
      "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.";
    const quoteB = "The fleet grew to 1,420 delivery vehicles in September 2026.";

    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 2026 revenue of $48.2 million.", [
        await citationOf(core, docA, quoteA),
      ]),
      citedParagraph("The delivery fleet expanded to 1,420 vehicles in September 2026.", [
        await citationOf(core, docB, quoteB),
      ]),
    ]);
    await mindClient.settled();

    // First draw the sealed Check button run (using a Claude Code pairing so the sealed run executes).
    await core.connectAgent({
      name: "claude-code",
      client: "claude-code",
      folderIds: [folderId],
      propose: true,
    });
    const checkEnds: string[] = [];
    const offCheckEnd = core.on("agents.ownCheck", (event) => {
      checkEnds.push(event.outcome);
    });
    onTestFinished(() => offCheckEnd());
    const sealed = await core.checkWithOwnAi(mindId);
    expect(sealed).toMatchObject({ kind: "started" });
    await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);

    await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
    await waitDone(1);

    expect(calledTools).toEqual(["report_check"]);
    expect(offerTask).not.toBeNull();
    expect(sealedTask).not.toBeNull();

    const stripHandleIds = (text: string) => text.replace(/\[:[^\]]+\]/g, "[:H]");
    const offerPassages = (offerTask as unknown as AgentCheckTask).passages ?? [];
    const sealedPassages = (sealedTask as unknown as AgentCheckTask).passages ?? [];
    const sealedSentences = (sealedTask as unknown as AgentCheckTask).sentences;
    const offerSentences = (offerTask as unknown as AgentCheckTask).sentences;

    expect(offerPassages.length).toBe(2);
    expect(offerSentences.length).toBe(2);

    for (let i = 0; i < offerSentences.length; i += 1) {
      const offerSentence = offerSentences[i] as AgentCheckSentence;
      const sealedSentence = sealedSentences[i] as AgentCheckSentence;
      expect(offerSentence.passages).toEqual([`P${i + 1}`]);
      expect(offerSentence.cited?.length).toBe(1);
      expect(sealedSentence.cited?.length).toBe(1);

      const offerP = offerPassages.find(
        (p) => p.ref === offerSentence.passages?.[0],
      ) as AgentCheckPassage;
      const sealedFirstRef = sealedSentence.passages?.[0];
      const sealedP = sealedPassages.find((p) => p.ref === sealedFirstRef) as AgentCheckPassage;
      expect(offerP).toBeDefined();
      expect(sealedP).toBeDefined();
      expect(offerP.passageId).toBe(sealedP.passageId);
      expect(offerP.documentId).toBe(sealedP.documentId);
      expect(offerP.document).toBe(sealedP.document);
      expect(offerP.location).toBe(sealedP.location);
      expect(stripHandleIds(offerP.text)).toBe(stripHandleIds(sealedP.text));
      expect(offerP.text).toMatch(/\[:[^\]]+\]/);
    }

    const convRun = runs.find((r) => !r.prompt.includes("The User pressed Check"));
    expect(convRun?.prompt).toContain(
      "cited Passages to judge the cited sentences against directly",
    );
    expect(convRun?.prompt).toContain(
      "search only for a sentence with no Citation or when a Passage is missing",
    );
    expect((offerTask as unknown as AgentCheckTask).how).toContain(
      "This task's `passages` holds the cited Passages for these sentences.",
    );

    await mindClient.settled();
    const check = mindCheckOf(mindClient.doc);
    expect(check).not.toBeNull();
    expect(check?.unchecked).toBeUndefined();
  });

  it("still searches for a sentence with no Citation while judging cited sentences from the offer", async () => {
    const docAText = "# Revenue\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
    const docBText = "# Headcount\n\nNorthwind employed 610 staff across Europe.\n";

    let offerTask: AgentCheckTask | null = null;
    const searchedQueries: string[] = [];

    const { core, docs, mindId, mindClient, folderId, waitDone } = await setupHarness(
      [
        { name: "Revenue.md", content: docAText },
        { name: "Headcount.md", content: docBText },
      ],
      async (agent, request) => {
        offerTask = extractPreloadedOffer(request.prompt);
        const s1 = offerTask.sentences[0];
        const s2 = offerTask.sentences[1];
        if (!s1 || !s2) throw new Error("Expected 2 sentences");

        expect(s1.passages).toEqual(["P1"]);
        expect(s1.cited?.length).toBe(1);
        expect(s2.passages).toEqual([]);
        expect(s2.cited).toBeUndefined();

        searchedQueries.push("610 staff Europe");
        const searchRes = await agent.callTool({
          name: "search",
          arguments: { query: "610 staff Europe", folderIds: [folderId], cited: true },
        });
        const handle2 = JSON.stringify(searchRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
        expect(handle2).toBeTruthy();

        const reported = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offerTask.task,
              results: [
                { n: s1.n, verdict: "supported", cites: s1.cited ?? [] },
                { n: s2.n, verdict: "supported", cites: [handle2] },
              ],
            },
          }),
        );
        expect(reported.counts).toMatchObject({
          supported: 1,
          canBeCited: 1,
          needLook: 0,
          notChecked: 0,
        });
        return { kind: "finished", reply: "Checked both sentences." };
      },
    );

    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");

    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
        await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
      ]),
      note("Northwind employed 610 staff across Europe."),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, words: "Check this note against my Documents." });
    await waitDone(1);

    expect(searchedQueries).toEqual(["610 staff Europe"]);
    expect((offerTask as unknown as AgentCheckTask).passages?.length).toBe(1);
    expect((offerTask as unknown as AgentCheckTask).passages?.[0]?.documentId).toBe(docA.id);
    await mindClient.settled();
    const check = mindCheckOf(mindClient.doc);
    expect(check).not.toBeNull();
    expect(check?.unchecked).toBeUndefined();
  });

  it("refuses a Citation from the offer when its Document changed after the offer was prepared", async () => {
    const docAText = "# Northwind Q3\n\nNorthwind reported Q3 revenue of $48.2 million.\n";
    let reportWithHandle: Record<string, unknown> | null = null;
    let reportWithCiteToken: Record<string, unknown> | null = null;

    let sourcesDir = "";
    let docId = "";

    const { core, sources, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
      [{ name: "Northwind-Q3.md", content: docAText }],
      async (agent, request) => {
        const offer = extractPreloadedOffer(request.prompt);
        const s1 = offer.sentences[0];
        const p1 = offer.passages?.[0];
        if (!s1 || !p1) throw new Error("Expected cited sentence and passage in offer");
        const citeToken = s1.cited?.[0];
        const sentenceHandle = p1.text.match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
        expect(citeToken).toBeTruthy();
        expect(sentenceHandle).toBeTruthy();

        const beforeHash = (await core.listDocuments()).find((d) => d.id === docId)?.contentHash;
        await writeSourceFile(
          sourcesDir,
          "Northwind-Q3.md",
          "# Northwind Q3\n\nNorthwind reported Q3 revenue of $99.9 million after restatement.\n",
        );
        await core.reconcileDocuments();
        await waitForDocuments(core, (current) => {
          const updated = current.find((d) => d.id === docId);
          expect(updated?.status).toBe("ready");
          expect(updated?.contentHash).not.toBe(beforeHash);
        });

        reportWithHandle = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: offer.task,
              results: [{ n: s1.n, verdict: "supported", cites: [sentenceHandle] }],
            },
          }),
        );

        const nextTask =
          typeof reportWithHandle.task === "string" ? reportWithHandle.task : offer.task;
        reportWithCiteToken = structured<Record<string, unknown>>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: nextTask,
              results: [{ n: s1.n, verdict: "supported", cites: [citeToken] }],
            },
          }),
        );
        return { kind: "finished", reply: "Document changed." };
      },
    );

    sourcesDir = sources;
    const docA = docs[0];
    if (!docA) throw new Error("Expected docA");
    docId = docA.id;

    writeMind(mindClient, [
      citedParagraph("Northwind reported Q3 revenue of $48.2 million.", [
        await citationOf(core, docA, "Northwind reported Q3 revenue of $48.2 million."),
      ]),
    ]);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
    await waitDone(1);

    expect(JSON.stringify(reportWithHandle)).toContain("changed");
    expect(reportWithHandle).not.toMatchObject({ counts: { supported: 1 } });
    expect(reportWithCiteToken).not.toMatchObject({ counts: { supported: 1 } });

    await mindClient.settled();
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    expect(view.health.supported).toBe(0);
  });

  it("falls back whole to the no-Passages offer when cited Passages exceed the result bound", async () => {
    const filler =
      "Detailed operational figures and regional audit commentary confirm steady quarterly volume across hubs. ".repeat(
        14,
      );
    const files = Array.from({ length: 26 }, (_, i) => ({
      name: `Region-${String(i + 1).padStart(2, "0")}.md`,
      content: `# Region ${i + 1}\n\nRegion ${i + 1} recorded quarterly output of ${100 + i} units in Q3 2026. ${filler}\n`,
    }));

    let offerTask: AgentCheckTask | null = null;
    let promptSeen = "";

    const { core, docs, mindId, mindClient, pairingId, waitDone } = await setupHarness(
      files,
      async (_agent, request) => {
        promptSeen = request.prompt;
        offerTask = extractPreloadedOffer(request.prompt);
        return { kind: "finished", reply: "Fallback verified." };
      },
    );

    const blocks: JSONContent[] = [];
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      if (!doc) continue;
      const line = `Region ${i + 1} recorded quarterly output of ${100 + i} units in Q3 2026.`;
      blocks.push(citedParagraph(line, [await citationOf(core, doc, line)]));
    }
    writeMind(mindClient, blocks);
    await mindClient.settled();

    await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
    await waitDone(1);

    expect(offerTask).not.toBeNull();
    const task = offerTask as unknown as AgentCheckTask;
    expect(task.sentences.length).toBe(26);
    expect(task.passages).toBeUndefined();
    for (const sentence of task.sentences) {
      expect(sentence.passages).toBeUndefined();
      expect(sentence.cited).toBeUndefined();
    }
    expect(task.how).toContain("For each sentence: search the Documents with `search`");
    expect(promptSeen).not.toContain(
      "cited Passages to judge the cited sentences against directly",
    );
  });
});
