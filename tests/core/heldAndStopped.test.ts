/**
 * What becomes of a message in a Note's conversation that is held, stopped or not sent (#4144,
 * #822): each is sent once, or kept as not sent with a way to send the same thing again.
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import type { OwnAiRunRequest } from "../../src/core/agents/ownAiRunRequest";
import type { NoteTurnEvent } from "../../src/core/api";
import { resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";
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

type WarmStopScenario =
  | "echo-first"
  | "answer-first"
  | "cancelled"
  | "two-echo-first"
  | "two-answer-first"
  | "exit-before-answer"
  | "grace-timeout"
  | "no-followup";

interface WarmStopEvent {
  event: string;
  pid: number;
  text?: string;
}

describe("warm Claude Code follow-ups during graceful Stop (#4144)", () => {
  const tempRoots: string[] = [];

  afterEach(async () => {
    resetProcesses();
    for (const dir of tempRoots.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function startWarmClaudeEnv(scenario: WarmStopScenario, stopGraceMs = 2_000) {
    resetProcesses();
    const root = await mkdtemp(join(tmpdir(), "incarnamind-held-stop-"));
    tempRoots.push(root);
    const bin = join(root, "bin");
    const conversations = join(root, "conversations");
    const logFile = join(root, "events.jsonl");
    await mkdir(bin, { recursive: true });
    await writeFile(logFile, "");

    const script = join(root, "fake-claude.mjs");
    await writeFile(
      script,
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const SCENARIO = ${JSON.stringify(scenario)};
      const log = (obj) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ pid: process.pid, ...obj }) + "\\n");
      if (process.argv.includes("--version")) {
        console.log("2.1.332 (Claude Code)");
        process.exit(0);
      }
      if (process.argv[2] === "auth" && process.argv[3] === "status") {
        console.log(JSON.stringify({ loggedIn: true }));
        process.exit(0);
      }
      if (process.argv[2] === "purge") {
        process.exit(0);
      }
      log({ event: "spawn" });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let heldFirst = false;
      const pendingFollowups = [];
      let interruptedOnce = false;
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.type === "control_request") {
          const subtype = msg.request?.subtype;
          if (subtype === "initialize") {
            send({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: msg.request_id,
                response: {
                  hooks_applied: true,
                  hook_on_failure_supported: true,
                  current_permission_mode: "default",
                  capabilities: ["interrupt_cancel_queued_v1"],
                  models: [{ value: "claude-sonnet-5-5", displayName: "Sonnet" }],
                },
              },
            });
            send({ type: "system", subtype: "init", session_id: "sid-warm-stop", permissionMode: "default" });
          } else if (subtype === "get_settings") {
            send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: { effective: {} } } });
          } else if (subtype === "interrupt") {
            interruptedOnce = true;
            const answer = (cancelled) =>
              send({
                type: "control_response",
                response: {
                  subtype: "success",
                  request_id: msg.request_id,
                  response: { cancelled, still_queued: [] },
                },
              });
            const failResult = () =>
              send({ type: "result", subtype: "error_during_execution", is_error: true, result: "" });
            if (SCENARIO === "exit-before-answer") {
              process.exit(0);
            } else if (SCENARIO === "grace-timeout") {
              return;
            } else if (SCENARIO === "no-followup") {
              answer([]);
              failResult();
            } else if (SCENARIO === "cancelled") {
              pendingFollowups.length = 0;
              answer(["q-1"]);
              failResult();
            } else if (SCENARIO === "echo-first") {
              const first = pendingFollowups.shift();
              failResult();
              if (first) {
                send({ type: "user", isReplay: true, message: first.message });
                failResult();
              }
              answer([]);
            } else if (SCENARIO === "answer-first") {
              const first = pendingFollowups.shift();
              answer([]);
              failResult();
              if (first) {
                send({ type: "user", isReplay: true, message: first.message });
                failResult();
              }
            } else if (SCENARIO === "two-echo-first") {
              const first = pendingFollowups.shift();
              pendingFollowups.length = 0;
              failResult();
              if (first) {
                send({ type: "user", isReplay: true, message: first.message });
                failResult();
              }
              answer(["q-2"]);
            } else if (SCENARIO === "two-answer-first") {
              const first = pendingFollowups.shift();
              pendingFollowups.length = 0;
              answer(["q-2"]);
              failResult();
              if (first) {
                send({ type: "user", isReplay: true, message: first.message });
                failResult();
              }
            }
          } else {
            send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id, response: {} } });
          }
          return;
        }
        if (msg.type === "user") {
          const text = msg.message?.content ?? "";
          log({ event: "prompt", text });
          if (text.includes("FIRST_HOLD") && !heldFirst) {
            heldFirst = true;
            send({ type: "user", isReplay: true, message: msg.message });
            send({ type: "assistant", message: { content: [{ type: "text", text: "Working on first turn." }] } });
          } else if (heldFirst && !interruptedOnce && (text.includes("FOLLOWUP_1") || text.includes("FOLLOWUP_2"))) {
            pendingFollowups.push(msg);
          } else {
            send({ type: "user", isReplay: true, message: msg.message });
            send({ type: "result", subtype: "success", is_error: false, result: "Done: " + text.slice(-30) });
          }
        }
      });
      `,
    );
    let claudeCmd: string;
    if (process.platform === "win32") {
      claudeCmd = join(bin, "claude.cmd");
      await writeFile(claudeCmd, `@"${process.execPath}" "${script}" %*\r\n`, "utf8");
    } else {
      claudeCmd = join(bin, "claude.sh");
      await writeFile(claudeCmd, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
        mode: 0o755,
      });
      await chmod(claudeCmd, 0o755);
    }

    const readEvents = async (): Promise<WarmStopEvent[]> => {
      const raw = await readFile(logFile, "utf8").catch(() => "");
      return raw
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as WarmStopEvent);
    };

    const dataDir = await createTempDataFolder();
    const runner = createOwnAi({
      command: claudeCmd,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      antigravityCommand: null,
      geminiCommand: null,
      gooseCommand: null,
      conversations,
      warmIdleMs: 30_000,
      stopGraceMs,
    });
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
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    await core.allowDataFlow("agents", `agent:${pairing.id}`);
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (ev) => events.push(ev));
    return { core, runner, mindId: mind.id, events, readEvents };
  }

  const promptCount = async (readEvents: () => Promise<WarmStopEvent[]>, needle: string) =>
    (await readEvents()).filter((e) => e.event === "prompt" && (e.text ?? "").includes(needle))
      .length;

  const spawnCount = async (readEvents: () => Promise<WarmStopEvent[]>) =>
    (await readEvents()).filter((e) => e.event === "spawn").length;

  // protects=a follow-up Claude Code already took before or during graceful Stop is reported as taken once and never sent a second time, whether the echo or the interrupt response arrives first; fails_when=warmClaudeSession clears untaken on Stop and drops the taken echo
  it.each(["echo-first", "answer-first"] as const)(
    "reports a taken follow-up once and never re-sends it (%s)",
    async (scenario) => {
      const env = await startWarmClaudeEnv(scenario);
      try {
        const first = await started(env.core, { mindId: env.mindId, words: "FIRST_HOLD" });
        await expect
          .poll(() =>
            env.events.some(
              (ev) => ev.turnId === first.turnId && ev.reply.includes("Working on first turn"),
            ),
          )
          .toBe(true);

        const second = await started(env.core, {
          mindId: env.mindId,
          conversationId: first.conversationId,
          words: "FOLLOWUP_1",
        });
        await env.core.sendNowInNote(first.conversationId, second.turnId);
        await expect.poll(() => promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);

        await env.core.stopInNote(first.conversationId);
        await expect
          .poll(async () => {
            const turns = await env.core.noteConversation(first.conversationId);
            return turns.find((t) => t.id === second.turnId)?.outcome;
          })
          .toBe("stopped");
        await new Promise((resolve) => setTimeout(resolve, 200));

        expect(await promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);
        expect(await spawnCount(env.readEvents)).toBe(1);
        const turns = await env.core.noteConversation(first.conversationId);
        expect(turns.map((t) => [t.id, t.outcome])).toEqual([
          [first.turnId, "stopped"],
          [second.turnId, "stopped"],
        ]);

        // Warm session stays alive and immediately handles a later request on the same process.
        const third = await started(env.core, {
          mindId: env.mindId,
          conversationId: first.conversationId,
          words: "AFTER_STOP",
        });
        await expect
          .poll(async () => {
            const nextTurns = await env.core.noteConversation(first.conversationId);
            return nextTurns.find((t) => t.id === third.turnId)?.outcome;
          })
          .toBe("landed");
        expect(await spawnCount(env.readEvents)).toBe(1);
      } finally {
        env.core.close();
        await env.runner.closeWarm?.();
      }
    },
    60_000,
  );

  // protects=a follow-up Claude Code cancels on interrupt stays untaken and is handed on once on the warm session; fails_when=a cancelled follow-up is marked taken or dropped
  it("hands on a cancelled follow-up once on the warm session", async () => {
    const env = await startWarmClaudeEnv("cancelled");
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "FIRST_HOLD" });
      await expect
        .poll(() =>
          env.events.some(
            (ev) => ev.turnId === first.turnId && ev.reply.includes("Working on first turn"),
          ),
        )
        .toBe(true);

      const second = await started(env.core, {
        mindId: env.mindId,
        conversationId: first.conversationId,
        words: "FOLLOWUP_1",
      });
      await env.core.sendNowInNote(first.conversationId, second.turnId);
      await expect.poll(() => promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);

      await env.core.stopInNote(first.conversationId);
      await expect
        .poll(async () => {
          const turns = await env.core.noteConversation(first.conversationId);
          return turns.find((t) => t.id === second.turnId)?.outcome;
        })
        .toBe("landed");

      // Written once before interrupt cancelled it, then handed on once after Stop, reusing PID 1.
      expect(await promptCount(env.readEvents, "FOLLOWUP_1")).toBe(2);
      expect(await spawnCount(env.readEvents)).toBe(1);
      const turns = await env.core.noteConversation(first.conversationId);
      expect(turns.map((t) => [t.id, t.outcome])).toEqual([
        [first.turnId, "stopped"],
        [second.turnId, "landed"],
      ]);
    } finally {
      env.core.close();
      await env.runner.closeWarm?.();
    }
  }, 60_000);

  // protects=with two follow-ups waiting where Claude Code took the first and cancelled the second, the taken one ends stopped once and the cancelled one is handed on once regardless of echo/answer order; fails_when=either follow-up gets the wrong fate
  it.each(["two-echo-first", "two-answer-first"] as const)(
    "stops the taken follow-up and hands on the cancelled one when two are waiting (%s)",
    async (scenario) => {
      const env = await startWarmClaudeEnv(scenario);
      try {
        const first = await started(env.core, { mindId: env.mindId, words: "FIRST_HOLD" });
        await expect
          .poll(() =>
            env.events.some(
              (ev) => ev.turnId === first.turnId && ev.reply.includes("Working on first turn"),
            ),
          )
          .toBe(true);

        const second = await started(env.core, {
          mindId: env.mindId,
          conversationId: first.conversationId,
          words: "FOLLOWUP_1",
        });
        await env.core.sendNowInNote(first.conversationId, second.turnId);
        await expect.poll(() => promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);

        const third = await started(env.core, {
          mindId: env.mindId,
          conversationId: first.conversationId,
          words: "FOLLOWUP_2",
        });
        await env.core.sendNowInNote(first.conversationId, third.turnId);
        await expect.poll(() => promptCount(env.readEvents, "FOLLOWUP_2")).toBe(1);

        await env.core.stopInNote(first.conversationId);
        await expect
          .poll(async () => {
            const turns = await env.core.noteConversation(first.conversationId);
            return turns.find((t) => t.id === third.turnId)?.outcome;
          })
          .toBe("landed");
        await new Promise((resolve) => setTimeout(resolve, 200));

        // FOLLOWUP_1 was taken during Stop (never re-sent); FOLLOWUP_2 was cancelled and handed on once.
        expect(await promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);
        expect(await promptCount(env.readEvents, "FOLLOWUP_2")).toBe(2);
        expect(await spawnCount(env.readEvents)).toBe(1);
        const turns = await env.core.noteConversation(first.conversationId);
        expect(turns.map((t) => [t.id, t.outcome])).toEqual([
          [first.turnId, "stopped"],
          [second.turnId, "stopped"],
          [third.turnId, "landed"],
        ]);
      } finally {
        env.core.close();
        await env.runner.closeWarm?.();
      }
    },
    60_000,
  );

  // protects=when the program exits or grace expires before either echo or interrupt response arrives, the unconfirmed follow-up keeps today's behaviour (retires the warm process and hands on once in a fresh process); fails_when=the follow-up stays stuck working or reuses an unconfirmed process
  it.each(["exit-before-answer", "grace-timeout"] as const)(
    "hands on an unconfirmed follow-up in a fresh process when Stop cannot settle (%s)",
    async (scenario) => {
      const env = await startWarmClaudeEnv(scenario, 250);
      try {
        const first = await started(env.core, { mindId: env.mindId, words: "FIRST_HOLD" });
        await expect
          .poll(() =>
            env.events.some(
              (ev) => ev.turnId === first.turnId && ev.reply.includes("Working on first turn"),
            ),
          )
          .toBe(true);

        const second = await started(env.core, {
          mindId: env.mindId,
          conversationId: first.conversationId,
          words: "FOLLOWUP_1",
        });
        await env.core.sendNowInNote(first.conversationId, second.turnId);
        await expect.poll(() => promptCount(env.readEvents, "FOLLOWUP_1")).toBe(1);

        await env.core.stopInNote(first.conversationId);
        await expect
          .poll(async () => {
            const turns = await env.core.noteConversation(first.conversationId);
            return turns.find((t) => t.id === second.turnId)?.outcome;
          })
          .toBe("landed");

        expect(await spawnCount(env.readEvents)).toBe(2);
        const turns = await env.core.noteConversation(first.conversationId);
        expect(turns.map((t) => [t.id, t.outcome])).toEqual([
          [first.turnId, "stopped"],
          [second.turnId, "landed"],
        ]);
      } finally {
        env.core.close();
        await env.runner.closeWarm?.();
      }
    },
    60_000,
  );

  // protects=a Stop with no follow-up waiting still settles immediately and reuses the warm process; fails_when=keeping untaken slows down or retires an ordinary Stop
  it("keeps ordinary Stop with no follow-ups fast and reusable", async () => {
    const env = await startWarmClaudeEnv("no-followup");
    try {
      const first = await started(env.core, { mindId: env.mindId, words: "FIRST_HOLD" });
      await expect
        .poll(() =>
          env.events.some(
            (ev) => ev.turnId === first.turnId && ev.reply.includes("Working on first turn"),
          ),
        )
        .toBe(true);

      const t0 = performance.now();
      await env.core.stopInNote(first.conversationId);
      await expect
        .poll(async () => {
          const turns = await env.core.noteConversation(first.conversationId);
          return turns.find((t) => t.id === first.turnId)?.outcome;
        })
        .toBe("stopped");
      expect(performance.now() - t0).toBeLessThan(1_500);

      const next = await started(env.core, {
        mindId: env.mindId,
        conversationId: first.conversationId,
        words: "NEXT_AFTER_STOP",
      });
      await expect
        .poll(async () => {
          const turns = await env.core.noteConversation(first.conversationId);
          return turns.find((t) => t.id === next.turnId)?.outcome;
        })
        .toBe("landed");
      expect(await spawnCount(env.readEvents)).toBe(1);
    } finally {
      env.core.close();
      await env.runner.closeWarm?.();
    }
  }, 60_000);
});
