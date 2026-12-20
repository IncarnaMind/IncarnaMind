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
import type { NoteCitation, NoteRequestStart, NoteTurn, NoteTurnEvent } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const FERRY = "The ferry carried 212,000 passengers in 2025.";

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

const normalizeTokens = (text: string) => text.replace(/\[cite:[^\]]+\]/g, "[cite:<token>]");

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const citationSummary = (citations: readonly NoteCitation[]) =>
  citations.map((each) => ({
    documentName: each.documentName,
    quote: each.quote,
    check: each.citation.check,
  }));

const recordOf = (turn: NoteTurn) => {
  for (const cited of turn.citations) expect(turn.reply).toContain(`[cite:${cited.token}]`);
  return {
    request: turn.request,
    outcome: turn.outcome,
    reply: normalizeTokens(turn.reply),
    problem: turn.problem,
    citations: citationSummary(turn.citations),
  };
};

const convOf = (start: NoteRequestStart) => {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  return start.kind === "started" || start.kind === "sent" ? start.conversationId : "";
};

const idOf = (start: NoteRequestStart) => {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  return start.kind === "started" || start.kind === "sent" ? start.turnId : "";
};

async function setup(
  act: (request: RunRequest, citeFerry: () => Promise<string>) => Promise<RunEnd>,
  files: boolean,
) {
  const runs: RunRequest[] = [];
  let mindId = "";
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      // Open a live grant connection and call a Tool so `grant.end()` closes it.
      const agent = await connectLegacyAgent(request.server);
      await agent.callTool({ name: "read_mind", arguments: { mindId } });
      const citeFerry = async () => {
        if (files) return "";
        const found = structured<{ passages: { passageId: string }[] }>(
          await agent.callTool({
            name: "search",
            arguments: { query: "ferry passengers 2025" },
          }),
        ).passages;
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: { citations: found.map(({ passageId }) => ({ passageId, quote: FERRY })) },
          }),
        );
        const token = citations.find((each) => each.cite !== null)?.cite ?? "";
        expect(token).toMatch(/^\[cite:[^\]]+\]$/);
        return token;
      };
      runs.push(request);
      return act(request, citeFerry);
    },
  };
  const { core, dataDir, log } = await startAgentsCore(
    checkingModel({}, []),
    await ownAiWithFiles(adapter, files),
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Report.md", `# Report\n\n${FERRY}\n`),
  ]);
  if (!report) throw new Error("The report wasn't added.");
  const harbour = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(report.id, harbour.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [harbour.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Ferry notes", folderId: harbour.id });
  mindId = mind.id;
  const events: NoteTurnEvent[] = [];
  const waiters = new Set<() => void>();
  core.on("agents.noteTurn", (event) => {
    events.push(event);
    for (const wake of waiters) wake();
  });
  const waitForEvent = (
    match: (event: NoteTurnEvent) => boolean,
    from = 0,
  ): Promise<NoteTurnEvent> => {
    const existing = events.slice(from).find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const check = () => {
        const found = events.slice(from).find(match);
        if (!found) return;
        waiters.delete(check);
        resolve(found);
      };
      waiters.add(check);
    });
  };
  return { core, dataDir, log, mindId: mind.id, runs, events, waitForEvent };
}

const settledSummary = (events: readonly NoteTurnEvent[]) =>
  events
    .filter((event) => event.state !== "working")
    .map((event) => ({
      state: event.state,
      problem: event.problem,
      reply: normalizeTokens(event.reply),
      citations: citationSummary(event.citations),
      queued: event.queued.length,
      held: event.held.length,
    }));

const FERRY_CITED = [{ documentName: "Report", quote: FERRY, check: "found" }];

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

describe("closing a Note conversation run's grant when grant.end() fails (#3815)", () => {
  // protects=when grant.end() fails after R1 answered and R2 was taken and finished with a reply and Citation, both requests keep identical turns, replies, stored problems, Citations and events as when grant.end() succeeds (#3815); fails_when=grant.end() throwing overwrites R2's reply, Citations or landed state with failed or leaves running stuck
  it.each([false, true])(
    "matches grant.end() success when R1 answered and R2 was taken and finished with a reply and Citation (conversation files %s)",
    async (files) => {
      const citeSuffix = files ? "" : "[cite:<token>]";
      const expectedCitations = files ? [] : FERRY_CITED;
      const runScenario = async (shouldFailClose: boolean) => {
        failClose = shouldFailClose;
        const listening = gate();
        const mid = gate();
        const { core, log, mindId, runs, events, waitForEvent } = await setup(
          async (request, citeFerry) => {
            if (runs.length === 1) {
              const cited = await citeFerry();
              request.own?.meanwhile?.((id) => {
                request.progress?.({
                  kind: "answered",
                  end: { kind: "finished", reply: `First reply.${cited}` },
                });
                request.progress?.({ kind: "taken", id });
                mid.reached();
              });
              listening.reached();
              await mid.at;
              await mid.shut;
              return { kind: "finished", reply: `Second reply.${cited}` };
            }
            return { kind: "finished", reply: "Third reply." };
          },
          files,
        );
        const firstStart = await core.askInNote({ mindId, words: "first" });
        const convId = convOf(firstStart);
        await listening.at;
        const secondId = idOf(
          await core.askInNote({ mindId, words: "second", conversationId: convId }),
        );
        await core.sendNowInNote(convId, secondId);
        await mid.at;
        mid.open();
        await waitForEvent(
          (event) =>
            event.conversationId === convId &&
            event.turnId === secondId &&
            event.state !== "working",
        );
        expect((await core.noteConversation(convId)).map(recordOf)).toEqual([
          {
            request: "first",
            outcome: "landed",
            reply: `First reply.${citeSuffix}`,
            problem: null,
            citations: expectedCitations,
          },
          {
            request: "second",
            outcome: "landed",
            reply: `Second reply.${citeSuffix}`,
            problem: null,
            citations: expectedCitations,
          },
        ]);
        // A subsequent request starts cleanly (running map wasn't leaked).
        const thirdId = idOf(
          await core.askInNote({ mindId, words: "third", conversationId: convId }),
        );
        await waitForEvent(
          (event) =>
            event.conversationId === convId &&
            event.turnId === thirdId &&
            event.state !== "working",
        );
        expect((await core.noteConversation(convId)).map(recordOf)).toEqual([
          {
            request: "first",
            outcome: "landed",
            reply: `First reply.${citeSuffix}`,
            problem: null,
            citations: expectedCitations,
          },
          {
            request: "second",
            outcome: "landed",
            reply: `Second reply.${citeSuffix}`,
            problem: null,
            citations: expectedCitations,
          },
          {
            request: "third",
            outcome: "landed",
            reply: "Third reply.",
            problem: null,
            citations: [],
          },
        ]);
        return {
          turns: (await core.noteConversation(convId)).map(recordOf),
          settled: settledSummary(events),
          warned: log.lines.some((line) =>
            line.includes("agents.ownAiConversation.grantEndFailed"),
          ),
        };
      };

      const ok = await runScenario(false);
      const failed = await runScenario(true);
      expect(failed.turns).toEqual(ok.turns);
      expect(failed.settled).toEqual(ok.settled);
      expect(ok.warned).toBe(false);
      expect(failed.warned).toBe(true);
    },
  );

  // protects=when grant.end() fails after R1 answered while an untaken message waited, the carry-vs-unsent rule, stored problems and Citations match grant.end() succeeding (carried on clean finish, unsent on failure) (#3815); fails_when=grant.end() throwing overwrites R1 as failed or drops a carried message to unsent
  it.each([
    ["finished", false],
    ["finished", true],
    ["failed", false],
    ["failed", true],
  ] as const)(
    "matches grant.end() success when R1 answered and M2 was untaken (%s, conversation files %s)",
    async (runOutcome, files) => {
      const citeSuffix = files ? "" : "[cite:<token>]";
      const expectedCitations = files ? [] : FERRY_CITED;
      const runScenario = async (shouldFailClose: boolean) => {
        failClose = shouldFailClose;
        const waiting = gate();
        const delivered = gate();
        const { core, log, mindId, runs, events, waitForEvent } = await setup(
          async (request, citeFerry) => {
            if (runs.length === 1) {
              const cited = await citeFerry();
              request.own?.meanwhile?.(() => {
                // Do not take M2; let it stay in `sent` untaken.
                delivered.reached();
              });
              request.progress?.({
                kind: "answered",
                end: { kind: "finished", reply: `First kept.${cited}` },
              });
              waiting.reached();
              await waiting.shut;
              return runOutcome === "finished"
                ? { kind: "finished", reply: "" }
                : { kind: "failed", reason: "other" };
            }
            return { kind: "finished", reply: `Carried: ${askedIn(request)}` };
          },
          files,
        );
        const firstStart = await core.askInNote({ mindId, words: "first" });
        const convId = convOf(firstStart);
        await waiting.at;
        const secondId = idOf(
          await core.askInNote({ mindId, words: "untaken second", conversationId: convId }),
        );
        await core.sendNowInNote(convId, secondId);
        await delivered.at;
        const after = events.length;
        waiting.open();
        const expected =
          runOutcome === "finished"
            ? [
                {
                  request: "first",
                  outcome: "landed",
                  reply: `First kept.${citeSuffix}`,
                  problem: null,
                  citations: expectedCitations,
                },
                {
                  request: "untaken second",
                  outcome: "landed",
                  reply: "Carried: untaken second",
                  problem: null,
                  citations: [],
                },
              ]
            : [
                {
                  request: "first",
                  outcome: "landed",
                  reply: `First kept.${citeSuffix}`,
                  problem: null,
                  citations: expectedCitations,
                },
                {
                  request: "untaken second",
                  outcome: "unsent",
                  reply: "",
                  problem: null,
                  citations: [],
                },
              ];
        await waitForEvent(
          (event) =>
            event.conversationId === convId &&
            event.state !== "working" &&
            (runOutcome === "finished" ? event.turnId === secondId : event.queued.length === 0),
          after,
        );
        expect((await core.noteConversation(convId)).map(recordOf)).toEqual(expected);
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
  it.each([false, true])(
    "matches grant.end() success after Stop with an untaken message (conversation files %s)",
    async (files) => {
      const runScenario = async (shouldFailClose: boolean) => {
        failClose = shouldFailClose;
        const started = gate();
        const delivered = gate();
        const { core, log, mindId, runs, events, waitForEvent } = await setup(async (request) => {
          if (runs.length === 1) {
            request.own?.meanwhile?.(() => {
              delivered.reached();
            });
            started.reached();
            await new Promise<void>((resolve) => {
              if (request.signal.aborted) resolve();
              request.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            return { kind: "finished", reply: "" };
          }
          return { kind: "finished", reply: `After stop: ${askedIn(request)}` };
        }, files);
        const firstStart = await core.askInNote({ mindId, words: "first" });
        const convId = convOf(firstStart);
        await started.at;
        const secondId = idOf(
          await core.askInNote({ mindId, words: "after stop", conversationId: convId }),
        );
        await core.sendNowInNote(convId, secondId);
        await delivered.at;
        await core.stopInNote(convId);
        await waitForEvent(
          (event) =>
            event.conversationId === convId &&
            event.turnId === secondId &&
            event.state !== "working",
        );
        expect((await core.noteConversation(convId)).map(recordOf)).toEqual([
          { request: "first", outcome: "stopped", reply: "", problem: null, citations: [] },
          {
            request: "after stop",
            outcome: "landed",
            reply: "After stop: after stop",
            problem: null,
            citations: [],
          },
        ]);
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

  // protects=when a single request finishes with a reply and Citation and grant.end() rejects, it keeps its reply, Citations, problem and landed state (#3815); fails_when=grant.end() throwing turns a completed request into failed or drops Citations
  it.each([false, true])(
    "matches grant.end() success on a single completed request with Citation (conversation files %s)",
    async (files) => {
      const citeSuffix = files ? "" : "[cite:<token>]";
      const expectedCitations = files ? [] : FERRY_CITED;
      const runScenario = async (shouldFailClose: boolean) => {
        failClose = shouldFailClose;
        const { core, log, mindId, events, waitForEvent } = await setup(
          async (_request, citeFerry) => ({
            kind: "finished",
            reply: `Single done.${await citeFerry()}`,
          }),
          files,
        );
        const firstStart = await core.askInNote({ mindId, words: "once" });
        const convId = convOf(firstStart);
        const turnId = idOf(firstStart);
        await waitForEvent(
          (event) =>
            event.conversationId === convId && event.turnId === turnId && event.state !== "working",
        );
        expect((await core.noteConversation(convId)).map(recordOf)).toEqual([
          {
            request: "once",
            outcome: "landed",
            reply: `Single done.${citeSuffix}`,
            problem: null,
            citations: expectedCitations,
          },
        ]);
        return {
          turns: (await core.noteConversation(convId)).map(recordOf),
          settled: settledSummary(events),
          warned: log.lines.some((line) =>
            line.includes("agents.ownAiConversation.grantEndFailed"),
          ),
        };
      };

      const ok = await runScenario(false);
      const failed = await runScenario(true);
      expect(failed.turns).toEqual(ok.turns);
      expect(failed.settled).toEqual(ok.settled);
      expect(ok.warned).toBe(false);
      expect(failed.warned).toBe(true);
    },
  );

  // protects=an unexpected throw from converse after an earlier request already ended via answered keeps that earlier request's reply, Citations and landed state, marks held messages unsent, and tells windows held is empty (#3815); fails_when=begin().catch overwrites the earlier landed turn to failed
  it.each([false, true])(
    "keeps an earlier landed request when converse throws after answered (conversation files %s)",
    async (files) => {
      const citeSuffix = files ? "" : "[cite:<token>]";
      const expectedCitations = files ? [] : FERRY_CITED;
      failClose = false;
      const ready = gate();
      const { core, dataDir, log, mindId, events, waitForEvent } = await setup(
        async (request, citeFerry) => {
          const cited = await citeFerry();
          request.progress?.({
            kind: "answered",
            end: { kind: "finished", reply: `Already landed.${cited}` },
          });
          ready.reached();
          await ready.shut;
          return { kind: "failed", reason: "lost-conversation" };
        },
        files,
      );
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
        const after = events.length;
        ready.open();
        await waitForEvent(
          (event) =>
            event.conversationId === convId && event.state !== "working" && event.held.length === 0,
          after,
        );
        expect(log.lines.some((line) => line.includes("agents.ownAiConversation.broke"))).toBe(
          true,
        );
      } finally {
        db.run("DROP TRIGGER IF EXISTS refuse_renew");
        db.close();
      }
      expect((await core.noteConversation(convId)).map(recordOf)).toEqual([
        {
          request: "first",
          outcome: "landed",
          reply: `Already landed.${citeSuffix}`,
          problem: null,
          citations: expectedCitations,
        },
        {
          request: "held behind",
          outcome: "unsent",
          reply: "",
          problem: null,
          citations: [],
        },
      ]);
      expect(events.at(-1)).toMatchObject({
        state: "landed",
        problem: null,
        held: [],
      });
      expect(normalizeTokens(events.at(-1)?.reply ?? "")).toBe(`Already landed.${citeSuffix}`);
      expect(citationSummary(events.at(-1)?.citations ?? [])).toEqual(expectedCitations);
    },
  );
});
