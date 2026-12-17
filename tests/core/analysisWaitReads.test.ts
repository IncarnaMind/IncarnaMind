import { once } from "node:events";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AnalysisRuntime, OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { FAKE_PYTHON } from "../../src/core/analysis/fake";
import type { AgentLaunch } from "../../src/core/api";
import { handshakeLine } from "../../src/shared/agentSocket";
import { endedBefore, noAnalysisOutput } from "../../src/shared/analysis";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

async function connect(launch: AgentLaunch) {
  const socketPath = launch.env.INCARNAMIND_AGENT_SOCKET;
  const token = launch.env.INCARNAMIND_AGENT_TOKEN;
  if (!socketPath || !token) throw new Error("Missing test connection settings.");
  const socket = createConnection(socketPath);
  await once(socket, "connect");
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  let id = 0;
  const send = (message: object) => socket.write(`${JSON.stringify(message)}\n`);
  const request = async (method: string, params: object) => {
    const callId = ++id;
    send({ jsonrpc: "2.0", id: callId, method, params });
    for (;;) {
      const next = await lines.next();
      if (next.done) throw new Error("Test connection closed.");
      const message: unknown = JSON.parse(next.value);
      if (typeof message !== "object" || message === null || !("id" in message)) continue;
      if (message.id !== callId) continue;
      if ("error" in message) throw new Error("Test request failed.");
      return "result" in message ? message.result : undefined;
    }
  };
  socket.write(handshakeLine(token));
  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "0.0.0" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await request("tools/list", {});
  return {
    async run(documentId: string) {
      const result = await request("tools/call", {
        name: "run_analysis",
        arguments: {
          title: "Count",
          inputs: [
            { name: "sales", documentId },
            { name: "docs", library: "documents" },
          ],
          code: 'result("n", len(inputs["sales"]))',
        },
      });
      if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
        throw new Error("Analysis did not return a result.");
      }
      return result.structuredContent;
    },
    close() {
      socket.destroy();
    },
  };
}

type Outcome = "starting" | "busy" | "done" | "error" | "stopped";

function runtime(outcomes: readonly Outcome[]): AnalysisRuntime {
  let index = 0;
  return {
    languages: [FAKE_PYTHON],
    async run() {
      const outcome = outcomes[index++] ?? "done";
      if (outcome === "starting" || outcome === "busy") {
        return endedBefore({ kind: "unavailable", reason: outcome, detail: `Python ${outcome}.` });
      }
      if (outcome === "error") return endedBefore({ kind: "error", message: "Error", line: 1 });
      if (outcome === "stopped") return endedBefore({ kind: "stopped" });
      return { end: { kind: "done" }, output: noAnalysisOutput(), ms: 1 };
    },
    close() {},
  };
}

async function setup(outcomes: readonly Outcome[], caller: "note" | "connected" | "check") {
  const dataDir = await createTempDataFolder();
  let documentId = "";
  const ownAi: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = await connect(request.server);
      try {
        for (const _ of outcomes) await agent.run(documentId);
      } finally {
        agent.close();
      }
      return { kind: "finished", reply: caller === "check" ? "" : "Done." };
    },
  };
  const core = startCore(dataDir, {
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
    ownAi,
    analysisRuntime: runtime(outcomes),
  });
  onTestFinished(() => core.close());
  const offConsent = core.on(
    "consent.requested",
    (request) => void core.respondToConsent(request.requestId, true),
  );
  onTestFinished(offConsent);
  const source = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(source, "sales.csv", "Region,Revenue\nNorth,120\n"),
  ]);
  if (!doc) throw new Error("Document was not added.");
  documentId = doc.id;
  const folder = await core.createLibraryGroup({ name: "Sales", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Sales", folderId: folder.id });
  const editor = await connectToMind(core, mind.id);
  writeMind(editor, [note("North revenue was 120.")]);
  await editor.settled();
  return { core, doc, folder, mind, pairing, launch };
}

test.each([
  ["starting", ["starting"], false],
  ["busy", ["busy"], false],
  ["done", ["done"], true],
  ["busy then done", ["busy", "done"], true],
] as const)("Note request records reads for %s", async (_label, outcomes, shouldRead) => {
  const ctx = await setup(outcomes, "note");
  const ended = new Promise<void>((resolve) => {
    const off = ctx.core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") {
        off();
        resolve();
      }
    });
  });
  const start = await ctx.core.askInNote({
    mindId: ctx.mind.id,
    words: "Count the sales.",
    scope: { folderIds: [], tagIds: [], documentIds: [ctx.doc.id] },
  });
  if (start.kind !== "started") throw new Error("Request did not start.");
  await ended;
  const turns = await ctx.core.noteConversation(start.conversationId);
  const reading = turns[0]?.reading;
  const record = reading?.documents.find((item) => item.documentId === ctx.doc.id);
  expect(record?.state === "read" || record?.state === "partial").toBe(shouldRead);
  const calls = (await ctx.core.listAgentActivity(ctx.pairing.id))
    .filter((item) => item.tool === "run_analysis")
    .reverse();
  expect(calls.map((item) => item.documentIds)).toEqual(
    outcomes.map((outcome) => (outcome === "done" ? [ctx.doc.id] : [])),
  );
  if (!shouldRead) {
    const nextEnded = new Promise<void>((resolve) => {
      const off = ctx.core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          off();
          resolve();
        }
      });
    });
    const next = await ctx.core.askInNote({
      mindId: ctx.mind.id,
      conversationId: start.conversationId,
      words: "Count again.",
      scope: { folderIds: [], tagIds: [], documentIds: [ctx.doc.id] },
    });
    if (next.kind !== "started") throw new Error("The next request did not start.");
    await nextEnded;
    const saved = await ctx.core.noteConversation(start.conversationId);
    const nextReading = saved.at(-1)?.reading;
    expect(nextReading?.readEarlier ?? 0).toBe(0);
    expect(nextReading?.documents.find((item) => item.documentId === ctx.doc.id)?.state).toMatch(
      /read|partial/,
    );
  }
});

test.each(["starting", "busy", "done", "error", "stopped"] as const)(
  "connected AI records reads for %s",
  async (outcome) => {
    const ctx = await setup([outcome], "connected");
    const agent = await connect(ctx.launch);
    try {
      await agent.run(ctx.doc.id);
    } finally {
      agent.close();
    }
    const calls = (await ctx.core.listAgentActivity(ctx.pairing.id)).filter(
      (item) => item.tool === "run_analysis",
    );
    expect(calls[0]?.documentIds).toEqual(
      outcome === "starting" || outcome === "busy" ? [] : [ctx.doc.id],
    );
  },
);

test.each(["starting", "busy"] as const)(
  "an unscoped %s wait does not report a Document-reading activity",
  async (outcome) => {
    const ctx = await setup([outcome], "note");
    const ended = new Promise<void>((resolve) => {
      const off = ctx.core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          off();
          resolve();
        }
      });
    });
    const start = await ctx.core.askInNote({ mindId: ctx.mind.id, words: "Count the sales." });
    if (start.kind !== "started") throw new Error("Request did not start.");
    await ended;
    const turns = await ctx.core.noteConversation(start.conversationId);
    expect(turns[0]?.reading ?? null).toBeNull();
  },
);

test.each(["starting", "busy", "done"] as const)("Check records reads for %s", async (outcome) => {
  const ctx = await setup([outcome], "check");
  const start = await ctx.core.checkWithOwnAi(ctx.mind.id);
  expect(start.kind).toBe("started");
  const calls = await vi.waitFor(async () => {
    const calls = (await ctx.core.listAgentActivity(ctx.pairing.id)).filter(
      (item) => item.tool === "run_analysis",
    );
    expect(calls).toHaveLength(1);
    return calls;
  });
  expect(calls[0]?.documentIds).toEqual(outcome === "done" ? [ctx.doc.id] : []);
});
