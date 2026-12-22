/**
 * The start of a request in a Note's conversation (#4213): a program that never sends anything
 * after the hand-off is ended as one that didn't answer, once, after one limit for the whole start;
 * a program that has sent anything at all is alive and runs on; Stop still stops the start.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { OwnAiRunRequest } from "../../src/core/agents/ownAiRunRequest";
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

async function setup(scripts: Script[], client: "codex" | "claude-code" = "codex") {
  const dataDir = await createTempDataFolder();
  const runs: OwnAiRunRequest[] = [];
  const runWaiters: { count: number; resolve(): void }[] = [];
  const runEntered = (count: number) =>
    runs.length >= count
      ? Promise.resolve()
      : new Promise<void>((resolve) => runWaiters.push({ count, resolve }));
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    purge: async () => true,
    run: async (request) => {
      runs.push(request);
      for (let i = runWaiters.length - 1; i >= 0; i -= 1) {
        const waiter = runWaiters[i];
        if (waiter && runs.length >= waiter.count) {
          runWaiters.splice(i, 1);
          waiter.resolve();
        }
      }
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
    name: client === "codex" ? "Codex" : "Claude Code",
    client,
    folderIds: [folder.id],
    propose: true,
  });
  await core.allowDataFlow("agents", `agent:${pairing.id}`);
  await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
  const ends = new Map<string, NoteTurnEvent>();
  const endWaiters = new Map<string, ((event: NoteTurnEvent) => void)[]>();
  core.on("agents.noteTurn", (event) => {
    if (event.state === "working") return;
    ends.set(event.turnId, event);
    const waiters = endWaiters.get(event.turnId);
    if (waiters) {
      endWaiters.delete(event.turnId);
      for (const resolve of waiters) resolve(event);
    }
  });
  const ended = (turnId: string): Promise<NoteTurnEvent> => {
    const existing = ends.get(turnId);
    if (existing) return Promise.resolve(existing);
    return new Promise<NoteTurnEvent>((resolve) => {
      const list = endWaiters.get(turnId) ?? [];
      list.push(resolve);
      endWaiters.set(turnId, list);
    });
  };
  return { core, runner, mindId: mind.id, pairingId: pairing.id, runs, runEntered, ends, ended };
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
      await env.runEntered(1);
      await vi.advanceTimersByTimeAsync(START_MS - 1_000);
      expect(env.ends.has(first.turnId)).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await env.ended(first.turnId)).toMatchObject({
        state: "failed",
        problem: "no-answer",
      });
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
    [
      "its answer to the start",
      (request: OwnAiRunRequest) => request.progress?.({ kind: "heard" }),
    ],
    [
      "a question to the User",
      (request: OwnAiRunRequest) =>
        void request.own
          ?.ask(
            { step: "q1", action: { kind: "command", value: "ls" }, suggested: [] },
            request.signal,
          )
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
      await env.runEntered(1);
      await vi.advanceTimersByTimeAsync(START_MS * 3);
      expect(env.ends.has(first.turnId)).toBe(false);
      finish.resolve();
      expect(await env.ended(first.turnId)).toMatchObject({ state: "landed", problem: null });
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
      await env.runEntered(1);
      await vi.advanceTimersByTimeAsync(1_000);
      await env.core.stopInNote(first.conversationId);
      await env.ended(first.turnId);
      await vi.advanceTimersByTimeAsync(START_MS);
      expect(env.ends.get(first.turnId)).toMatchObject({ state: "stopped", problem: null });
    } finally {
      env.core.close();
    }
  });

  // protects=a Stop pressed just before the start limit ends the request as stopped, however long the program then takes to close, and the follow-up held behind it still goes; fails_when=the start limit, still armed while the program closes, turns the stop into "didn't answer" and keeps the follow-up as never sent
  it("keeps a Stop pressed just before the limit a Stop, while the program closes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const closing = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const slowToClose: Script = async (request) => {
      await untilStopped(request);
      closing.resolve();
      await closed.promise;
      return { kind: "failed", reason: "other" };
    };
    const env = await setup([slowToClose, async () => ({ kind: "finished", reply: "Costs." })]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      const held = await started(env.core, {
        mindId: env.mindId,
        words: "And the costs?",
        conversationId: first.conversationId,
      });
      await env.runEntered(1);
      await vi.advanceTimersByTimeAsync(START_MS - 2);
      await env.core.stopInNote(first.conversationId);
      await closing.promise;
      // Advance well past START_MS while the stopped program is still closing.
      await vi.advanceTimersByTimeAsync(START_MS);
      closed.resolve();
      const [firstEnd, heldEnd] = await Promise.all([
        env.ended(first.turnId),
        env.ended(held.turnId),
      ]);
      expect(firstEnd).toMatchObject({ state: "stopped", problem: null });
      expect(heldEnd).toMatchObject({ state: "landed" });
    } finally {
      env.core.close();
    }
  });
});

describe("a request held behind one that is stopped (#4213)", () => {
  // protects=a follow-up held behind a request stopped while its program was being checked passes the same check every request passes before it begins: on a Codex below the supported version it never reaches the program and is kept as never sent with the versions; fails_when=the held follow-up starts a turn on a Codex that is too old
  it("checks the program again before a held follow-up begins", async () => {
    const checked = Promise.withResolvers<void>();
    let checks = 0;
    const env = await setup([], "claude-code");
    const runner = env.runner;
    runner.status = async () => {
      checks += 1;
      if (checks === 1) await checked.promise;
      return { kind: "too-old", found: "2.1.100", lowest: "2.1.248" };
    };
    try {
      const first = env.core.askInNote({ mindId: env.mindId, words: "Sum up the ferry plan" });
      await vi.waitFor(() => expect(checks).toBe(1));
      const conversationId = (await env.core.noteRunningTurns())[0]?.conversationId ?? "";
      const held = await started(env.core, {
        mindId: env.mindId,
        words: "And the costs?",
        conversationId,
      });
      expect(held.kind).toBe("sent");
      const stopping = env.core.stopInNote(conversationId);
      checked.resolve();
      await stopping;
      await first;
      await vi.waitFor(() => expect(env.ends.get(held.turnId)).toBeDefined());
      expect(env.ends.get(held.turnId)).toMatchObject({
        state: "failed",
        problem: "too-old",
        versions: { found: "2.1.100", lowest: "2.1.248" },
      });
      expect(env.runs).toHaveLength(0);
      const turns = await env.core.noteConversation(conversationId);
      expect(turns.map((each) => [each.request.slice(-14), each.outcome])).toEqual([
        ["the ferry plan", "stopped"],
        ["And the costs?", "unsent"],
      ]);
    } finally {
      env.core.close();
    }
  });
});

describe("a request queued behind a conversation that is deleted (#4213)", () => {
  // protects=deleting a conversation while a request runs in it and a follow-up is held behind it takes both away with it, and the Note's next request starts at once and lands; fails_when=the next request is told the Note is busy, or waits behind the deleted one
  it.each(["while its program is checked", "while it runs"])(
    "lets the Note's next request run, deleted %s",
    async (when) => {
      const checked = Promise.withResolvers<void>();
      const answers: Script = async () => ({
        kind: "finished",
        reply: "The plan adds two ferries.",
      });
      // Deleted while its program is checked, the first request never reaches the program.
      const env = await setup(when === "while it runs" ? [silent, answers] : [answers]);
      let checks = 0;
      env.runner.status = async () => {
        checks += 1;
        if (checks === 1 && when === "while its program is checked") await checked.promise;
        return { kind: "ready" };
      };
      try {
        const first = env.core.askInNote({ mindId: env.mindId, words: "Sum up the ferry plan" });
        await vi.waitFor(async () =>
          expect(
            when === "while it runs" ? env.runs : await env.core.noteRunningTurns(),
          ).toHaveLength(1),
        );
        const conversationId = (await env.core.noteRunningTurns())[0]?.conversationId ?? "";
        const held = await started(env.core, {
          mindId: env.mindId,
          words: "And the costs?",
          conversationId,
        });
        expect(held.kind).toBe("sent");
        const deleting = env.core.deleteNoteConversation(conversationId);
        checked.resolve();
        await deleting;
        await first;
        const next = await started(env.core, {
          mindId: env.mindId,
          words: "What does the plan cost?",
          conversationId: null,
        });
        expect(next.kind).toBe("started");
        await vi.waitFor(() => expect(env.ends.get(next.turnId)).toBeDefined());
        expect(env.ends.get(next.turnId)).toMatchObject({ state: "landed" });
        expect(await env.core.noteRunningTurns()).toEqual([]);
      } finally {
        env.core.close();
      }
    },
  );
});
