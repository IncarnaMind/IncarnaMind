/**
 * The start of a request in a Note's conversation (#4213): a program that never sends anything
 * after the hand-off is ended as one that didn't answer, once, after one limit for the whole start;
 * a program that has sent anything at all is alive and runs on; Stop still stops the start.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunRequest, OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { START_MS } from "../../src/core/agents/startLimit";
import type { NoteTurnEvent } from "../../src/core/api";
import { createTempDataFolder, startCore } from "../helpers/core";

type Script = (request: OwnAiRunRequest) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>;

const untilStopped = (request: OwnAiRunRequest) =>
  new Promise<void>((resolve) => {
    if (request.signal.aborted) resolve();
    request.signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** A program that never answers its start, as a Codex hung at its first reply. */
const silent: Script = async (request) => {
  await untilStopped(request);
  return { kind: "failed", reason: "other" };
};

async function setup(scripts: Script[]) {
  const dataDir = await createTempDataFolder();
  const runs: OwnAiRunRequest[] = [];
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    run: async (request) => {
      runs.push(request);
      const script = scripts[runs.length - 1] ?? silent;
      return script(request);
    },
  };
  const core = startCore(dataDir, {
    ownAi: runner,
    agents: {
      socketPath: agentSocketPath(dataDir),
      launcher: { command: process.execPath, args: [] },
      version: "0.0.0-test",
    },
  });
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  const mind = await core.createMind({ title: "Harbour notes", folderId: folder.id });
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Codex",
    client: "codex",
    folderIds: [folder.id],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
  const ends = new Map<string, NoteTurnEvent>();
  core.on("agents.noteTurn", (event) => {
    if (event.state !== "working") ends.set(event.turnId, event);
  });
  return { core, mindId: mind.id, pairingId: pairing.id, runs, ends };
}

async function started(core: Core, input: Parameters<Core["askInNote"]>[0]) {
  const start = await core.askInNote(input);
  if (start.kind !== "started" && start.kind !== "sent") throw new Error(start.kind);
  return start;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the start of a request in a Note's conversation (#4213)", () => {
  // protects=a program that sends nothing after the hand-off is ended once the start limit passes, with the words for a program that didn't answer and Try again, and what was held behind it is kept as never sent; fails_when=it stays "working" until the three-minute stall, or a later wait adds its own limit after the first
  it("ends a program that never answers its start, as one that didn't answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const env = await setup([silent]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      const held = await started(env.core, {
        mindId: env.mindId,
        words: "And the costs?",
        conversationId: first.conversationId,
      });
      expect(held.kind).toBe("sent");
      await vi.advanceTimersByTimeAsync(START_MS - 1_000);
      expect(env.ends.has(first.turnId)).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(env.ends.get(first.turnId)).toBeDefined());
      expect(env.ends.get(first.turnId)).toMatchObject({ state: "failed", problem: "no-answer" });
      expect(env.runs).toHaveLength(1);
      const turns = await env.core.noteConversation(first.conversationId);
      expect(turns.map((each) => [each.request.slice(-14), each.outcome])).toEqual([
        ["the ferry plan", "failed"],
        ["And the costs?", "unsent"],
      ]);
    } finally {
      env.core.close();
    }
  });

  // protects=a program that has sent anything at all (its answer to the start of the connection, a question to the User, a call) is alive and is never ended by the start limit, however long it then takes; fails_when=a slow but living program is cut at the start limit
  it.each([
    ["its answer to the start", (request: OwnAiRunRequest) => request.progress?.({ kind: "heard" })],
    [
      "a question to the User",
      (request: OwnAiRunRequest) =>
        void request.own
          ?.ask({ step: "q1", action: { kind: "command", value: "ls" }, suggested: [] }, request.signal)
          .catch(() => undefined),
    ],
  ])("lets a program that sent %s run past the start limit", async (_what, sign) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const finish = Promise.withResolvers<void>();
    const env = await setup([
      async (request) => {
        sign(request);
        await Promise.race([finish.promise, untilStopped(request)]);
        return { kind: "finished", reply: "The plan adds two ferries." };
      },
    ]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await vi.advanceTimersByTimeAsync(START_MS * 3);
      expect(env.ends.has(first.turnId)).toBe(false);
      finish.resolve();
      await vi.waitFor(() => expect(env.ends.get(first.turnId)).toBeDefined());
      expect(env.ends.get(first.turnId)).toMatchObject({ state: "landed", problem: null });
    } finally {
      env.core.close();
    }
  });

  // protects=Stop during a start that has not answered stops it as the User asked, and the limit never fires after; fails_when=Stop waits for the limit, or the stopped request is later told as one that didn't answer
  it("stops a silent start when the User presses Stop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const env = await setup([silent]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await vi.advanceTimersByTimeAsync(1_000);
      await env.core.stopInNote(first.conversationId);
      await vi.waitFor(() => expect(env.ends.get(first.turnId)).toBeDefined());
      await vi.advanceTimersByTimeAsync(START_MS);
      expect(env.ends.get(first.turnId)).toMatchObject({ state: "stopped", problem: null });
    } finally {
      env.core.close();
    }
  });
});
