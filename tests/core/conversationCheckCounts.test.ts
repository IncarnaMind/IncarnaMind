/**
 * Whole-Note check counts across `check_this_note`, `report_check`, `check_mind` and the Note's
 * Check card (#4138 box 2): one counting rule, `canBeCited` kept distinct from `supported`, and
 * empty rows omitted rather than reported as 0.
 */

import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentThisNoteCheck } from "../../src/core/agents/access";
import { CITATION_NODE, type NoteTurnEvent, type OwnAiCheckEnd } from "../../src/core/api";
import { readNoteState } from "../../src/renderer/src/noteState";
import { type CheckRow, checkRows } from "../../src/shared/noteHealth";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkGenerate, checkingModel, checkReply } from "../helpers/checks";
import { sortReply } from "../helpers/claimSentences";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { heading, note, writeMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: T;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const REPORT_TEXT = [
  "# Harbour Annual Review",
  "",
  "Berth 1 handled 120 vessels in 2026.",
  "Berth 2 handled 80 vessels in 2026.",
  "Berth 3 closed for dredging in March.",
  "Berth 4 recorded 45 arrivals across the winter.",
  "Berth 5 opened in June and handled 30 vessels.",
  "Berth 6 handled 60 vessels in 2026.",
  "Berth 7 handled 70 vessels in 2026.",
  "Berth 8 handled 90 vessels in 2026.",
  "Berth 9 handled 100 vessels in 2026.",
  "Berth 10 handled 110 vessels in 2026.",
].join("\n");

function runner(handle: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    async purge() {
      return true;
    },
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await handle(agent, request);
      } finally {
        await agent.close();
      }
    },
  };
  return adapter;
}

describe("Whole-Note check counts agree with the Check card (#4138 box 2)", () => {
  beforeAll(buildAgentShim);

  // protects=check_this_note, report_check, check_mind_yourself(checked), and the Note's Check card report the exact same non-zero counts across all nine sentence kinds with canBeCited separate from supported (#4138 box 2); fails_when=canBeCited is folded into supported, empty rows appear as 0, or any of the nine kinds counts differently from the Check card
  it("matches the Check card across all nine sentence kinds and keeps canBeCited distinct from supported", async () => {
    let thisNoteResult: AgentThisNoteCheck | undefined;
    let targetMindId = "";

    const S_SUPPORTED = "Berth 1 handled 120 vessels in 2026.";
    const S_CAN_BE_CITED = "Berth 2 handled 80 vessels in 2026.";
    const S_CONTRADICTED = "Berth 3 stayed open all March.";
    const S_OVERSTATED = "Berth 4 recorded 45 arrivals every single month.";
    const S_PARTLY = "Berth 5 opened in June and handled 99 vessels.";
    const S_NOT_FOUND = "Berth 99 handled 500 tankers in 2026.";
    const S_OWN_VIEW = "We should prioritize Berth 1 next year.";
    const S_NOTHING = "See the berth figures below.";
    const S_UNKEPT = "Berth 6 handled 60 vessels in 2026.";

    const verdictBySentence = (
      text: string,
      citeFor: (quote: string) => string | undefined,
    ): Record<string, unknown> => {
      if (text.includes("Berth 1 handled")) {
        const ref = citeFor("Berth 1 handled 120 vessels in 2026.");
        return { verdict: "supported", cites: ref ? [ref] : [] };
      }
      if (text.includes("Berth 2 handled")) {
        const ref = citeFor("Berth 2 handled 80 vessels in 2026.");
        return { verdict: "supported", cites: ref ? [ref] : [] };
      }
      if (text.includes("Berth 3 stayed open")) {
        const ref = citeFor("Berth 3 closed for dredging in March.");
        return {
          verdict: "contradicted",
          cites: ref ? [ref] : [],
          explanation: "The review says Berth 3 closed for dredging in March.",
        };
      }
      if (text.includes("Berth 4 recorded")) {
        const ref = citeFor("Berth 4 recorded 45 arrivals across the winter.");
        return {
          verdict: "overstated",
          cites: ref ? [ref] : [],
          explanation: "The 45 arrivals were across the winter, not every month.",
        };
      }
      if (text.includes("Berth 5 opened")) {
        const ref = citeFor("Berth 5 opened in June and handled 30 vessels.");
        return {
          verdict: "partly supported",
          cites: ref ? [ref] : [],
          explanation: "Berth 5 opened in June, but handled 30 vessels, not 99.",
        };
      }
      if (text.includes("Berth 99 handled")) {
        return { verdict: "not found", explanation: "No Document mentions Berth 99." };
      }
      if (text.includes("prioritize Berth 1")) {
        return { verdict: "own view" };
      }
      if (text.includes("See the berth figures")) {
        return { verdict: "nothing to check" };
      }
      // Deliberately submit an unknown cite handle so the result cannot be kept, leaving one
      // sentence in "not checked yet" once the check ends.
      return { verdict: "supported", cites: ["[cite:unknown0]"] };
    };

    const adapter = runner(async (agent, request) => {
      if (request.conversation) {
        thisNoteResult = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        return { kind: "finished", reply: "Checked." };
      }
      const targetId = targetMindId;
      const drawn = structured<{
        task: string;
        sentences: { n: number; text: string; cited?: string[]; passages?: string[] }[];
        passages?: { ref: string; text: string }[];
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }));

      const citeFor = async (quote: string): Promise<string | undefined> => {
        const found = structured<{
          passages?: { passageId?: string; text?: string }[];
        }>(
          await agent.callTool({
            name: "search",
            arguments: { query: quote },
          }),
        );
        const passage = found.passages?.[0];
        if (!passage?.passageId) return undefined;
        const cited = structured<{ citations?: { cite?: string }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: [{ passageId: passage.passageId, quote }] },
          }),
        );
        return cited.citations?.[0]?.cite;
      };

      const quoteCache = new Map<string, string | undefined>();
      for (const q of [
        "Berth 1 handled 120 vessels in 2026.",
        "Berth 2 handled 80 vessels in 2026.",
        "Berth 3 closed for dredging in March.",
        "Berth 4 recorded 45 arrivals across the winter.",
        "Berth 5 opened in June and handled 30 vessels.",
      ]) {
        quoteCache.set(q, await citeFor(q));
      }

      let task = drawn.task;
      let sentences = drawn.sentences;
      for (let round = 0; round < 3 && sentences.length > 0; round++) {
        const results = sentences.map((s) => ({
          n: s.n,
          ...verdictBySentence(s.text, (q) => quoteCache.get(q)),
        }));
        const rep = structured<{
          task?: string;
          sentences?: typeof drawn.sentences;
          counts?: Record<string, number>;
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId: targetId, task, results },
          }),
        );
        if (!rep.task || !rep.sentences?.length) break;
        // Stop retrying the single unkept sentence so it lands as evidence-unkept / notChecked.
        if (rep.sentences.every((s) => s.text.includes("Berth 6 handled"))) break;
        task = rep.task;
        sentences = rep.sentences;
      }
      return { kind: "finished", reply: "Done." };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), {
      ownAi: adapter,
      ownAiCheckMs: 30_000,
    });
    onTestFinished(() => core.close());
    await core.setAgentsEnabled(true);

    const folder = await core.createLibraryGroup({ name: "Port", description: "Berth reports." });
    const srcDir = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(srcDir, "Harbour.md", REPORT_TEXT),
    ]);
    if (!doc) throw new Error("Document did not ingest.");
    await core.assignDocumentGroup(doc.id, folder.id);

    const mind = await core.createMind({ title: "Nine kinds", folderId: folder.id });
    targetMindId = mind.id;
    const client = await connectToMind(core, mind.id);
    const passage = (
      await core.findPassages({
        text: "Berth 1 handled 120 vessels in 2026.",
        mindId: null,
        scope: null,
      })
    )[0];
    if (!passage) throw new Error("Missing passage.");

    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "p-supported" },
        content: [
          { type: "text", text: `${S_SUPPORTED} ` },
          {
            type: CITATION_NODE,
            attrs: {
              id: "c1",
              documentId: doc.id,
              documentName: doc.name,
              passageId: passage.passageId,
              quote: "Berth 1 handled 120 vessels in 2026.",
              page: 1,
              check: "found",
              contentHash: doc.contentHash,
            },
          },
        ],
      },
      note(S_CAN_BE_CITED),
      note(S_CONTRADICTED),
      note(S_OVERSTATED),
      note(S_PARTLY),
      note(S_NOT_FOUND),
      note(S_OWN_VIEW),
      note(S_NOTHING),
      note(S_UNKEPT),
    ]);
    await client.settled();

    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });

    const endedTurns: NoteTurnEvent[] = [];
    const checkEnds: OwnAiCheckEnd[] = [];
    core.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") endedTurns.push(ev);
    });
    core.on("agents.ownCheck", (ev) => checkEnds.push(ev));

    const start = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start.kind).toBe("started");
    await expect.poll(() => endedTurns.length).toBe(1);
    await expect.poll(() => checkEnds.length).toBe(1);
    await client.settled();

    // 1. Check card counts via the renderer's own noteHealth / checkRows function.
    const [snap] = await core.readMindContents([mind.id]);
    const { health } = readNoteState({
      doc: client.doc,
      cellFigures: snap?.cellFigures ?? [],
      footing: snap?.footing ?? [],
      judged: snap?.judged ?? undefined,
      documents: await core.listDocuments(),
      keptCitationTexts: [],
      folderId: folder.id,
    });
    const rows = checkRows(health);
    const rowCount = (name: CheckRow) => rows.find((each) => each.row === name)?.places.length ?? 0;
    const expectedCounts = {
      supported: 1,
      canBeCited: 1,
      needLook: 4,
      ownViews: 1,
      notChecked: 1,
    };
    expect({
      supported: rowCount("supported"),
      canBeCited: rowCount("notYetCited"),
      needLook: rowCount("look"),
      ownViews: rowCount("ownViews"),
      notChecked: rowCount("toCheck") + rowCount("cantCheck"),
    }).toEqual(expectedCounts);

    // 2. check_this_note matches the Check card exactly (canBeCited NOT folded into supported).
    expect(thisNoteResult?.status).toBe("checked");
    expect(
      thisNoteResult && "counts" in thisNoteResult ? thisNoteResult.counts : undefined,
    ).toEqual(expectedCounts);
  });

  // protects=when all sentences are supported without a Citation, check_this_note and report_check return only { canBeCited: 6 } and omit all zero rows (#4138 box 2); fails_when=supported: 6 or any 0-valued count key is returned
  it("omits empty rows when every sentence can be cited (never reports supported: 0 or folds canBeCited into supported)", async () => {
    let thisNoteResult: AgentThisNoteCheck | undefined;
    let reportCounts: Record<string, number> | undefined;
    let targetMindId = "";

    const lines = [
      "Berth 1 handled 120 vessels in 2026.",
      "Berth 2 handled 80 vessels in 2026.",
      "Berth 6 handled 60 vessels in 2026.",
      "Berth 7 handled 70 vessels in 2026.",
      "Berth 8 handled 90 vessels in 2026.",
      "Berth 9 handled 100 vessels in 2026.",
    ];

    const adapter = runner(async (agent, request) => {
      if (request.conversation) {
        thisNoteResult = structured<AgentThisNoteCheck>(
          await agent.callTool({ name: "check_this_note", arguments: {} }),
        );
        return { kind: "finished", reply: "6 can be cited." };
      }
      const targetId = targetMindId;
      const drawn = structured<{
        task: string;
        sentences: { n: number; text: string }[];
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }));

      const found = structured<{ passages?: { passageId?: string }[] }>(
        await agent.callTool({
          name: "search",
          arguments: { query: "Berth 1 handled 120 vessels" },
        }),
      );
      const passageId = found.passages?.[0]?.passageId ?? "";
      let task = drawn.task;
      let sentences = drawn.sentences;
      while (sentences.length > 0) {
        const results = await Promise.all(
          sentences.map(async (s) => {
            const c = structured<{ citations?: { cite?: string }[] }>(
              await agent.callTool({
                name: "cite",
                arguments: { citations: [{ passageId, quote: s.text }] },
              }),
            );
            const handle = c.citations?.[0]?.cite;
            return { n: s.n, verdict: "supported", cites: handle ? [handle] : [] };
          }),
        );
        const rep = structured<{
          task?: string;
          sentences?: typeof drawn.sentences;
          counts?: Record<string, number>;
        }>(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId: targetId, task, results },
          }),
        );
        if (rep.counts) reportCounts = rep.counts;
        if (!rep.task || !rep.sentences?.length) break;
        task = rep.task;
        sentences = rep.sentences;
      }
      return { kind: "finished", reply: "Checked." };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), {
      ownAi: adapter,
      ownAiCheckMs: 30_000,
    });
    onTestFinished(() => core.close());
    await core.setAgentsEnabled(true);

    const folder = await core.createLibraryGroup({ name: "Port", description: "Berth reports." });
    const srcDir = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(srcDir, "Harbour.md", REPORT_TEXT),
    ]);
    if (!doc) throw new Error("Document did not ingest.");
    await core.assignDocumentGroup(doc.id, folder.id);

    const mind = await core.createMind({ title: "Six citable", folderId: folder.id });
    targetMindId = mind.id;
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();

    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });

    const endedTurns: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") endedTurns.push(ev);
    });

    const start = await core.askInNote({ mindId: mind.id, words: "Check this note." });
    expect(start.kind).toBe("started");
    await expect.poll(() => endedTurns.length).toBe(1);
    await client.settled();

    const [snap] = await core.readMindContents([mind.id]);
    const { health } = readNoteState({
      doc: client.doc,
      cellFigures: snap?.cellFigures ?? [],
      footing: snap?.footing ?? [],
      judged: snap?.judged ?? undefined,
      documents: await core.listDocuments(),
      keptCitationTexts: [],
      folderId: folder.id,
    });
    expect(checkRows(health).map(({ row, places }) => [row, places.length])).toEqual([
      ["notYetCited", 6],
    ]);

    expect(thisNoteResult).toMatchObject({
      status: "checked",
      counts: { canBeCited: 6 },
    });
    expect(Object.keys(thisNoteResult?.status === "checked" ? thisNoteResult.counts : {})).toEqual([
      "canBeCited",
    ]);
    // Sealed background check runs omit counts from report_check (check_this_note delivers them).
    expect(reportCounts).toBeUndefined();

    // Also verify check_mind on an agent-written copy omits every zero row.
    const directAgent = await connectLegacyAgent(launch);
    try {
      const created = structured<{ mindId: string }>(
        await directAgent.callTool({
          name: "create_mind",
          arguments: { title: "Agent copy", folderId: folder.id, markdown: lines.join("\n\n") },
        }),
      );
      await removeCreatedTitle(core, created.mindId, "Agent copy");
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await directAgent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: created.mindId },
        }),
      );
      const found = structured<{ passages?: { passageId?: string }[] }>(
        await directAgent.callTool({
          name: "search",
          arguments: { query: "Berth 1 handled 120 vessels" },
        }),
      );
      const passageId = found.passages?.[0]?.passageId ?? "";
      const rep = structured<{ counts?: Record<string, number> }>(
        await directAgent.callTool({
          name: "report_check",
          arguments: {
            mindId: created.mindId,
            task: task.task,
            results: await Promise.all(
              task.sentences.map(async (s) => {
                const c = structured<{ citations?: { cite?: string }[] }>(
                  await directAgent.callTool({
                    name: "cite",
                    arguments: { citations: [{ passageId, quote: s.text }] },
                  }),
                );
                const handle = c.citations?.[0]?.cite;
                return { n: s.n, verdict: "supported", cites: handle ? [handle] : [] };
              }),
            ),
          },
        }),
      );
      expect(rep.counts).toEqual({ canBeCited: 6 });
      expect(Object.keys(rep.counts ?? {})).toEqual(["canBeCited"]);

      const checked = structured<Record<string, unknown>>(
        await directAgent.callTool({
          name: "check_mind",
          arguments: { mindId: created.mindId },
        }),
      );
      expect(checked.canBeCited).toBe(6);
      expect("supported" in checked).toBe(false);
      expect("needLook" in checked).toBe(false);
      expect("notChecked" in checked).toBe(false);
      expect("ownViews" in checked).toBe(false);
    } finally {
      await directAgent.close();
    }
  });

  it("finishes when an outside AI reports the body but leaves a heading out", async () => {
    let mindId = "";
    let runs = 0;
    const adapter = runner(async (agent) => {
      runs += 1;
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const body = task.sentences.find((each) => each.text === "The harbour opened in 1954.");
      if (body) {
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: [{ n: body.n, verdict: "not found", explanation: "No Document says so." }],
            },
          }),
        );
      }
      return { kind: "finished", reply: "Done." };
    });
    const { core } = await startAgentsCore(checkingModel({}, []), {
      ownAi: adapter,
      ownAiCheckMs: 10_000,
    });
    onTestFinished(() => core.close());
    await core.setAgentsEnabled(true);
    const source = await createSourceFolder();
    const [document] = await addAndProcess(core, [
      await writeSourceFile(source, "Evidence.md", "The harbour opened in 1955."),
    ]);
    if (!document) throw new Error("Missing Document");
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(document.id, folder.id);
    const mind = await core.createMind({ title: "Report", folderId: folder.id });
    mindId = mind.id;
    const client = await connectToMind(core, mindId);
    writeMind(client, [heading(1, "Background"), note("The harbour opened in 1954.")]);
    await client.settled();
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));
    expect((await core.checkWithOwnAi(mindId, pairing.id)).kind).toBe("started");
    await expect.poll(() => ends.length, { timeout: 15_000 }).toBe(1);
    expect((await core.listRunningChecks()).ownAi).toEqual([]);
    expect(runs).toBe(1);
  }, 30_000);

  it("reports a supported heading as supported, with no part to cite", async () => {
    const claim = "Revenue rose by 12% in Q3.";
    const plans = { [claim]: { verdict: "supported" as const, quote: claim } };
    const model = scriptedModel((call) => checkReply(call, plans), {
      generate: (call) =>
        call.question === "find-claims"
          ? { text: sortReply(call.prompt, (line) => (line === claim ? "claim" : "no")) }
          : checkGenerate(plans)(call),
    });
    const { core } = await startAgentsCore(model);
    onTestFinished(() => core.close());
    await core.setAgentsEnabled(true);
    const folder = await core.createLibraryGroup({ name: "Accounts", description: "" });
    const source = await createSourceFolder();
    const [document] = await addAndProcess(core, [
      await writeSourceFile(source, "Evidence.md", claim),
    ]);
    if (!document) throw new Error("Missing Document");
    await core.assignDocumentGroup(document.id, folder.id);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    try {
      const { mindId } = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Report", folderId: folder.id, markdown: "Background." },
        }),
      );
      const client = await connectToMind(core, mindId);
      writeMind(client, [heading(2, claim), note("Background.")]);
      await client.settled();
      await core.checkMind({ mindId, requestId: "supported-heading-agent", mode: "all" });
      await client.settled();
      const checked = structured<{ supported?: number; canBeCited?: number; claims?: unknown[] }>(
        await agent.callTool({ name: "check_mind", arguments: { mindId } }),
      );
      expect(checked.supported).toBe(1);
      expect(checked.canBeCited).toBeUndefined();
      expect(JSON.stringify(checked.claims)).not.toContain("canBeCited");
    } finally {
      await agent.close();
    }
  }, 30_000);
});
