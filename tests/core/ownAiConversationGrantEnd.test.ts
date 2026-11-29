/**
 * Closing a Note conversation run's grant can fail after an earlier request in the same run
 * already ended (#3815). Every case below runs twice — once with `grant.end()` succeeding and once
 * with it rejecting — and asserts identical User-visible turns, replies, outcomes and events; only
 * the `agents.ownAiConversation.grantEndFailed` warning log differs.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteRequestStart, NoteTurn, NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";

let failClose = false;

vi.mock("../../src/core/agents/mcp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/agents/mcp")>();
  const serve: typeof actual.serveConnection = (socket, options) =>
    actual.serveConnection(socket, {
      ...options,
      paired: (pairingId, connection, grant, handshakeVersion) => {
        const wrapped = {
          ...connection,
          close: async () => {
            await connection.close();
            if (failClose && grant !== undefined) {
              throw new Error("grant close failed");
            }
          },
        };
        options.paired(pairingId, wrapped, grant, handshakeVersion);
      },
    });
  return { ...actual, serveConnection: serve };
});

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Gate {
  shut: Promise<void>;
  open(): void;
  at: Promise<void>;
  reached(): void;
}

function gate(): Gate {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  let reached = () => {};
  const at = new Promise<void>((resolve) => {
    reached = resolve;
  });
  return { shut, open: () => open(), at, reached: () => reached() };
}

const askedIn = (request: RunRequest) =>
  request.prompt.match(/the User's request: (.*)/)?.[1] ?? "";

const recordOf = (turn: NoteTurn) => [turn.request, turn.outcome, turn.reply];

const convOf = (start: NoteRequestStart) => {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  return start.kind === "started" || start.kind === "sent" ? start.conversationId : "";
};

const idOf = (start: NoteRequestStart) => {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  return start.kind === "started" || start.kind === "sent" ? start.turnId : "";
};

async function setup(act: (request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      // Open a live grant connection and call a Tool so `grant.end()` closes it.
      const agent = await connectLegacyAgent(request.server);
      await agent.callTool({ name: "list_minds", arguments: {} });
      runs.push(request);
      return act(request);
    },
  };
  const { core, dataDir, log } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: adapter },
    { modelSetUp: false },
  );
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [harbour.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Ferry notes", folderId: harbour.id });
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  return { core, dataDir, log, mindId: mind.id, runs, events };
}

const settledSummary = (events: readonly NoteTurnEvent[]) =>
  events
    .filter((event) => event.state !== "working")
    .map((event) => ({
      state: event.state,
      problem: event.problem,
      reply: event.reply,
      queued: event.queued.length,
      held: event.held.length,
    }));

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("closing a Note conversation run's grant when grant.end() fails (#3815)", () => {
  // protects=when grant.end() fails after an earlier request already ended via answered while a second request was taken and ended/failed, both requests keep identical turns, replies, states and events as when grant.end() succeeds (#3815); fails_when=grant.end() throwing overwrites an ended request's reply or state or leaves running stuck
  it("matches grant.end() success when R1 answered and R2 was taken and failed", async () => {
    const runScenario = async (shouldFailClose: boolean) => {
      failClose = shouldFailClose;
      const listening = gate();
      const mid = gate();
      const { core, log, mindId, runs, events } = await setup(async (request) => {
        if (runs.length === 1) {
          request.own?.meanwhile?.((id) => {
            request.progress?.({
              kind: "answered",
              end: { kind: "finished", reply: "First reply." },
            });
            request.progress?.({ kind: "taken", id });
            mid.reached();
          });
          listening.reached();
          await mid.at;
          await mid.shut;
          return { kind: "failed", reason: "other" };
        }
        return { kind: "finished", reply: "Third reply." };
      });
      const firstStart = await core.askInNote({ mindId, words: "first" });
      const convId = convOf(firstStart);
      await listening.at;
      const secondId = idOf(
        await core.askInNote({ mindId, words: "second", conversationId: convId }),
      );
      await core.sendNowInNote(convId, secondId);
      await mid.at;
      mid.open();
      await expect
        .poll(async () => (await core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first", "landed", "First reply."],
          ["second", "failed", ""],
        ]);
      // A subsequent request starts cleanly (running map wasn't leaked).
      await core.askInNote({ mindId, words: "third", conversationId: convId });
      await expect
        .poll(async () => (await core.noteConversation(convId)).map(recordOf))
        .toEqual([
          ["first", "landed", "First reply."],
          ["second", "failed", ""],
          ["third", "landed", "Third reply."],
        ]);
      return {
        turns: (await core.noteConversation(convId)).map(recordOf),
        settled: settledSummary(events),
        warned: log.lines.some((line) => line.includes("agents.ownAiConversation.grantEndFailed")),
      };
    };

    const ok = await runScenario(false);
    const failed = await runScenario(true);
    expect(failed.turns).toEqual(ok.turns);
    expect(failed.settled).toEqual(ok.settled);
    expect(ok.warned).toBe(false);
    expect(failed.warned).toBe(true);
  });

  // protects=when grant.end() fails after R1 answered while an untaken message waited, the carry-vs-unsent rule matches grant.end() succeeding (carried on clean finish, unsent on failure) (#3815); fails_when=grant.end() throwing overwrites R1 as failed or drops a carried message to unsent
  it.each(["finished", "failed"] as const)(
    "matches grant.end() success when R1 answered and M2 was untaken (%s)",
    async (runOutcome) => {
      const runScenario = async (shouldFailClose: boolean) => {
        failClose = shouldFailClose;
        const waiting = gate();
        const { core, log, mindId, runs, events } = await setup(async (request) => {
          if (runs.length === 1) {
            request.own?.meanwhile?.(() => {
              // Do not take M2; let it stay in `sent` untaken.
            });
            request.progress?.({
              kind: "answered",
              end: { kind: "finished", reply: "First kept." },
            });
            waiting.reached();
            await waiting.shut;
            return runOutcome === "finished"
              ? { kind: "finished", reply: "" }
              : { kind: "failed", reason: "other" };
          }
          return { kind: "finished", reply: `Carried: ${askedIn(request)}` };
        });
        const firstStart = await core.askInNote({ mindId, words: "first" });
        const convId = convOf(firstStart);
        await waiting.at;
        const secondId = idOf(
          await core.askInNote({ mindId, words: "untaken second", conversationId: convId }),
        );
        await core.sendNowInNote(convId, secondId);
        waiting.open();
        const expected =
          runOutcome === "finished"
            ? [
                ["first", "landed", "First kept."],
                ["untaken second", "landed", "Carried: untaken second"],
              ]
            : [
                ["first", "landed", "First kept."],
                ["untaken second", "unsent", ""],
              ];
        await expect
          .poll(async () => (await core.noteConversation(convId)).map(recordOf), { timeout: 5_000 })
          .toEqual(expected);
        return {
          turns: (await core.noteConversation(convId)).map(recordOf),
          settled: settledSummary(events),
          runsCount: runs.length,
          warned: log.lines.some((line) =>
            line.includes("agents.ownAiConversation.grantEndFailed"),
          ),
        };
      };

      const ok = await runScenario(false);
      const failed = await runScenario(true);
      expect(failed.turns).toEqual(ok.turns);
      expect(failed.settled).toEqual(ok.settled);
      expect(failed.runsCount).toBe(ok.runsCount);
      expect(ok.warned).toBe(false);
      expect(failed.warned).toBe(true);
    },
  );

  // protects=when the User presses Stop while an untaken message waits and grant.end() fails, R1 stays stopped and the untaken message follows the exact same carry rule as when grant.end() succeeds (#3815); fails_when=grant.end() throwing marks R1 as failed or strands the queued message as unsent
  it("matches grant.end() success after Stop with an untaken message", async () => {
    const runScenario = async (shouldFailClose: boolean) => {
      failClose = shouldFailClose;
      const started = gate();
      const { core, log, mindId, runs, events } = await setup(async (request) => {
        if (runs.length === 1) {
          request.own?.meanwhile?.(() => undefined);
          started.reached();
          await new Promise<void>((resolve) => {
            if (request.signal.aborted) resolve();
            request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { kind: "finished", reply: "" };
        }
        return { kind: "finished", reply: `After stop: ${askedIn(request)}` };
      });
      const firstStart = await core.askInNote({ mindId, words: "first" });
      const convId = convOf(firstStart);
      await started.at;
      const secondId = idOf(
        await core.askInNote({ mindId, words: "after stop", conversationId: convId }),
      );
      await core.sendNowInNote(convId, secondId);
      await core.stopInNote(convId);
      await expect
        .poll(async () => (await core.noteConversation(convId)).map(recordOf), { timeout: 5_000 })
        .toEqual([
          ["first", "stopped", ""],
          ["after stop", "landed", "After stop: after stop"],
        ]);
      return {
        turns: (await core.noteConversation(convId)).map(recordOf),
        settled: settledSummary(events),
        runsCount: runs.length,
        warned: log.lines.some((line) => line.includes("agents.ownAiConversation.grantEndFailed")),
      };
    };

    const ok = await runScenario(false);
    const failed = await runScenario(true);
    expect(failed.turns).toEqual(ok.turns);
    expect(failed.settled).toEqual(ok.settled);
    expect(failed.runsCount).toBe(ok.runsCount);
    expect(ok.warned).toBe(false);
    expect(failed.warned).toBe(true);
  });

  // protects=when a single request finishes normally and grant.end() rejects, it still keeps its reply and landed state and does not overwrite them with failed (#3815); fails_when=grant.end() throwing turns a completed request into failed
  it("matches grant.end() success on a single completed request", async () => {
    const runScenario = async (shouldFailClose: boolean) => {
      failClose = shouldFailClose;
      const { core, log, mindId, events } = await setup(async () => ({
        kind: "finished",
        reply: "Single done.",
      }));
      const convId = convOf(await core.askInNote({ mindId, words: "once" }));
      await expect
        .poll(async () => (await core.noteConversation(convId)).map(recordOf))
        .toEqual([["once", "landed", "Single done."]]);
      return {
        turns: (await core.noteConversation(convId)).map(recordOf),
        settled: settledSummary(events),
        warned: log.lines.some((line) => line.includes("agents.ownAiConversation.grantEndFailed")),
      };
    };

    const ok = await runScenario(false);
    const failed = await runScenario(true);
    expect(failed.turns).toEqual(ok.turns);
    expect(failed.settled).toEqual(ok.settled);
    expect(ok.warned).toBe(false);
    expect(failed.warned).toBe(true);
  });

  // protects=an unexpected throw from converse after an earlier request already ended via answered keeps that earlier request's reply and landed state, marks held messages unsent, and tells windows held is empty (#3815); fails_when=begin().catch overwrites the earlier landed turn to failed
  it("keeps an earlier landed request when converse throws after answered", async () => {
    failClose = false;
    const ready = gate();
    const { core, dataDir, log, mindId, events } = await setup(async (request) => {
      request.progress?.({
        kind: "answered",
        end: { kind: "finished", reply: "Already landed." },
      });
      ready.reached();
      await ready.shut;
      return { kind: "failed", reason: "lost-conversation" };
    });
    const convId = convOf(await core.askInNote({ mindId, words: "first" }));
    await ready.at;
    // No `meanwhile` was registered, so this second message is held.
    await core.askInNote({ mindId, words: "held behind", conversationId: convId });
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `CREATE TRIGGER refuse_renew BEFORE UPDATE ON own_ai_conversations
         WHEN NEW.id = '${convId}' AND NEW.session_id != OLD.session_id
         BEGIN SELECT RAISE(FAIL, 'renew failed'); END`,
      );
      ready.open();
      await expect
        .poll(() => log.lines.some((line) => line.includes("agents.ownAiConversation.broke")), {
          timeout: 5_000,
        })
        .toBe(true);
    } finally {
      db.run("DROP TRIGGER IF EXISTS refuse_renew");
      db.close();
    }
    await expect
      .poll(async () => (await core.noteConversation(convId)).map(recordOf))
      .toEqual([
        ["first", "landed", "Already landed."],
        ["held behind", "unsent", ""],
      ]);
    expect(events.at(-1)).toMatchObject({ state: "landed", reply: "Already landed.", held: [] });
  });
});
