/**
 * What a Check leaves and offers when the User's own AI program can't go on (#4995): the reason as
 * the program gave it, the results so far, and another of the User's programs for the rest.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Core } from "../../src/core";
import type { UsageEventMessage } from "../../src/core/adapters";
import { CHECK_QUIET_MS, createCheckQuiet } from "../../src/core/agents/ownCheckQuiet";
import { goesNoFurther } from "../../src/core/agents/ownRunPrompts";
import type { ProgramQuiet } from "../../src/core/api";
import { createRequestTraceStore } from "../../src/main/requestTraceStore";
import { buildAgentShim, captureLog } from "../helpers/agents";
import {
  setup as antigravityNote,
  makeRunner,
  offerIn,
  reportSupported,
} from "../helpers/checkInConversation";
import { createTempDataFolder } from "../helpers/core";
import { recordRows } from "../helpers/csv";
import {
  type Agent,
  called,
  judging,
  LOG,
  mindIdOf,
  type RunEnd,
  type RunRequest,
  runner,
  STATIONS,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

const SAID = "The tide gauge is closed for the holidays.";
const LINES = STATIONS.slice(0, 24);

/** Judges the first draw alone, then ends as `end` says. */
const firstDrawThen =
  (end: RunEnd) =>
  async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
    const mindId = mindIdOf(request);
    const { given } = await called(agent, "check_mind_yourself", { mindId });
    await called(agent, "report_check", {
      mindId,
      task: given.task,
      results: supportedFrom(given),
    });
    return end;
  };

/** The Note's check record as its CSV reads, and the folder it was saved in. */
async function recordOf(core: Core, mindId: string) {
  const out = await createTempDataFolder();
  await core.setOutputLocation(out);
  const saved = await core.saveCheckRecord(mindId);
  if (saved.status !== "saved") throw new Error(`The record wasn't saved: ${saved.status}`);
  const name = `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`;
  return { out, csv: await readFile(join(out, name), "utf8") };
}

describe("a Check the User's own program can't finish (#4995)", { timeout: 90_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("tries OpenCode when the ticked Codex does not answer, and does not halt the Note's remaining pages", async () => {
    const judge = judging({ drawn: [], bytes: [] });
    const run = runner(judge);
    const probed: string[] = [];
    const { core, mindId, ended } = await written(
      {
        ...run.adapter,
        status: async (client) => {
          probed.push(client);
          return client === "codex" ? { kind: "unknown" } : { kind: "ready" };
        },
      },
      LINES.slice(0, 2),
    );
    try {
      const [claude] = (await core.getAgents()).pairings;
      const folderIds = claude?.folderIds ?? [];
      const { pairing: opencode } = await core.connectAgent({
        name: "OpenCode",
        client: "opencode",
        folderIds,
        propose: false,
      });
      await core.connectAgent({ name: "Codex", client: "codex", folderIds, propose: false });
      await core.setOwnAiProgram("opencode", true);
      await core.setOwnAiProgram("codex", true);
      const start = await core.checkWithOwnAi(mindId);
      expect(start).toMatchObject({ kind: "started", pairing: { id: opencode.id } });
      const [end] = await ended();
      expect(end).toMatchObject({ outcome: "landed", pairingId: opencode.id });
      expect(probed.slice(0, 2)).toEqual(["codex", "opencode"]);
      expect(run.runs.map((request) => request.client)).toEqual(["opencode"]);
      expect(goesNoFurther("no-answer", 0)).toBe(false);
    } finally {
      await core.close();
    }
  });

  // protects=the windows read their lists of AIs again when a program is back on this computer, and aren't told when it goes, which would take a Note's input away as the User types (#5185); fails_when=a Note says its AI can't read it once that AI's program is back, until something else changes, or a look for a program that is gone changes the lists
  it("tells the windows when the program asked is back, not when it has gone", async () => {
    const { adapter } = runner(judging({ drawn: [], bytes: [] }));
    let here = true;
    const { core, mindId } = await written(
      { ...adapter, installed: async () => here },
      LINES.slice(0, 2),
    );
    const item = { kind: "note", mindId } as const;
    expect(await core.listNoteAgents(mindId)).toHaveLength(1);
    const lists: Promise<number>[] = [];
    core.on("agents.changed", () => {
      lists.push(core.listNoteAgents(mindId).then((agents) => agents.length));
    });

    here = false;
    expect(await core.checkItem({ item })).toMatchObject({ start: { problem: "missing" } });
    expect(lists).toEqual([]);

    here = true;
    for (const { id } of await core.listDocuments()) await core.deleteDocument(id);
    expect(await core.checkItem({ item })).toMatchObject({ start: { problem: "no-documents" } });
    expect(await Promise.all(lists)).toEqual([1]);
  });

  // protects=a check a plan's limit cut is finished by another program the User presses: it is asked about what is left alone, the check record names each program beside its own results, and the User's default stays the program it was; fails_when=a result is asked twice or lost, the record names one program for all, or one press changes who checks the next Note
  it("is finished by the program pressed, each named in the check record, the default unchanged", async () => {
    const resetsAt = "2026-12-26T21:51:00.000Z";
    const drawn: string[][] = [];
    const limit = firstDrawThen({
      kind: "failed",
      reason: "plan-limit",
      limit: { kind: "plan", resetsAt },
    });
    const rest = judging({ drawn, bytes: [] });
    const { core, mindId, ended, marks } = await written(
      runner((agent, request) =>
        request.client === "claude-code" ? limit(agent, request) : rest(agent, request),
      ).adapter,
      LINES,
    );
    const [claude] = (await core.getAgents()).pairings;
    const { pairing: codex } = await core.connectAgent({
      name: "ChatGPT",
      client: "codex",
      folderIds: claude?.folderIds ?? [],
      propose: false,
    });
    const item = { kind: "note", mindId } as const;
    expect((await core.listItemCheckers(item)).map(({ client }) => client)).toEqual([
      "claude-code",
      "codex",
    ]);

    await core.checkItem({ item, pairingId: claude?.id });
    const [cut] = await ended();
    expect(cut).toMatchObject({
      outcome: "failed",
      problem: "plan-limit",
      marked: true,
      limit: { kind: "plan", resetsAt },
    });
    expect(await core.checkStates([item])).toMatchObject([{ kind: "checked", partly: true }]);
    const first = (await marks()).map(([text]) => text);
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(LINES.length);

    const usedLast = async () =>
      (await core.listAgentsToAsk(mindId)).map(({ client, lastUsedAt }) => [client, lastUsedAt]);
    const before = await usedLast();
    await core.checkItem({ item, pairingId: codex.id });
    await vi.waitFor(async () => expect(await ended()).toHaveLength(2), { timeout: 30_000 });
    expect((await ended())[1]).toMatchObject({ outcome: "landed", pairingId: codex.id });
    expect(drawn.flat().sort()).toEqual(LINES.filter((line) => !first.includes(line)).sort());
    expect((await marks()).every(([, state]) => state === "supported")).toBe(true);
    expect(await marks()).toHaveLength(LINES.length);
    expect((await core.checkStates([item]))[0]).not.toHaveProperty("partly");
    expect(await usedLast()).toEqual(before);

    const { csv } = await recordOf(core, mindId);
    const models = recordRows(csv).map((row) => [Object.values(row).join(" "), row.Model]);
    for (const line of LINES) {
      const model = models.find(([row]) => row?.includes(line))?.[1];
      expect(model, line).toBe(first.includes(line) ? "Claude Code" : "ChatGPT");
    }
  });

  // protects=the program's own sentence reaches the window with the check's end and nothing else: not the check record, the log, the trace or usage data; fails_when=words that may quote the User's address or folders are kept or sent
  it("tells the program's own sentence to the window alone", async () => {
    const log = captureLog();
    const sent: UsageEventMessage[] = [];
    const traces = await createTempDataFolder();
    const { adapter } = runner(firstDrawThen({ kind: "failed", reason: "service", said: SAID }));
    const { core, dataDir, mindId, ended } = await written(adapter, LINES, {
      overrides: {
        log,
        requestTraces: createRequestTraceStore(traces, log),
        usageData: {
          service: { id: "https://analytics.example.com", name: "Analytics" },
          testerBuild: true,
          appVersion: "1.2.3",
          setEnabled: () => undefined,
          capture: (message) => void sent.push(message),
          captureOnce: () => undefined,
        },
      },
    });
    await core.checkItem({ item: { kind: "note", mindId } });
    const [end] = await ended();
    expect(end).toMatchObject({ outcome: "failed", problem: "service", marked: true, said: SAID });

    const { out } = await recordOf(core, mindId);
    expect(log.lines.join("\n")).not.toContain(SAID);
    expect(JSON.stringify(sent)).not.toContain(SAID);
    for (const folder of [traces, dataDir, out]) {
      for (const each of await readdir(folder, { recursive: true, withFileTypes: true })) {
        if (!each.isFile()) continue;
        const kept = await readFile(join(each.parentPath, each.name));
        expect(kept.includes(SAID), each.name).toBe(false);
      }
    }
  });

  // protects=a page the model's safety rules won't judge is asked about once: the check goes on with every other page, their results stay, the reason is told, and another program finishes that page alone; fails_when=each run in turn draws the refused page and ends on it, the rest stays unchecked, or the check asks the same page again
  it("goes on past a page the model's safety rules refuse", async () => {
    const refusedLine = LINES[0] ?? "";
    const drawn: { client: string; lines: string[] }[] = [];
    const { core, mindId, ended, marks } = await written(
      runner(async (agent, request) => {
        const mindId = mindIdOf(request);
        let { given } = await called(agent, "check_mind_yourself", { mindId });
        while ((given.sentences ?? []).length > 0 && given.task) {
          const lines = (given.sentences ?? []).map(({ text }) => text);
          drawn.push({ client: request.client, lines });
          if (request.client === "claude-code" && lines.includes(refusedLine))
            return { kind: "failed", reason: "safety" };
          const results = supportedFrom(given);
          ({ given } = await called(agent, "report_check", { mindId, task: given.task, results }));
        }
        return { kind: "finished", reply: "" };
      }).adapter,
      LINES,
    );
    const item = { kind: "note", mindId } as const;
    await core.checkItem({ item });
    const [end] = await ended();
    expect(end).toMatchObject({ outcome: "failed", problem: "safety", marked: true });
    expect(drawn.flatMap(({ lines }) => lines).sort()).toEqual([...LINES].sort());
    const page = drawn.find(({ lines }) => lines.includes(refusedLine))?.lines ?? [];
    expect((await marks()).map(([text]) => text).sort()).toEqual(
      LINES.filter((line) => !page.includes(line)).sort(),
    );

    const [claude] = (await core.getAgents()).pairings;
    const { pairing: codex } = await core.connectAgent({
      name: "ChatGPT",
      client: "codex",
      folderIds: claude?.folderIds ?? [],
      propose: false,
    });
    await core.checkItem({ item, pairingId: codex.id });
    await vi.waitFor(async () => expect(await ended()).toHaveLength(2), { timeout: 30_000 });
    expect((await ended())[1]).toMatchObject({ outcome: "landed" });
    const finished = drawn.filter(({ client }) => client === "codex").flatMap((run) => run.lines);
    expect(finished.sort()).toEqual([...page].sort());
    expect(await marks()).toHaveLength(LINES.length);
  });

  // protects=a long Note whose every page is refused stops after three with no result, one more only when it was already asked, says why, and leaves every sentence to another program or a next press; fails_when=it asks page after page to the end and uses up the User's plan for nothing
  it("asks no more pages once three were refused and nothing landed", async () => {
    const pages: string[][] = [];
    const { core, mindId, ended, marks } = await written(
      runner(async (agent, request) => {
        const { given } = await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) });
        const page = (given.sentences ?? []).map(({ text }) => text);
        if (page.length > 0) pages.push(page);
        return { kind: "failed", reason: "safety" };
      }).adapter,
      LOG,
    );
    const item = { kind: "note", mindId } as const;
    await core.checkItem({ item });
    const [end] = await ended();
    expect(end).toMatchObject({ outcome: "failed", problem: "safety" });
    expect(end?.marked).toBeUndefined();
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(pages.length).toBeLessThanOrEqual(4);
    expect(pages.flat().length).toBeLessThan(LOG.length);
    expect(await marks()).toEqual([]);
  });

  // protects=three refused pages don't stop a check that has a result: it goes on with every page left; fails_when=a long file with three pages about an illness loses the rest of its check
  it("goes on past three refused pages once a page landed", async () => {
    const refused: string[] = [];
    const left: string[] = [];
    let landed = false;
    const { core, mindId, ended, marks } = await written(
      runner(async (agent, request) => {
        const mindId = mindIdOf(request);
        let { given } = await called(agent, "check_mind_yourself", { mindId });
        while ((given.sentences ?? []).length > 0 && given.task) {
          if (landed && refused.length < 3) {
            refused.push(given.task);
            left.push(...(given.sentences ?? []).map(({ text }) => text));
            return { kind: "failed", reason: "safety" };
          }
          landed = true;
          const results = supportedFrom(given);
          ({ given } = await called(agent, "report_check", { mindId, task: given.task, results }));
        }
        return { kind: "finished", reply: "" };
      }).adapter,
      LOG,
    );
    await core.checkItem({ item: { kind: "note", mindId } });
    expect((await ended())[0]).toMatchObject({ problem: "safety", marked: true });
    expect(refused).toHaveLength(3);
    expect((await marks()).map(([text]) => text).sort()).toEqual(
      LOG.filter((line) => !left.includes(line)).sort(),
    );
  });

  // protects=a check whose every page is refused, or refused before it was given any, ends and says so; fails_when=it starts one program after another for ever
  it.each([true, false])("ends when all of it is refused (given a page: %s)", async (page) => {
    const drawn: string[] = [];
    const { adapter, runs } = runner(async (agent, request) => {
      if (page) {
        const mindId = mindIdOf(request);
        const { given } = await called(agent, "check_mind_yourself", { mindId });
        drawn.push(...(given.sentences ?? []).map(({ text }) => text));
      }
      return { kind: "failed", reason: "safety" };
    });
    const { core, mindId, ended, marks } = await written(adapter, LINES);
    await core.checkItem({ item: { kind: "note", mindId } });
    expect(await ended()).toMatchObject([{ outcome: "failed", problem: "safety" }]);
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(await marks()).toEqual([]);
    expect(runs.length).toBeLessThanOrEqual(8);
  });

  // protects=a program with no background Check that its limit stops halfway through a Note ends the Check as the others do, its results kept, the limit told, and a second press asks about the rest alone; fails_when=the button goes back to Check as if nothing was wrong, or the rest reads as checked
  it("says so when Antigravity stops halfway through a Note", async () => {
    const asked: number[] = [];
    const { adapter } = makeRunner(async (agent, request) => {
      const offer = offerIn(request);
      if (!offer) throw new Error("No sentences were given.");
      asked.push(offer.sentences.length);
      const first = asked.length === 1;
      await reportSupported(
        agent,
        first ? { ...offer, sentences: offer.sentences.slice(0, 1) } : offer,
        request,
      );
      return first
        ? { kind: "failed", reason: "plan-limit", limit: { kind: "plan" } }
        : { kind: "finished", reply: "Checked." };
    });
    const { core, mindId, press, ends } = await antigravityNote(adapter);
    await press();
    await vi.waitFor(() => expect(ends).toHaveLength(1), { timeout: 30_000 });
    expect(ends[0]).toMatchObject({
      outcome: "failed",
      problem: "plan-limit",
      marked: true,
      limit: { kind: "plan" },
    });
    const item = { kind: "note", mindId } as const;
    expect(await core.checkStates([item])).toMatchObject([{ kind: "checked", partly: true }]);
    await press();
    await vi.waitFor(() => expect(ends).toHaveLength(2), { timeout: 30_000 });
    expect(ends[1]).toMatchObject({ outcome: "landed", problem: null });
    expect((await core.checkStates([item]))[0]).not.toHaveProperty("partly");
    expect(asked).toEqual([2, 1]);
  });

  // protects=only a program that is installed, connected and may read the item is offered, in Settings' order; fails_when=a press is offered that can only fail
  it("offers only programs that can check the Note", async () => {
    const installed = new Set<string>(["claude-code", "codex"]);
    const { adapter } = makeRunner(() => Promise.reject(new Error("unused")), {
      installed: (client) => installed.has(client),
    });
    const { core, mindId } = await written(adapter, LINES.slice(0, 2));
    const elsewhere = await core.createLibraryGroup({ name: "Inland", description: "" });
    const { pairing } = await core.connectAgent({
      name: "ChatGPT",
      client: "codex",
      folderIds: [elsewhere.id],
      propose: false,
    });
    const offered = async () =>
      (await core.listItemCheckers({ kind: "note", mindId })).map(({ client }) => client);
    expect(await offered()).toEqual(["claude-code"]);
    const [claude] = (await core.getAgents()).pairings.filter((each) => each.id !== pairing.id);
    await core.updateAgent(pairing.id, { folderIds: claude?.folderIds ?? [] });
    expect(await offered()).toEqual(["claude-code", "codex"]);
    installed.delete("claude-code");
    expect(await offered()).toEqual(["codex"]);
  });
});

describe("a check's program that says nothing (#4995)", () => {
  afterEach(() => void vi.useRealTimers());

  // protects=after a minute with nothing at all from the program the card is told once, and told again when anything comes; a wait on one of our own Tools isn't the program's silence; fails_when=the User watches a dead check with no word, or a slow Tool of ours reads as the program's fault
  it("is told after a minute, and that it came back", () => {
    vi.useFakeTimers();
    const told: ProgramQuiet[] = [];
    const watch = createCheckQuiet((quiet) => told.push(quiet));
    onTestFinished(() => watch.end());
    watch.heard(1);
    vi.advanceTimersByTime(CHECK_QUIET_MS - 1);
    watch.heard(1, { kind: "heard" });
    vi.advanceTimersByTime(CHECK_QUIET_MS - 1);
    expect(told).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(told).toEqual([true]);
    vi.advanceTimersByTime(CHECK_QUIET_MS * 3);
    expect(told).toEqual([true]);
    watch.heard(1, { kind: "heard" });
    expect(told).toEqual([true, false]);

    watch.heard(1, { kind: "tool", id: "1", name: "search" });
    vi.advanceTimersByTime(CHECK_QUIET_MS * 2);
    expect(told).toEqual([true, false]);
    watch.heard(1, { kind: "tool", id: "1", name: "search", done: true });
    vi.advanceTimersByTime(CHECK_QUIET_MS);
    expect(told).toEqual([true, false, true]);
    watch.end();
  });

  // protects=a run that can't reach its AI service is told at once, over the minute's silence, and taken back when it does or the run is over; fails_when=the card shows a check at work while its program only retries, or keeps the notice after the run ended
  it("tells a run that can't reach its service, until it does", () => {
    vi.useFakeTimers();
    const told: ProgramQuiet[] = [];
    const watch = createCheckQuiet((quiet) => told.push(quiet));
    onTestFinished(() => watch.end());
    watch.heard(1);
    watch.heard(1, { kind: "unreached", now: true });
    expect(told).toEqual(["unreached"]);
    vi.advanceTimersByTime(CHECK_QUIET_MS * 2);
    expect(told).toEqual(["unreached"]);
    watch.heard(1, { kind: "unreached", now: false });
    expect(told).toEqual(["unreached", false]);
    watch.heard(2, { kind: "unreached", now: true });
    watch.settled(2);
    expect(told).toEqual(["unreached", false, "unreached", false]);
  });

  // protects=one run's Tool that ended, or a run that is over, says nothing of the Tool another run waits on; fails_when=the card calls the program silent while a Tool of ours is at work, or a run that died with a call open hides every later silence
  it("keeps each run's own Tools", () => {
    vi.useFakeTimers();
    const told: ProgramQuiet[] = [];
    const watch = createCheckQuiet((quiet) => told.push(quiet));
    onTestFinished(() => watch.end());
    watch.heard(1, { kind: "tool", id: "a", name: "search" });
    watch.heard(2, { kind: "tool", id: "b", name: "search" });
    watch.heard(1, { kind: "tool", id: "a", name: "search", done: true });
    vi.advanceTimersByTime(CHECK_QUIET_MS);
    expect(told).toEqual([]);
    watch.settled(2);
    watch.heard(1, { kind: "heard" });
    vi.advanceTimersByTime(CHECK_QUIET_MS);
    expect(told).toEqual([true]);
  });
});
