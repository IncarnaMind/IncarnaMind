import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { AnalysisRuntime, OwnAiRunner } from "../../src/core/adapters";
import { FAKE_PYTHON } from "../../src/core/analysis/fake";
import type {  NoteTurnEvent } from "../../src/core/api";
import {
  type AnalysisJob,
  type AnalysisResult,
  endedBefore,
  noAnalysisOutput,
} from "../../src/shared/analysis";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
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
