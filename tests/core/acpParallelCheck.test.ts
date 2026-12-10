import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentCheckSentence } from "../../src/core/agents/access";
import { CHECK_RUN_TOOLS, conversationToolsFor } from "../../src/core/agents/askedChecks";
import {
  isAcpCheckClient,
  isSealedCheckClient,
  NOTE_CONVERSATION_CLIENTS,
  type NoteConversationClientId,
  VERIFIED_ACP_CHECK_CLIENTS,
} from "../../src/core/agents/clientDefinitions";
import {
  ANTIGRAVITY_RESULT_BOUND,
  resultBoundFor,
  resultFits,
} from "../../src/core/agents/resultBound";
import type { AgentLaunch, NoteTurnEvent, OwnAiCheckEnd } from "../../src/core/api";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const extractFirstHandle = (passages: readonly { text?: string }[] | undefined): string => {
  for (const p of passages ?? []) {
    const match = typeof p.text === "string" ? p.text.match(/\[:[^\]]+\]/) : null;
    if (match?.[0]) return match[0];
  }
  return "";
};

beforeAll(async () => {
  await buildAgentShim();
});

async function runCheckWorker(agent: Agent, mindId: string, seenN: number[]): Promise<RunEnd> {
  const first = structured<{
    task?: string;
    sentences?: AgentCheckSentence[];
    passages?: { text?: string }[];
  }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
  let task = first.task ?? "";
  let sentences = first.sentences ?? [];
  let handle = extractFirstHandle(first.passages);
  if (!handle) {
    const found = structured<{ passages?: { text?: string }[] }>(
      await agent.callTool({
        name: "search",
        arguments: { query: "Harbour crossing", cited: true },
      }),
    );
    handle = extractFirstHandle(found.passages);
  }
  while (sentences.length > 0 && task) {
    for (const s of sentences) seenN.push(s.n);
    const reported = structured<{
      task?: string;
      sentences?: AgentCheckSentence[];
      passages?: { text?: string }[];
    }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task,
          results: sentences.map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: handle ? [handle] : [],
          })),
        },
      }),
    );
    task = reported.task ?? "";
    sentences = reported.sentences ?? [];
    const nextHandle = extractFirstHandle(reported.passages);
    if (nextHandle) handle = nextHandle;
  }
  return { kind: "finished", reply: "Checked." };
}

async function setupCheckNote(
  sentenceCount: number,
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  client: NoteConversationClientId = "antigravity",
  options: {
    verbosePassages?: boolean;
    verifiedAcpCheckClients?: readonly NoteConversationClientId[];
  } = {},
) {
  const runs: RunRequest[] = [];
  let callbackError: unknown = null;
  const adapter: OwnAiRunner = {
    ...(options.verifiedAcpCheckClients && {
      verifiedAcpCheckClients: options.verifiedAcpCheckClients,
    }),
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (c) => c === "claude-code" || c === "antigravity",
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      try {
        const effective = request.deliverPrompt
          ? { ...request, prompt: request.deliverPrompt() }
          : request;
        return await act(agent, effective);
      } catch (error) {
        callbackError ??= error;
        throw error;
      } finally {
        await agent.close().catch(() => {});
      }
    },
  };

  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: adapter },
    { modelSetUp: false },
  );

  const sourceDir = await createSourceFolder();
  const detailTail = options.verbosePassages
    ? ` Detailed operational log covering terminal crane utilization, berth scheduling, customs turnaround, fuel efficiency, and cold-chain temperature compliance across Seattle, Rotterdam, and Singapore terminals for quarterly audit verification.`
    : "";
  const docLines = [
    "# Harbour Crossings",
    "",
    ...Array.from(
      { length: sentenceCount },
      (_, i) =>
        `Harbour crossing ${i + 1} carried ${1000 + i} passengers in 2026.${detailTail}${options.verbosePassages ? "\n" : ""}`,
    ),
  ].join("\n");
  const filePath = await writeSourceFile(sourceDir, "Harbour-Crossings.md", docLines);
  const docs = await addAndProcess(core, [filePath]);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  for (const doc of docs) {
    await core.assignDocumentGroup(doc.id, folder.id);
  }

  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: client,
    client,
    folderIds: [folder.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());

  const mind = await core.createMind({ title: "Harbour Review", folderId: folder.id });
  const mindClient = await connectToMind(core, mind.id);

  const paragraphs: JSONContent[] = Array.from({ length: sentenceCount }, (_, i) =>
    note(`Harbour crossing ${i + 1} carried ${1000 + i} passengers in 2026.`),
  );
  writeMind(mindClient, paragraphs);
  await mindClient.settled();

  const checkEnds: OwnAiCheckEnd[] = [];
  const offCheck = core.on("agents.ownCheck", (end) => {
    if (end.mindId === mind.id) checkEnds.push(end);
  });
  onTestFinished(() => offCheck());

  const turnEnds: NoteTurnEvent[] = [];
  const offTurn = core.on("agents.noteTurn", (ev) => {
    if (ev.mindId === mind.id && ev.state !== "working") turnEnds.push(ev);
  });
  onTestFinished(() => offTurn());

  return {
    core,
    mindId: mind.id,
    mindClient,
    pairingId: paired.pairing.id,
    runs,
    checkEnds,
    turnEnds,
    throwIfCallbackFailed: () => {
      if (callbackError) throw callbackError;
    },
  };
}

describe("ACP parallel whole-Note Check (#4213)", () => {
  // protects=whole-Note Check on ACP programs reuses ownRun parallel workers sharing CheckShare with identical verdicts to Claude Code; fails_when=Antigravity runs in 1 serial request, carries a warm lease, or drops verdicts
  it("spawns 2 parallel workers for 30 sentences on antigravity and lands all 30 verdicts", async () => {
    const seenByRun = new Map<number, number[]>();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let workerSeq = 0;

    const { core, mindId, mindClient, runs, checkEnds } = await setupCheckNote(
      30,
      async (agent) => {
        const idx = ++workerSeq;
        const seen: number[] = [];
        seenByRun.set(idx, seen);
        if (idx === 1) {
          await Promise.race([firstGate, new Promise((r) => setTimeout(r, 200))]);
        } else {
          releaseFirst();
        }
        return runCheckWorker(agent, mindId, seen);
      },
      "antigravity",
      { verifiedAcpCheckClients: ["antigravity"] },
    );

    const start = await core.checkItem({ item: { kind: "note", mindId } });
    expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
    await expect.poll(() => checkEnds.length, { timeout: 15_000 }).toBe(1);
    expect(checkEnds[0]?.outcome).toBe("landed");

    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run.client).toBe("antigravity");
      expect(run.tools).toEqual(CHECK_RUN_TOOLS);
      expect(run.conversation).toBeUndefined();
      expect(run.leaseKey).toBeUndefined();
      expect(run.waitForToolsListed).toBeTypeOf("function");
    }

    const totalDrawn = [...seenByRun.values()].flat();
    expect(new Set(totalDrawn).size).toBe(30);
    await mindClient.settled();
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    expect(view.health.supported).toBe(30);
    expect(view.health.unexamined.length + view.health.unchecked.length).toBe(0);
  });

  // protects=large Notes on ACP programs cap parallel check workers at MOST_RUNS (4); fails_when=65 sentences spawns fewer or more than 4 workers
  it("spawns 4 parallel workers (MOST_RUNS) for 65 sentences on antigravity", async () => {
    const seen: number[] = [];
    let active = 0;
    let releaseAll!: () => void;
    const allGate = new Promise<void>((resolve) => {
      releaseAll = resolve;
    });

    const { core, mindId, mindClient, runs, checkEnds } = await setupCheckNote(
      65,
      async (agent) => {
        active += 1;
        if (active >= 4) releaseAll();
        await Promise.race([allGate, new Promise((r) => setTimeout(r, 300))]);
        return runCheckWorker(agent, mindId, seen);
      },
      "antigravity",
      { verifiedAcpCheckClients: ["antigravity"] },
    );

    const start = await core.checkItem({ item: { kind: "note", mindId } });
    expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
    await expect.poll(() => checkEnds.length, { timeout: 20_000 }).toBe(1);
    expect(checkEnds[0]?.outcome).toBe("landed");
    expect(runs).toHaveLength(4);
    await mindClient.settled();
    const view = await noteCheckView(core, mindId);
    view.client.doc.destroy();
    expect(view.health.supported).toBe(65);
  });

  // protects=stopping a parallel ACP whole-Note Check aborts every worker signal cleanly; fails_when=any parallel worker is left un-aborted after Stop
  it("aborts all parallel ACP workers when Stop is pressed", async () => {
    const aborted: boolean[] = [];
    let startedCount = 0;
    let releaseTwo!: () => void;
    const twoStarted = new Promise<void>((resolve) => {
      releaseTwo = resolve;
    });

    const { core, mindId, checkEnds } = await setupCheckNote(
      30,
      async (_agent, request) => {
        startedCount += 1;
        if (startedCount >= 2) releaseTwo();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) {
            aborted.push(true);
            resolve();
            return;
          }
          request.signal.addEventListener(
            "abort",
            () => {
              aborted.push(true);
              resolve();
            },
            { once: true },
          );
        });
        return { kind: "failed", reason: "other" };
      },
      "antigravity",
      { verifiedAcpCheckClients: ["antigravity"] },
    );

    const start = await core.checkItem({ item: { kind: "note", mindId } });
    expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
    await twoStarted;
    core.stopOwnAiCheck(mindId);
    await expect.poll(() => checkEnds.length, { timeout: 10_000 }).toBe(1);
    expect(checkEnds[0]?.outcome).toBe("stopped");
    expect(aborted).toEqual([true, true]);
  });

  // protects=conversation Check on ACP keeps preloaded warm offer for <=15 sentences and routes >15 sentences through check_this_note into parallel workers; fails_when=short Notes lose preloaded offers or long Notes stay on a single preloaded turn
  it("keeps preloaded offer for <=15 sentences and delegates >15 sentences through check_this_note", async () => {
    // 1. Short Note (6 sentences): preloaded offer in conversation, no check_this_note instruction.
    const shortRun = await setupCheckNote(
      6,
      async (_agent, request) => {
        expect(request.prompt).toContain("<preloaded-check-data>");
        expect(request.prompt).not.toContain("call check_this_note");
        return { kind: "finished", reply: "Short check ok." };
      },
      "antigravity",
      { verifiedAcpCheckClients: ["antigravity"] },
    );
    await shortRun.core.askInNote({
      mindId: shortRun.mindId,
      pairingId: shortRun.pairingId,
      words: "Check this note against the documents.",
    });
    await expect.poll(() => shortRun.turnEnds.length, { timeout: 10_000 }).toBe(1);
    shortRun.throwIfCallbackFailed();
    expect(shortRun.turnEnds[0]?.state).toBe("landed");
    expect(shortRun.runs).toHaveLength(1);

    // 2. Long Note (30 sentences): skips preloading, instructs check_this_note, spawns 2 parallel workers.
    const seen: number[] = [];
    const longRun = await setupCheckNote(
      30,
      async (agent, request) => {
        if (request.conversation) {
          expect(request.prompt).not.toContain("<preloaded-check-data>");
          expect(request.prompt).toContain("call check_this_note");
          let res = structured<{ status?: string }>(
            await agent.callTool({ name: "check_this_note", arguments: {} }),
          );
          for (let i = 0; i < 40 && res.status === "running"; i += 1) {
            await new Promise((r) => setTimeout(r, 20));
            res = structured<{ status?: string }>(
              await agent.callTool({ name: "check_this_note", arguments: {} }),
            );
          }
          expect(res.status).toBe("checked");
          return { kind: "finished", reply: "Long check done." };
        }
        return runCheckWorker(agent, longRun.mindId, seen);
      },
      "antigravity",
      { verifiedAcpCheckClients: ["antigravity"] },
    );
    await longRun.core.askInNote({
      mindId: longRun.mindId,
      pairingId: longRun.pairingId,
      words: "Check this note against the documents.",
    });
    await expect.poll(() => longRun.turnEnds.length, { timeout: 15_000 }).toBe(1);
    longRun.throwIfCallbackFailed();
    expect(longRun.turnEnds[0]?.state).toBe("landed");
    const bgRuns = longRun.runs.filter((r) => !r.conversation);
    expect(bgRuns).toHaveLength(2);
    await longRun.mindClient.settled();
    const view = await noteCheckView(longRun.core, longRun.mindId);
    view.client.doc.destroy();
    expect(view.health.supported).toBe(30);
  });

  // protects=every program's sealed Check grant exposes exact CHECK_RUN_TOOLS on MCP tools/list so non-check tools like read_mind and propose_changes are never advertised (#4213); fails_when=any program's check grant omits allowedTools or advertises extra tools
  it("exposes exact CHECK_RUN_TOOLS on MCP tools/list for a check grant on every program", async () => {
    const allNamed = NOTE_CONVERSATION_CLIENTS.filter((c) => c !== "custom-acp");
    const checkClients = allNamed.filter(
      (c) => isSealedCheckClient(c) || isAcpCheckClient(c, allNamed),
    );
    expect(checkClients.length).toBeGreaterThanOrEqual(8);
    const expectedTools = [...CHECK_RUN_TOOLS].sort();

    for (const client of checkClients) {
      let listedNames: string[] = [];
      const setup = await setupCheckNote(
        2,
        async (agent) => {
          const listed = await agent.listTools();
          listedNames = listed.tools.map((t) => t.name).sort();
          return runCheckWorker(agent, setup.mindId, []);
        },
        client,
        { verifiedAcpCheckClients: allNamed },
      );
      try {
        const start = await setup.core.checkItem({ item: { kind: "note", mindId: setup.mindId } });
        expect(start, client).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
        await expect.poll(() => setup.checkEnds.length, { timeout: 15_000 }).toBe(1);
        setup.throwIfCallbackFailed();
        expect(setup.checkEnds[0]?.outcome, client).toBe("landed");
        expect(listedNames, `${client} tools/list`).toEqual(expectedTools);
        expect(listedNames, `${client} must not list read_mind`).not.toContain("read_mind");
        expect(listedNames, `${client} must not list propose_changes`).not.toContain(
          "propose_changes",
        );
      } finally {
        setup.mindClient.doc.destroy();
        setup.core.close();
      }
    }
  }, 60_000);

  // protects=every check_mind_yourself and report_check result in a sealed Antigravity Check stays within ANTIGRAVITY_RESULT_BOUND (under Antigravity's ~23.8 kB spill threshold) while still finishing all 30 sentences (#4213); fails_when=any sealed Check response exceeds resultBoundFor("antigravity") or sentences are dropped
  it("keeps every sealed Check response within ANTIGRAVITY_RESULT_BOUND on antigravity", async () => {
    const bound = resultBoundFor("antigravity");
    expect(bound).toEqual(ANTIGRAVITY_RESULT_BOUND);
    const seenSizes: { tool: string; jsonBytes: number; wireBytes: number; fits: boolean }[] = [];

    const setup = await setupCheckNote(
      30,
      async (agent) => {
        const firstRaw = await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: setup.mindId },
        });
        const first = structured<{
          task?: string;
          sentences?: AgentCheckSentence[];
          passages?: { text?: string }[];
        }>(firstRaw);
        seenSizes.push({
          tool: "check_mind_yourself",
          jsonBytes: Buffer.byteLength(JSON.stringify(first), "utf8"),
          wireBytes: Buffer.byteLength(JSON.stringify(firstRaw), "utf8"),
          fits: resultFits(first, bound),
        });
        let task = first.task ?? "";
        let sentences = first.sentences ?? [];
        let handle = extractFirstHandle(first.passages);
        while (sentences.length > 0 && task) {
          const reportedRaw = await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: setup.mindId,
              task,
              results: sentences.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: handle ? [handle] : [],
              })),
            },
          });
          const reported = structured<{
            task?: string;
            sentences?: AgentCheckSentence[];
            passages?: { text?: string }[];
          }>(reportedRaw);
          seenSizes.push({
            tool: "report_check",
            jsonBytes: Buffer.byteLength(JSON.stringify(reported), "utf8"),
            wireBytes: Buffer.byteLength(JSON.stringify(reportedRaw), "utf8"),
            fits: resultFits(reported, bound),
          });
          task = reported.task ?? "";
          sentences = reported.sentences ?? [];
          const nextHandle = extractFirstHandle(reported.passages);
          if (nextHandle) handle = nextHandle;
        }
        return { kind: "finished", reply: "Checked." };
      },
      "antigravity",
      { verbosePassages: true, verifiedAcpCheckClients: ["antigravity"] },
    );

    try {
      const start = await setup.core.checkItem({ item: { kind: "note", mindId: setup.mindId } });
      expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await expect.poll(() => setup.checkEnds.length, { timeout: 20_000 }).toBe(1);
      setup.throwIfCallbackFailed();
      expect(setup.checkEnds[0]?.outcome).toBe("landed");
      expect(seenSizes.length).toBeGreaterThanOrEqual(4);
      for (const entry of seenSizes) {
        expect(entry.fits, `${entry.tool} jsonBytes=${entry.jsonBytes}`).toBe(true);
        expect(entry.jsonBytes, `${entry.tool} jsonBytes`).toBeLessThanOrEqual(bound.bytes);
        expect(entry.wireBytes, `${entry.tool} wireBytes`).toBeLessThan(41_500);
      }
      await setup.mindClient.settled();
      const view = await noteCheckView(setup.core, setup.mindId);
      view.client.doc.destroy();
      expect(view.health.supported).toBe(30);
    } finally {
      setup.mindClient.doc.destroy();
      setup.core.close();
    }
  }, 60_000);

  // protects=unlisted ACP programs (including default VERIFIED_ACP_CHECK_CLIENTS = [], and gemini-cli/goose/kimi-code when only antigravity is verified) never get the sealed parallel Check path and stay on main's single-request conversation path (#4213, #4335); fails_when=an unlisted ACP program starts a background Check worker or receives check_this_note
  it("never gives the sealed parallel Check path to unlisted ACP programs", async () => {
    expect(VERIFIED_ACP_CHECK_CLIENTS).toEqual([]);

    const cases: {
      client: NoteConversationClientId;
      verified?: readonly NoteConversationClientId[];
    }[] = [
      { client: "antigravity" },
      { client: "gemini-cli", verified: ["antigravity"] },
      { client: "goose", verified: ["antigravity"] },
      { client: "kimi-code", verified: ["antigravity"] },
    ];

    for (const { client, verified } of cases) {
      expect(isAcpCheckClient(client, verified), `${client} must be unlisted`).toBe(false);
      expect(
        conversationToolsFor(client, verified),
        `${client} must omit check_this_note`,
      ).not.toContain("check_this_note");

      let sawPrompt = "";
      let listedInConversation: string[] = [];
      const setup = await setupCheckNote(
        30,
        async (agent, request) => {
          sawPrompt = request.prompt;
          listedInConversation = (await agent.listTools()).tools.map((t) => t.name);
          return { kind: "finished", reply: "Conversation check." };
        },
        client,
        verified ? { verifiedAcpCheckClients: verified } : {},
      );
      try {
        // Button Check must NOT spawn a sealed background worker for an unlisted ACP program:
        // checkWithOwnAi falls back to link and checkItem routes to main's conversation ask path.
        expect(await setup.core.checkWithOwnAi(setup.mindId), `${client} checkWithOwnAi`).toEqual({
          kind: "link",
        });
        const btn = await setup.core.checkItem({ item: { kind: "note", mindId: setup.mindId } });
        expect(btn, `${client} checkItem`).toEqual({ kind: "ask", targetId: setup.mindId });
        expect(setup.runs, `${client} background runs`).toHaveLength(0);

        // Conversation Check over 30 sentences must stay on main's single-request conversation path.
        await setup.core.askInNote({
          mindId: setup.mindId,
          pairingId: setup.pairingId,
          words: "Check this note against the documents.",
        });
        await expect.poll(() => setup.turnEnds.length, { timeout: 10_000 }).toBe(1);
        setup.throwIfCallbackFailed();
        expect(setup.runs, `${client} conversation runs`).toHaveLength(1);
        expect(setup.runs[0]?.conversation, `${client} must run in conversation`).toBeDefined();
        expect(sawPrompt, `${client} must not delegate to check_this_note`).not.toContain(
          "call check_this_note",
        );
        expect(listedInConversation, `${client} conversation tools`).not.toContain(
          "check_this_note",
        );
      } finally {
        setup.mindClient.doc.destroy();
        setup.core.close();
      }
    }
  }, 60_000);
});
