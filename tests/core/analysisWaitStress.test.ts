/**
 * Stress tests for concurrent analysis waits across two conversations, a Note conversation, and
 * one connected external AI sharing one serialized `AnalysisRuntime` (#4213).
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { AnalysisRuntime, OwnAiRunner } from "../../src/core/adapters";
import { FAKE_PYTHON } from "../../src/core/analysis/fake";
import { toolRecord } from "../../src/core/answers/toolRecord";
import type { NoteStep, NoteTurnEvent } from "../../src/core/api";
import { createScrubber } from "../../src/main/crashScrubber";
import { createFileLogger, createLogFile, LOG_FILE, logsFolder } from "../../src/main/log";
import {
  type AnalysisJob,
  type AnalysisResult,
  endedBefore,
  noAnalysisOutput,
} from "../../src/shared/analysis";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { answerEnded, answerJudged, shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { scriptedModel, scriptedModels } from "../helpers/models";

beforeAll(async () => {
  await buildAgentShim();
});

const SALES_CSV = ["Region,Quarter,Revenue", "North,2026Q1,120", "South,2026Q1,80"].join("\n");

interface QueuedEntry {
  job: AnalysisJob;
  signal: AbortSignal;
  resolve: (result: AnalysisResult) => void;
}

/** Single-slot serialized runtime that queues concurrent callers and lets tests settle or abort them. */
function createQueuedRuntime() {
  const queue: QueuedEntry[] = [];
  const waiters: Array<() => void> = [];
  let closed = false;

  const notify = () => {
    for (const wake of waiters.splice(0)) wake();
  };

  const runtime: AnalysisRuntime = {
    languages: [FAKE_PYTHON],
    run(job, signal) {
      if (closed || signal.aborted) return Promise.resolve(endedBefore({ kind: "stopped" }));
      return new Promise<AnalysisResult>((resolve) => {
        const onAbort = () => {
          const at = queue.indexOf(entry);
          if (at >= 0) queue.splice(at, 1);
          resolve(endedBefore({ kind: "stopped" }));
        };
        const entry: QueuedEntry = {
          job,
          signal,
          resolve: (result) => {
            signal.removeEventListener("abort", onAbort);
            resolve(result);
          },
        };
        signal.addEventListener("abort", onAbort, { once: true });
        queue.push(entry);
        notify();
      });
    },
    close() {
      closed = true;
      for (const entry of queue.splice(0)) entry.resolve(endedBefore({ kind: "stopped" }));
    },
  };

  const waitForQueued = async (count: number, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (queue.length < count) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for ${count} queued analyses; only ${queue.length} arrived.`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, remaining);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };

  const settleMatching = (match: (job: AnalysisJob) => boolean, result: AnalysisResult) => {
    const index = queue.findIndex((entry) => match(entry.job));
    if (index < 0) throw new Error("No matching queued analysis found.");
    const [entry] = queue.splice(index, 1);
    entry?.resolve(result);
  };

  const doneResult = (value: number): AnalysisResult => ({
    end: { kind: "done" },
    output: {
      ...noAnalysisOutput(),
      results: [{ kind: "figure", name: "n", label: "Total", unit: "", value }],
    },
    ms: 20,
  });

  const busyResult = (): AnalysisResult =>
    endedBefore({
      kind: "unavailable",
      reason: "busy",
      detail: "Python was busy with other analyses.",
    });

  return { runtime, queue, waitForQueued, settleMatching, doneResult, busyResult };
}

type ToolCallResult = { id: string | null; report: string };

describe("Concurrent analysis waits across two conversations and one connected AI (#4213)", () => {
  // protects=ten analyses queued at once from two conversations, a Note conversation, and one connected AI settle cleanly: completed runs get sequential numbers/Run ids while busy waits omit Analysis numbers, record lines, and Run ids, never log outcome=failed, and persist pythonBusy across reload (#4213); fails_when=any busy wait counts as a failed Run, writes Analysis 0/record line, mints a Run id, or drops pythonBusy on reload
  it("queues ten analyses across two conversations, a Note conversation, and a connected AI", async () => {
    const queued = createQueuedRuntime();
    const dataDir = await createTempDataFolder();
    const logDir = logsFolder(dataDir);
    const logger = createFileLogger({
      file: createLogFile({ directory: logDir }),
      scrubber: createScrubber({ dataDir, homeDir: process.env.HOME ?? "" }),
    });

    const parallelAnswerModel = scriptedModel((call) => {
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searches.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "revenue" } }] };
      }
      if (call.results.some((r) => r.tool === "run_analysis")) {
        return { text: "Finished checking revenue." };
      }
      const passages = searches.flatMap((each) => shownPassages(each.text));
      const sales = passages.find((p) => p.document.startsWith("sales"));
      if (!sales) throw new Error("sales.csv passage was not shown.");
      const isConv1 = call.prompt.includes("Conversation One");
      const count = isConv1 ? 4 : 3;
      const prefix = isConv1 ? "conv1" : "conv2";
      return {
        calls: Array.from({ length: count }, (_, i) => ({
          tool: "run_analysis",
          input: {
            title: `${prefix} run ${i + 1}`,
            inputs: [{ name: "sales", passage: sales.id }],
            code: `# ${prefix}-${i + 1}\nresult("n", ${i + 1})`,
          },
        })),
      };
    });

    let noteToolResult: ToolCallResult | undefined;
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const res = (await agent.callTool({
          name: "run_analysis",
          arguments: {
            title: "Note check figures",
            inputs: [{ name: "docs", library: "documents" }],
            code: '# note-1\nresult("n", len(inputs["docs"]))',
          },
        })) as { structuredContent?: ToolCallResult };
        noteToolResult = res.structuredContent;
        return { kind: "finished", reply: "Python was busy with other analyses." };
      },
    };

    const agents = await agentsAdapter(dataDir);
    const core = startCore(dataDir, {
      agents,
      createChatModel: scriptedModels(parallelAnswerModel).createChatModel,
      ownAi,
      log: logger,
      analysisRuntime: queued.runtime,
    });
    onTestFinished(() => core.close());
    const savedChat = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    if (savedChat.service) await core.allowDataFlow("chat", savedChat.service.id);
    const offConsent = core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    onTestFinished(() => offConsent());

    const sources = await createSourceFolder();
    const csvPath = await writeSourceFile(sources, "sales.csv", SALES_CSV);
    const [doc] = await addAndProcess(core, [csvPath]);
    if (!doc) throw new Error("Document was not added.");
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);

    const notePairing = await core.connectAgent({
      name: "antigravity",
      client: "antigravity",
      folderIds: [folder.id],
      propose: true,
    });
    const external = await core.connectAgent({
      name: "External AI",
      client: "claude-desktop",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Harbour note", folderId: folder.id });
    const editor = await connectToMind(core, mind.id);
    writeMind(editor, [note("North revenue was 120.")]);
    await editor.settled();

    let settleNote: ((ev: NoteTurnEvent) => void) | null = null;
    const noteEnded = new Promise<NoteTurnEvent>((resolve) => {
      settleNote = resolve;
    });
    const offTurn = core.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") settleNote?.(ev);
    });
    onTestFinished(() => offTurn());

    // Two concurrent clients of the connected external AI (2 calls) + Note conv (1 call) + Answer convs (4 + 3 calls) = 10 queued at once.
    const extClient1 = await connectLegacyAgent(external.launch);
    const extClient2 = await connectLegacyAgent(external.launch);

    const ask1 = await core.askInConversation({
      text: "Conversation One revenue breakdown",
      analyse: true,
    });
    const ask2 = await core.askInConversation({
      text: "Conversation Two revenue breakdown",
      analyse: true,
    });
    if (!ask1.asked || !ask2.asked) {
      throw new Error("Both assistant conversations must start.");
    }
    const noteStart = await core.askInNote({
      mindId: mind.id,
      pairingId: notePairing.pairing.id,
      conversationId: null,
      words: "Count documents.",
    });
    if (noteStart.kind !== "started") throw new Error("Note conversation did not start.");

    const extCall1 = extClient1.callTool({
      name: "run_analysis",
      arguments: {
        title: "External run 1",
        inputs: [{ name: "docs", library: "documents" }],
        code: '# ext-1\nresult("n", 101)',
      },
    }) as Promise<{ structuredContent?: ToolCallResult }>;
    const extCall2 = extClient2.callTool({
      name: "run_analysis",
      arguments: {
        title: "External run 2",
        inputs: [{ name: "docs", library: "documents" }],
        code: '# ext-2\nresult("n", 102)',
      },
    }) as Promise<{ structuredContent?: ToolCallResult }>;

    await queued.waitForQueued(10);
    expect(queued.queue).toHaveLength(10);

    // 6 succeed (conv1 1..3, conv2 1..2, ext-1) and 4 hit busy (conv1-4, conv2-3, note-1, ext-2).
    queued.settleMatching((j) => j.code.includes("# conv1-1"), queued.doneResult(11));
    queued.settleMatching((j) => j.code.includes("# conv1-2"), queued.doneResult(12));
    queued.settleMatching((j) => j.code.includes("# conv1-3"), queued.doneResult(13));
    queued.settleMatching((j) => j.code.includes("# conv2-1"), queued.doneResult(21));
    queued.settleMatching((j) => j.code.includes("# conv2-2"), queued.doneResult(22));
    queued.settleMatching((j) => j.code.includes("# ext-1"), queued.doneResult(101));
    queued.settleMatching((j) => j.code.includes("# conv1-4"), queued.busyResult());
    queued.settleMatching((j) => j.code.includes("# conv2-3"), queued.busyResult());
    queued.settleMatching((j) => j.code.includes("# note-1"), queued.busyResult());
    queued.settleMatching((j) => j.code.includes("# ext-2"), queued.busyResult());

    const [ended1, ended2, landedNote, extRes1, extRes2] = await Promise.all([
      answerEnded(core, ask1.answerId).then(() =>
        answerJudged(core, ask1.conversation.id, ask1.answerId),
      ),
      answerEnded(core, ask2.answerId).then(() =>
        answerJudged(core, ask2.conversation.id, ask2.answerId),
      ),
      noteEnded,
      extCall1,
      extCall2,
    ]);

    // Answer Conv 1: 3 numbered Analyses + 1 unnumbered busy call omitted from toolRecord.
    expect(ended1.analyses.map((a) => a.number)).toEqual([1, 2, 3]);
    const busy1 = ended1.toolCalls.filter((c) => c.analysis?.reason === "busy");
    expect(busy1).toHaveLength(1);
    expect(busy1[0]?.analysis?.number).toBeUndefined();
    expect(toolRecord(busy1, () => null)).toBe("");
    expect(toolRecord(ended1.toolCalls, () => null)).not.toContain("Analysis 0");

    // Answer Conv 2: 2 numbered Analyses + 1 unnumbered busy call omitted from toolRecord.
    expect(ended2.analyses.map((a) => a.number)).toEqual([1, 2]);
    const busy2 = ended2.toolCalls.filter((c) => c.analysis?.reason === "busy");
    expect(busy2).toHaveLength(1);
    expect(busy2[0]?.analysis?.number).toBeUndefined();
    expect(toolRecord(busy2, () => null)).toBe("");

    // Connected external AI: ext-1 got a Run id; ext-2 got id:null, busy text, and no Run prefix.
    expect(extRes1.structuredContent?.id).toBeTruthy();
    expect(extRes1.structuredContent?.report).toMatch(/^Run /);
    expect(extRes2.structuredContent?.id).toBeNull();
    expect(extRes2.structuredContent?.report).toContain("Python was busy with other analyses");
    expect(extRes2.structuredContent?.report).not.toMatch(/^Run /);

    // Note conversation: id:null, pythonBusy:true persisted across reload, outcome=ok (not failed).
    expect(noteToolResult?.id).toBeNull();
    expect(noteToolResult?.report).toContain("Python was busy with other analyses");
    expect(noteToolResult?.report).not.toMatch(/^Run /);
    const noteStep = landedNote.steps.find(
      (s): s is Extract<NoteStep, { kind: "call" }> =>
        s.kind === "call" && s.tool === "run_analysis",
    );
    expect(noteStep).toMatchObject({ kind: "call", tool: "run_analysis", pythonBusy: true });
    expect(noteStep?.done).toBeUndefined();

    const reloaded = await core.noteConversation(noteStart.conversationId);
    const savedStep = reloaded[0]?.steps?.find(
      (s): s is Extract<NoteStep, { kind: "call" }> =>
        s.kind === "call" && s.tool === "run_analysis",
    );
    expect(savedStep).toMatchObject({ kind: "call", tool: "run_analysis", pythonBusy: true });
    expect(savedStep?.done).toBeUndefined();

    const logText = await readFile(join(logDir, LOG_FILE), "utf8").catch(() => "");
    const analysisLog = logText
      .split("\n")
      .find((line) => line.includes(noteStart.turnId) && line.includes("name=run_analysis"));
    expect(analysisLog).toContain("outcome=ok");
    expect(analysisLog).not.toContain("outcome=failed");
  });

  // protects=stopping a Note conversation while its run_analysis call is waiting in the shared queue aborts that wait cleanly without disturbing another running analysis (#4213); fails_when=Stop hangs or cancels the sibling analysis
  it("stops a waiting Note conversation without disturbing another running analysis", async () => {
    const queued = createQueuedRuntime();
    const dataDir = await createTempDataFolder();
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          await agent.callTool({
            name: "run_analysis",
            arguments: {
              title: "Waiting note run",
              inputs: [{ name: "docs", library: "documents" }],
              code: '# note-wait\nresult("n", 1)',
            },
          });
        } catch {
          // Expected when Stop aborts the conversation mid-tool call.
        }
        return { kind: "finished", reply: request.signal.aborted ? "" : "Done." };
      },
    };

    const agents = await agentsAdapter(dataDir);
    const core = startCore(dataDir, {
      agents,
      createChatModel: scriptedModels(scriptedModel(() => ({ text: "Unused." }))).createChatModel,
      ownAi,
      analysisRuntime: queued.runtime,
    });
    onTestFinished(() => core.close());
    const offConsent = core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    onTestFinished(() => offConsent());

    const sources = await createSourceFolder();
    const csvPath = await writeSourceFile(sources, "sales.csv", SALES_CSV);
    const [doc] = await addAndProcess(core, [csvPath]);
    if (!doc) throw new Error("Document was not added.");
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.assignDocumentGroup(doc.id, folder.id);
    await core.setAgentsEnabled(true);

    const notePairing = await core.connectAgent({
      name: "antigravity",
      client: "antigravity",
      folderIds: [folder.id],
      propose: true,
    });
    const external = await core.connectAgent({
      name: "External AI",
      client: "claude-desktop",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await core.createMind({ title: "Harbour note", folderId: folder.id });
    const editor = await connectToMind(core, mind.id);
    writeMind(editor, [note("North revenue was 120.")]);
    await editor.settled();

    let settleNote: ((ev: NoteTurnEvent) => void) | null = null;
    const noteEnded = new Promise<NoteTurnEvent>((resolve) => {
      settleNote = resolve;
    });
    const offTurn = core.on("agents.noteTurn", (ev) => {
      if (ev.state !== "working") settleNote?.(ev);
    });
    onTestFinished(() => offTurn());

    const extClient = await connectLegacyAgent(external.launch);
    const extCall = extClient.callTool({
      name: "run_analysis",
      arguments: {
        title: "Running external analysis",
        inputs: [{ name: "docs", library: "documents" }],
        code: '# ext-running\nresult("n", 77)',
      },
    }) as Promise<{ structuredContent?: ToolCallResult }>;

    const noteStart = await core.askInNote({
      mindId: mind.id,
      pairingId: notePairing.pairing.id,
      conversationId: null,
      words: "Run figures.",
    });
    if (noteStart.kind !== "started") throw new Error("Note conversation did not start.");

    await queued.waitForQueued(2);
    await core.stopInNote(noteStart.conversationId);
    const stoppedNote = await noteEnded;
    expect(stoppedNote.state).toBe("stopped");

    // The sibling external analysis is still queued/running and completes cleanly.
    queued.settleMatching((j) => j.code.includes("# ext-running"), queued.doneResult(77));
    const extRes = await extCall;
    expect(extRes.structuredContent?.id).toBeTruthy();
    expect(extRes.structuredContent?.report).toContain("77");
  });
});
