/**
 * The program a Send would use is checked at the first character typed in a Note's box (#4392),
 * with conversation files off: the Send finds it checked or waits for the same check, and a failed
 * check says nothing until the Send, which reports it as it did before.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { createOwnAiPreflightCache } from "../../src/core/agents/ownAiPreflight";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { asOlderHostedConnection, buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ended } from "../helpers/conversationFilesCore";

type Warm = Parameters<OwnAiRunner["status"]>[1];

/** A program whose check main's runner would run: one probe shared by callers, only a pass kept. */
function programOf(script: { installed?: boolean; status?: OwnAiStatus } = {}) {
  const cache = createOwnAiPreflightCache<OwnAiClient>();
  const counts = { installed: 0, probes: 0, runs: 0, closedWarm: 0 };
  const warms: NonNullable<Warm>[] = [];
  const runLeases: (string | undefined)[] = [];
  let hold: Promise<void> | null = null;
  const lookup: { at: number; held: Promise<void> | null } = { at: 0, held: null };
  const runner: OwnAiRunner = {
    installed: async () => {
      counts.installed += 1;
      if (counts.installed === lookup.at) await lookup.held;
      return script.installed ?? true;
    },
    status: (each, warm) => {
      if (warm) warms.push(warm);
      return cache.checkStatus(each, async () => {
        counts.probes += 1;
        await hold;
        return { status: script.status ?? { kind: "ready" } };
      });
    },
    choosesModes: () => false,
    purge: async () => true,
    closeWarm: async () => {
      counts.closedWarm += 1;
    },
    async run(request) {
      counts.runs += 1;
      runLeases.push(request.leaseKey);
      request.started?.();
      return { kind: "finished", reply: "Ready." };
    },
  };
  const holdChecks = () => {
    const held = Promise.withResolvers<void>();
    hold = held.promise;
    return () => {
      hold = null;
      held.resolve();
    };
  };
  /** Holds the `at`-th executable lookup until the returned function is called. */
  const holdLookup = (at: number) => {
    const held = Promise.withResolvers<void>();
    Object.assign(lookup, { at, held: held.promise });
    return () => held.resolve();
  };
  return { runner, counts, warms, runLeases, holdChecks, holdLookup };
}

async function openCore(runner: OwnAiRunner, consent: boolean, dataDir?: string) {
  const opened = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner },
    { modelSetUp: false, ...(dataDir && { dataDir }) },
  );
  const asked = { consent: 0 };
  opened.core.on("consent.requested", (request) => {
    asked.consent += 1;
    void opened.core.respondToConsent(request.requestId, consent);
  });
  const events: NoteTurnEvent[] = [];
  opened.core.on("agents.noteTurn", (event) => events.push(event));
  return { ...opened, asked, events };
}

/**
 * The app reopened after a Send that asked for the consent (given unless `consent` is false), with
 * `script` the program now: what a first character typed after a restart finds.
 */
async function startProgram(
  client: OwnAiClient,
  script: {
    installed?: boolean;
    status?: OwnAiStatus;
    consent?: boolean;
    olderConsent?: "none" | "check-only";
  } = {},
) {
  await buildAgentShim();
  const consent = script.consent ?? true;
  const before = await openCore(programOf().runner, consent);
  await before.core.setAgentsEnabled(true);
  const { pairing } = await before.core.connectAgent({
    name: "Agent",
    client,
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  if (script.olderConsent) {
    asOlderHostedConnection(before.dataDir, pairing.id, script.olderConsent);
  }
  const mind = await before.core.createMind({ title: "Typed Note" });
  const first = await before.core.askInNote({ mindId: mind.id, words: "Hello?" });
  if (first.kind === "started") await ended(before.core, first, before.events);
  await before.core.closingFiles();
  before.core.close();

  const program = programOf(script);
  const { core, asked, events } = await openCore(program.runner, consent, before.dataDir);
  const ask = (mindId = mind.id) => core.askInNote({ mindId, words: "What changed?" });
  const land = async (start: NoteRequestStart) => (await ended(core, start, events)).state;
  return { core, pairing, mind, asked, events, ask, land, ...program };
}

const until = async (done: () => boolean) => {
  const deadline = Date.now() + 5_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const problemOf = (start: NoteRequestStart) =>
  start.kind === "problem" ? { problem: start.problem, versions: start.versions } : start.kind;

describe("the program checked at the first character typed (#4392)", { timeout: 60_000 }, () => {
  it("checks once while typing; a Send made after it checks nothing more", async () => {
    const env = await startProgram("codex");

    await env.core.typedInNote({ mindId: env.mind.id });
    expect(env.counts.probes).toBe(1);
    expect(env.events).toEqual([]);

    expect(await env.land(await env.ask())).toBe("landed");
    expect(env.counts.probes).toBe(1);
    expect(env.counts.runs).toBe(1);
  });

  it("a Send made while the typed check runs waits for that check: one check in all", async () => {
    const env = await startProgram("antigravity");
    const release = env.holdChecks();
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await until(() => env.counts.probes === 1);

    const sending = env.ask();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.counts.runs).toBe(0);
    release();

    expect(await env.land(await sending)).toBe("landed");
    await typing;
    expect(env.counts.probes).toBe(1);
  });

  it("two Notes typed into at once share one check", async () => {
    const env = await startProgram("codex");
    const other = await env.core.createMind({ title: "Second Note" });
    const release = env.holdChecks();

    const typing = Promise.all([
      env.core.typedInNote({ mindId: env.mind.id }),
      env.core.typedInNote({ mindId: other.id }),
    ]);
    await until(() => env.counts.probes === 1);
    release();
    await typing;

    expect(env.counts.probes).toBe(1);
    expect(await env.land(await env.ask(other.id))).toBe("landed");
    expect(env.counts.probes).toBe(1);
  });

  it("without the consent typing asks nothing and nothing of the program starts", async () => {
    const env = await startProgram("codex", { consent: false, olderConsent: "check-only" });

    await env.core.typedInNote({ mindId: env.mind.id });

    expect(env.asked.consent).toBe(0);
    expect(env.counts.probes).toBe(0);
    expect(env.warms).toEqual([]);
    expect(env.counts.runs).toBe(0);
  });

  it("a new connection made today checks while typing and sends without a second consent dialog", async () => {
    await buildAgentShim();
    const program = programOf();
    const opened = await openCore(program.runner, false);
    try {
      await opened.core.setAgentsEnabled(true);
      await opened.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const mind = await opened.core.createMind({ title: "Fresh Typed Note" });

      await opened.core.typedInNote({ mindId: mind.id });
      expect(opened.asked.consent).toBe(0);
      expect(program.counts.probes).toBe(1);

      const start = await opened.core.askInNote({ mindId: mind.id, words: "What changed?" });
      expect((await ended(opened.core, start, opened.events)).state).toBe("landed");
      expect(opened.asked.consent).toBe(0);
      expect(program.counts.runs).toBe(1);
    } finally {
      await opened.core.closingFiles();
      opened.core.close();
    }
  });

  it.each([
    ["too old", { status: { kind: "too-old", found: "0.9.0", lowest: "1.2.0" } as OwnAiStatus }],
    ["signed out", { status: { kind: "signed-out" } as OwnAiStatus }],
    ["missing", { installed: false }],
  ])(
    "%s: typing says nothing, and the Send shows what it shows without typing",
    async (_, script) => {
      const alone = await startProgram("codex", script);
      const expected = problemOf(await alone.ask());

      const typed = await startProgram("codex", script);
      await typed.core.typedInNote({ mindId: typed.mind.id });
      expect(typed.events).toEqual([]);
      expect(problemOf(await typed.ask())).toEqual(expected);
      expect(typed.counts.runs).toBe(0);
      expect(typed.counts.probes).toBe("installed" in script ? 0 : 2);
    },
  );

  it("the app closed during the check stops it and leaves nothing running", async () => {
    const env = await startProgram("opencode");
    const release = env.holdChecks();
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await until(() => env.counts.probes === 1);
    const [warm] = env.warms;
    expect(warm?.conversationKey).toBeTruthy();

    await env.core.closingFiles();
    env.core.close();
    release();
    await typing;

    expect(warm?.signal?.aborted).toBe(true);
    expect(env.counts.closedWarm).toBeGreaterThan(0);
    expect(env.counts.runs).toBe(0);
  });

  it("OpenCode's typed check starts the server for the conversation the Send then uses", async () => {
    const env = await startProgram("opencode");
    await env.core.typedInNote({ mindId: env.mind.id });
    const [typedWarm] = env.warms;

    const start = await env.ask();
    expect(await env.land(start)).toBe("landed");

    expect(start.kind === "started" && start.conversationId).toBe(typedWarm?.conversationKey);
    expect(new Set(env.warms.map((each) => each.leaseKey))).toEqual(new Set([typedWarm?.leaseKey]));
    expect(env.counts.probes).toBe(1);
  });

  const losses = [
    [
      "the consent taken back",
      (env: Awaited<ReturnType<typeof startProgram>>) =>
        env.core.revokeConsent("hosted-agents", `agent:${env.pairing.id}`),
    ],
    [
      "the Note moved out of the program's reach",
      async (env: Awaited<ReturnType<typeof startProgram>>) => {
        const away = await env.core.createLibraryGroup({ name: "Away", description: "" });
        await env.core.updateAgent(env.pairing.id, { folderIds: [away.id] });
      },
    ],
  ] as const;

  it.each(losses)(
    "%s during the executable lookup: nothing of the program starts",
    async (_, lose) => {
      const env = await startProgram("opencode");
      const release = env.holdLookup(2);
      const typing = env.core.typedInNote({ mindId: env.mind.id });
      await until(() => env.counts.installed === 2);

      await lose(env);
      release();
      await typing;

      expect(env.counts.probes).toBe(0);
      expect(env.warms).toEqual([]);
    },
  );

  it.each(losses)("%s during the handshake: the start ends then", async (_, lose) => {
    const env = await startProgram("opencode");
    const release = env.holdChecks();
    const typing = env.core.typedInNote({ mindId: env.mind.id });
    await until(() => env.counts.probes === 1);
    const [warm] = env.warms;
    expect(warm?.signal?.aborted).toBe(false);

    await lose(env);
    expect(warm?.signal?.aborted).toBe(true);
    release();
    await typing;
    expect(env.counts.runs).toBe(0);
  });

  describe("a program started by typing and never sent to", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const leaseAfter = async (idleMs: number, sentFirst: boolean) => {
      const env = await startProgram("opencode");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
      let started: string | undefined;
      if (sentFirst) {
        expect(await env.land(await env.ask())).toBe("landed");
        started = env.runLeases.at(-1);
      } else {
        await env.core.typedInNote({ mindId: env.mind.id });
        started = env.warms.at(-1)?.leaseKey;
      }
      vi.advanceTimersByTime(idleMs);
      expect(await env.land(await env.ask())).toBe("landed");
      return { started, used: env.runLeases.at(-1) };
    };

    it.each([
      ["typed and never sent", false],
      ["after a Send", true],
    ])("%s: lives 65 s idle, then a Send starts a new one", async (_, sentFirst) => {
      const alive = await leaseAfter(64_000, sentFirst);
      expect(alive.started).toBeTruthy();
      expect(alive.used).toBe(alive.started);

      const ended = await leaseAfter(66_000, sentFirst);
      expect(ended.started).toBeTruthy();
      expect(ended.used).toBeTruthy();
      expect(ended.used).not.toBe(ended.started);
    });
  });
});
