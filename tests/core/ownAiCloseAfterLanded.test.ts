/**
 * Forced-order core tests verifying that closing the core while an own-AI conversation request
 * with a landed change is still running never reads or writes the closed database and never
 * produces an unhandled rejection (#4392, #4431).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder } from "../helpers/documents";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  }>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const gate = () => {
  let reach = () => {};
  let release = () => {};
  const at = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const shut = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { at, shut, reached: () => reach(), open: () => release() };
};

const flushTurnSettlement = async () => {
  for (let i = 0; i < 12; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

interface LogEntry {
  level: "info" | "warn" | "error";
  msg: string;
  fields?: Record<string, unknown>;
}

async function setupCore(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    conversationFiles?: boolean;
    beforeCall?: (tool: string) => Promise<void> | void;
    onRunExited?: () => void;
  } = {},
) {
  await buildAgentShim();
  const logs: LogEntry[] = [];
  const conversationsDir = await createSourceFolder();
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        return await act(agent, request);
      } finally {
        await agent.close?.();
        options.onRunExited?.();
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: runner,
      ...(options.conversationFiles && {
        conversationFiles: true,
        conversationFilesStore: store,
      }),
      ...(options.beforeCall && { agents: { beforeCall: options.beforeCall } }),
      log: {
        info: (msg, fields) => {
          logs.push({ level: "info", msg, ...(fields && { fields }) });
        },
        warn: (msg, fields) => {
          logs.push({ level: "warn", msg, ...(fields && { fields }) });
        },
        error: (msg, fields) => {
          logs.push({ level: "error", msg, ...(fields && { fields }) });
        },
      },
    },
    { modelSetUp: false },
  );
  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    core.close();
  };
  onTestFinished(() => {
    closeOnce();
  });

  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });
  const mind = await core.createMind({ title: "Log", folderId: folder.id });
  return { core, mind, pairing, logs, closeOnce };
}

describe("Own-AI conversation closing after core.close()", () => {
  // protects=closing the core while a request with a landed propose_changes is still running never reads the closed database or throws an unhandled rejection, and logs one endedAfterClose line; fails_when=cancelInFlight or close or catch reads SQLite after core.close() and throws Error: database is not open
  it("ends a request with a landed change cleanly after core.close() with no DB read and one log line", async () => {
    const proposed = gate();
    const releaseQuit = gate();
    const runExited = gate();
    try {
      const env = await setupCore(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
          const read = (
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } })
          ).structuredContent as { version: string };
          const res = await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: read.version,
              changes: [{ paragraph: "¶0+", text: "Landed before core closed." }],
            },
          });
          expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
          proposed.reached();
          await releaseQuit.shut;
          return { kind: "failed", reason: "other" };
        },
        { onRunExited: () => runExited.reached() },
      );

      await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Write a line.",
      });
      await proposed.at;
      env.closeOnce();
      releaseQuit.open();
      await runExited.at;
      await flushTurnSettlement();

      expect(env.logs.filter((each) => each.msg === "agents.ownAiConversation.broke")).toEqual([]);
      expect(
        env.logs.filter((each) => each.msg === "agents.ownAiConversation.readingFailed"),
      ).toEqual([]);
      expect(
        env.logs.filter((each) => each.msg === "agents.ownAiConversation.endedAfterClose"),
      ).toHaveLength(1);
    } finally {
      releaseQuit.open();
    }
  });

  // protects=closing the core while a start_writing reply landing is held (switch on) never reads the closed database or throws an unhandled rejection; fails_when=cancelInFlight evaluates translate/uiLanguage against the closed DB or catch reads titleOf after core.close()
  it("ends an in-flight start_writing landing cleanly after core.close() (switch on)", async () => {
    const proposeEntered = gate();
    const releasePropose = gate();
    const runExited = gate();
    try {
      const env = await setupCore(
        async (agent, request) => {
          const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
          const startRes = await agent.callTool({
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          expect(startRes.isError ?? false, startRes.content?.[0]?.text).toBe(false);
          request.progress?.({ kind: "said", text: "Streamed paragraph before close." });
          return { kind: "finished", reply: "Streamed paragraph before close." };
        },
        {
          conversationFiles: true,
          beforeCall: async (tool) => {
            if (tool === "propose_changes") {
              proposeEntered.reached();
              await releasePropose.shut;
            }
          },
          onRunExited: () => runExited.reached(),
        },
      );

      await env.core.askInNote({
        mindId: env.mind.id,
        pairingId: env.pairing.id,
        words: "Write a line.",
      });
      await proposeEntered.at;
      env.closeOnce();
      releasePropose.open();
      await runExited.at;
      await flushTurnSettlement();

      expect(env.logs.filter((each) => each.msg === "agents.ownAiConversation.broke")).toEqual([]);
      expect(
        env.logs.filter((each) => each.msg === "agents.ownAiConversation.readingFailed"),
      ).toEqual([]);
      expect(
        env.logs.filter((each) => each.msg === "agents.ownAiConversation.endedAfterClose"),
      ).toHaveLength(1);
    } finally {
      releasePropose.open();
    }
  });

  // protects=when the request ends before core.close(), its final state and landed change are still recorded normally without endedAfterClose; fails_when=close guard skips recording turns while the core is still open
  it("still records the request's end normally when it finishes before core.close()", async () => {
    const env = await setupCore(async (agent, request) => {
      const mindId = request.prompt.match(/mindId:\s*([0-9a-f-]+)/)?.[1] ?? "";
      const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
        .structuredContent as { version: string };
      const res = await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: read.version,
          changes: [{ paragraph: "¶0+", text: "Recorded normally." }],
        },
      });
      expect(res.isError ?? false, res.content?.[0]?.text).toBe(false);
      return { kind: "finished", reply: "Added a line." };
    });

    const ended = new Promise<NoteTurnEvent>((resolve) => {
      const off = env.core.on("agents.noteTurn", (event) => {
        if (event.state !== "working") {
          off();
          resolve(event);
        }
      });
    });

    const start = await env.core.askInNote({
      mindId: env.mind.id,
      pairingId: env.pairing.id,
      words: "Write a line.",
    });
    if (start.kind !== "started") throw new Error(`Expected started, got ${start.kind}`);
    const end = await ended;
    expect(end.state).toBe("landed");
    expect(end.reply).toBe("Added a line.");

    const turns = await env.core.noteConversation(start.conversationId);
    expect(turns.at(-1)).toMatchObject({ outcome: "landed", reply: "Added a line." });
    expect(
      env.logs.filter((each) => each.msg === "agents.ownAiConversation.endedAfterClose"),
    ).toEqual([]);
  });
});
