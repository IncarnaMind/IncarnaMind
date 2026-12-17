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
  const told: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => {
    told.push(event);
    if (event.state !== "working") ends.set(event.turnId, event);
  });
  return { core, mindId: mind.id, runs, ends, told, folderId: folder.id };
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
            userStopped = request.stops?.stopSignal.aborted;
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

describe("a Stop the User pressed, then the Note leaving reach (#4144)", () => {
  // protects=a Note leaving the program's reach while the User's Stop still lets its turn end stops the program at once; fails_when=the later stop is lost, and the program goes on in a Note it no longer reaches through the grace period
  it("tells the program to stop at once when its Note leaves reach during the User's Stop", async () => {
    const hard = Promise.withResolvers<boolean>();
    const env = await setup([
      async (request) => {
        await untilStopped(request);
        const stops = request.stops;
        if (!stops) throw new Error("no stops");
        hard.resolve(stops.hardStop.aborted);
        await new Promise<void>((resolve) =>
          stops.hardStop.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { kind: "failed", reason: "other" };
      },
    ]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await expect.poll(() => env.runs.length).toBe(1);
      await env.core.stopInNote(first.conversationId);
      expect(await hard.promise).toBe(false);
      expect(env.runs[0]?.stops?.stopSignal.aborted).toBe(true);
      const elsewhere = await env.core.createLibraryGroup({ name: "Kept", description: "" });
      await env.core.moveToFolder({ mindIds: [env.mindId], folderId: elsewhere.id });
      await expect.poll(() => env.runs[0]?.stops?.hardStop.aborted).toBe(true);
      await expect.poll(() => env.ends.get(first.turnId)?.state).toBeDefined();
    } finally {
      env.core.close();
    }
  });
});

describe("a message sent into a run that is stopped (#4144)", () => {
  // protects=a message Codex took while a Stop let its turn end is sent once, the turn before keeps what it wrote, and the window, showing Stopping, isn't told it is working; fails_when=the taken message goes to the program a second time in the next turn, the turn before loses its words, or the window shows the stopped conversation working again
  it("sends a message the program took during Stop once", async () => {
    const delivered = Promise.withResolvers<string>();
    const env = await setup([
      async (request) => {
        request.own?.meanwhile?.((id) => delivered.resolve(id));
        request.progress?.({ kind: "said", text: "The ferry runs twice a day." });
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
      const atStop = env.told.length;
      await expect.poll(() => env.ends.get(later.turnId)?.state).toBe("stopped");
      expect(
        env.told.slice(atStop).filter((each) => each.state === "working"),
        "told working after Stop",
      ).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(env.runs).toHaveLength(1);
      const turns = await env.core.noteConversation(first.conversationId);
      expect(turns.map((each) => [each.request.slice(-14), each.outcome])).toEqual([
        ["the ferry plan", "stopped"],
        ["And the costs?", "stopped"],
      ]);
      expect(turns[0]?.reply).toBe("The ferry runs twice a day.");
    } finally {
      env.core.close();
    }
  });
});

const heldKinds = [
  [
    "a Fix",
    {
      words: "",
      fixAsk: true,
      fix: {
        sentences: [
          {
            sentence: "The ferry carried 4,200 passengers in March.",
            verdict: "contradicted",
            checkId: "check-ferry",
            quote: "In March the ferry carried 2,400 passengers.",
          },
        ],
        language: "en",
      },
    },
  ],
  [
    "a composed request",
    {
      words: "",
      fixAsk: true,
      composed: {
        kind: "web-search",
        sentence: "The ferry carried 4,200 passengers in March.",
        language: "en",
      },
    },
  ],
] as const satisfies readonly (readonly [
  string,
  Omit<Parameters<Core["askInNote"]>[0], "mindId" | "conversationId">,
])[];

describe("a message held when its Note leaves the program's reach (#4144, #822)", () => {
  // protects=a Fix or composed request held behind a run whose Note leaves the program's reach is kept as Not sent with its own data, so Send sends the same request again once the Note is back in reach; fails_when=the held request is sent anyway, lost, or kept as typed words without its Fix or composed data
  it.each(heldKinds)("keeps %s as Not sent with its own data", async (_, held) => {
    const env = await setup([
      async (request) => {
        await untilStopped(request);
        return { kind: "failed", reason: "other" };
      },
    ]);
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "Sum up the ferry plan" });
      await expect.poll(() => env.runs.length).toBe(1);
      const kept = await env.core.askInNote({
        mindId: env.mindId,
        conversationId: first.conversationId,
        ...held,
      });
      if (kept.kind !== "sent") throw new Error(kept.kind);
      const elsewhere = await env.core.createLibraryGroup({ name: "Kept", description: "" });
      await env.core.moveToFolder({ mindIds: [env.mindId], folderId: elsewhere.id });
      await expect.poll(() => env.ends.get(first.turnId)?.state).toBe("failed");
      const turn = async () =>
        (await env.core.noteConversation(first.conversationId)).find(
          (each) => each.id === kept.turnId,
        );
      await expect.poll(async () => (await turn())?.outcome).toBe("unsent");
      const stored = await turn();
      expect(stored?.fix).toEqual("fix" in held ? held.fix : undefined);
      expect(stored?.composed).toEqual("composed" in held ? held.composed : undefined);
      expect(env.runs).toHaveLength(1);

      await env.core.moveToFolder({ mindIds: [env.mindId], folderId: env.folderId });
      const again = await started(env.core, {
        mindId: env.mindId,
        conversationId: first.conversationId,
        words: stored?.request ?? "",
        fixAsk: true,
        ...(stored?.fix && { fix: stored.fix }),
        ...(stored?.composed && { composed: stored.composed }),
      });
      await expect.poll(() => env.ends.get(again.turnId)?.state).toBe("landed");
      expect(env.runs).toHaveLength(2);
      expect(env.runs[1]?.prompt).toContain("4,200 passengers");
    } finally {
      env.core.close();
    }
  });
});
