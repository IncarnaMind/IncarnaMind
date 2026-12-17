/**
 * What becomes of a message in a Note's conversation that is held, stopped or not sent (#4144,
 * #822): each is sent once, or kept as not sent with a way to send the same thing again.
 */
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { OwnAiRunRequest } from "../../src/core/agents/ownAiRunRequest";
import type { NoteTurnEvent } from "../../src/core/api";
import { createTempDataFolder, startCore } from "../helpers/core";

type Script = (request: OwnAiRunRequest) => Promise<Awaited<ReturnType<OwnAiRunner["run"]>>>;

const untilStopped = (request: OwnAiRunRequest) =>
  new Promise<void>((resolve) => {
    if (request.signal.aborted) resolve();
    request.signal.addEventListener("abort", () => resolve(), { once: true });
  });

const answered: Script = async () => ({ kind: "finished", reply: "Done." });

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
      return (scripts[runs.length - 1] ?? answered)(request);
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
  return { core, mindId: mind.id, runs, ends };
}

async function started(core: Core, input: Parameters<Core["askInNote"]>[0]) {
  const start = await core.askInNote(input);
  if (start.kind !== "started" && start.kind !== "sent") throw new Error(start.kind);
  return start;
}

describe("how a run is stopped (#4144)", () => {
  // protects=only the User's own Stop is told to the program as theirs, which may end its turn gracefully; a run whose Note leaves the program's reach is stopped without it, at once; fails_when=the program can't tell the User's Stop from losing the Note, and takes the graceful stop for both
  it.each([
    ["the User presses Stop", true],
    ["its Note leaves the program's reach", false],
  ] as const)("tells the program whether the User stopped it, when %s", async (_, byUser) => {
    let userStopped: boolean | undefined;
    const env = await setup([
      async (request) => {
        request.signal.addEventListener(
          "abort",
          () => {
            userStopped = request.userStop?.aborted;
          },
          { once: true },
        );
        await untilStopped(request);
        return { kind: "failed", reason: "other" };
      },
    ]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await expect.poll(() => env.runs.length).toBe(1);
      if (byUser) await env.core.stopInNote(first.conversationId);
      else {
        const elsewhere = await env.core.createLibraryGroup({ name: "Kept", description: "" });
        await env.core.moveToFolder({ mindIds: [env.mindId], folderId: elsewhere.id });
      }
      await expect
        .poll(() => env.ends.get(first.turnId)?.state)
        .toBe(byUser ? "stopped" : "failed");
      expect(userStopped).toBe(byUser);
    } finally {
      env.core.close();
    }
  });
});

describe("a message sent into a run that is stopped (#4144)", () => {
  // protects=a message Codex took while a Stop let its turn end is sent once: it isn't handed on to the next run; fails_when=the taken message goes to the program a second time in the next turn
  it("sends a message the program took during Stop once", async () => {
    const delivered = Promise.withResolvers<string>();
    const env = await setup([
      async (request) => {
        request.own?.meanwhile?.((id) => delivered.resolve(id));
        await untilStopped(request);
        request.progress?.({ kind: "taken", id: await delivered.promise });
        return { kind: "failed", reason: "other" };
      },
    ]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await expect.poll(() => env.runs.length).toBe(1);
      const later = await started(env.core, {
        mindId: env.mindId,
        words: "And the costs?",
        conversationId: first.conversationId,
      });
      await env.core.sendNowInNote(first.conversationId, later.turnId);
      await delivered.promise;
      await env.core.stopInNote(first.conversationId);
      await expect.poll(() => env.ends.get(later.turnId)?.state).toBe("stopped");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(env.runs).toHaveLength(1);
      const turns = await env.core.noteConversation(first.conversationId);
      expect(turns.map((each) => [each.request.slice(-14), each.outcome])).toEqual([
        ["the ferry plan", "stopped"],
        ["And the costs?", "stopped"],
      ]);
    } finally {
      env.core.close();
    }
  });
});
