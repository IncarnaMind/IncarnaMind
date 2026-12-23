/**
 * How many of the User's AI programs the checks run at once in all (#5036), and which check gets
 * one next. The runner stands in for the command line: a program runs until the test ends it.
 */
import { describe, expect, it, vi } from "vitest";
import type { OwnAiEnd, OwnAiRunner } from "../../src/core/adapters";
import type { RunCall } from "../../src/core/agents/askedChecks";
import { checkProgramsAtOnce } from "../../src/core/agents/checkPlaces";
import { createOwnAiChecks } from "../../src/core/agents/ownRun";
import type { AgentPairing, OwnAiCheckEnd } from "../../src/core/api";

const PAIRING: AgentPairing = {
  id: "pairing-1",
  name: "Claude Code",
  folderIds: [],
  client: "claude-code",
  propose: false,
  lastUsedAt: null,
  createdAt: "2026-12-23T00:00:00.000Z",
};
const FINISHED: OwnAiEnd = { kind: "finished", reply: "" };

interface Program {
  item: string;
  judges(id: string): void;
  ends(end: OwnAiEnd | Error): void;
}

function checksWith(options: { mostPrograms?: number; checkMs?: number } = {}) {
  const programs = new Set<Program>();
  const calls: ((call: RunCall) => void)[] = [];
  const ended: OwnAiCheckEnd[] = [];
  /** The sentences of an item no program has drawn yet: 60 of each until the test says. */
  const pending = new Map<string, number>();
  const runner: OwnAiRunner = {
    installed: async () => true,
    choosesModes: () => false,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    run: (request) => {
      const called = calls.at(-1);
      return new Promise<OwnAiEnd>((resolve, reject) => {
        const program: Program = {
          item: request.server.args[0] ?? "",
          judges: (id) =>
            called?.({
              tool: "report_check",
              summary: "Tides",
              outcome: "done",
              problem: null,
              count: 1,
              documentIds: [],
              effects: [],
              checkReport: { verdicts: [{ id, verdict: "supported" }] },
            } as unknown as RunCall),
          ends: (end) => {
            programs.delete(program);
            if (end instanceof Error) reject(end);
            else resolve(end);
          },
        };
        programs.add(program);
        request.signal.addEventListener("abort", () =>
          program.ends({ kind: "failed", reason: "other" }),
        );
        request.started?.();
      });
    },
  };
  const grant = (item: string, onCall: ((call: RunCall) => void) | undefined) => {
    calls.push(onCall ?? (() => undefined));
    return {
      launch: { command: "incarnamind", args: [item], env: {} },
      end: async () => undefined,
    };
  };
  const checks = createOwnAiChecks({
    runner,
    askable: () => [PAIRING],
    checkGrant: (_pairingId, mindId, _stopped, _share, onCall) => grant(mindId, onCall),
    replyCheckGrant: (_pairingId, turnId, _mindId, _stopped, onCall) => grant(turnId, onCall),
    consented: async () => true,
    heldBack: () => null,
    emptyScope: () => null,
    toJudge: () => 60,
    progress: (mindId) => ({ done: 0, total: 60, pending: pending.get(mindId) ?? 60 }),
    onReachChange: () => () => undefined,
    ended: (end) => ended.push(end),
    titleOf: () => "Tides",
    lifetime: new AbortController().signal,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...options,
  });
  const running = (...items: string[]) =>
    items.map((item) => [...programs].filter((each) => each.item === item).length);
  return {
    checks,
    ended,
    pending,
    running,
    of: (item: string): Program => {
      const found = [...programs].find((each) => each.item === item);
      if (!found) throw new Error(`No program of ${item} runs.`);
      return found;
    },
    settled: () => new Promise((resolve) => setTimeout(resolve, 20)),
  };
}

describe("the programs of several checks at once (#5036)", () => {
  // protects=one check, and two at once, start every program they want, and a third starts at once with its first; fails_when=a check alone is held back, or the third waits with none and looks stuck
  it("starts every check at once, and no more than eight programs beside the first of each", async () => {
    const { checks, running } = checksWith();
    await checks.check("report");
    expect(running("report")).toEqual([4]);
    await checks.check("workbook");
    expect(running("report", "workbook")).toEqual([4, 4]);
    expect(await checks.check("deck")).toMatchObject({ kind: "started" });
    expect(running("report", "workbook", "deck")).toEqual([4, 4, 1]);
  });

  // protects=on a computer with 8 GB of memory or less all checks run four programs in all; fails_when=three checks start more there, or one alone is slower than it was
  it("runs four in all on a computer with 8 GB of memory or less", async () => {
    const gib = 1024 ** 3;
    expect([7.8, 8, 16].map((each) => checkProgramsAtOnce(each * gib))).toEqual([4, 4, 8]);
    const { checks, running, of, settled } = checksWith({ mostPrograms: 4 });
    await checks.check("report");
    expect(running("report")).toEqual([4]);
    await checks.check("workbook");
    expect(running("report", "workbook")).toEqual([4, 1]);
    of("report").ends(FINISHED);
    of("report").ends(FINISHED);
    await settled();
    expect(running("report", "workbook")).toEqual([2, 2]);
  });

  // protects=a program that ends gives its place to the check with the fewest running, whoever asked first; fails_when=the first check keeps its share full while another stays at one
  it("gives a free place to the check with the fewest programs", async () => {
    const { checks, running, of, settled } = checksWith({ mostPrograms: 6 });
    for (const item of ["report", "workbook", "deck"]) await checks.check(item);
    expect(running("report", "workbook", "deck")).toEqual([4, 2, 1]);
    of("report").ends(FINISHED);
    of("report").ends(FINISHED);
    await settled();
    expect(running("report", "workbook", "deck")).toEqual([2, 2, 2]);
  });

  // protects=a place comes back however its program ends, so a later check gets all it wants; fails_when=a crash, a sign-out, the plan's limit or an ordinary end keeps the place, and every later check is slower without a word
  it.each<[string, OwnAiEnd | Error]>([
    ["finishes", FINISHED],
    ["crashes", new Error("The program was killed.")],
    ["is signed out", { kind: "failed", reason: "signed-out" }],
    ["reaches the plan's limit", { kind: "failed", reason: "plan-limit" }],
  ])("gives the places back when a program %s", async (_name, end) => {
    const { checks, running, of, pending, settled, ended } = checksWith({ mostPrograms: 4 });
    await checks.check("report");
    await checks.check("deck");
    for (let each = 0; each < 2; each += 1) of("report").ends(end);
    await settled();
    expect(running("report", "deck")).toEqual([2, 2]);
    pending.set("report", 0);
    for (let each = 0; each < 2; each += 1) of("report").ends(end);
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    await settled();
    expect(running("report", "deck")).toEqual([0, 4]);
  });

  // protects=Stop frees the check's places at once for the others, and drops the programs it still waited for; fails_when=a stopped check starts another program later, or the others stay slow
  it("frees a stopped check's places, and starts nothing more for it", async () => {
    const { checks, running, of, settled, ended } = checksWith({ mostPrograms: 4 });
    await checks.check("report");
    await checks.check("deck");
    await checks.check("workbook");
    expect(running("report", "deck", "workbook")).toEqual([4, 1, 1]);
    checks.stop("deck");
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    for (let each = 0; each < 3; each += 1) of("report").ends(FINISHED);
    await settled();
    expect(running("report", "deck", "workbook")).toEqual([1, 0, 3]);
    checks.stop("report");
    await settled();
    expect(running("report", "deck", "workbook")).toEqual([0, 0, 4]);
  });

  // protects=a check goes on past its time while it waits for places, as long as its first program finds something; fails_when=waiting for a place counts as a check that gets nowhere
  it("doesn't count the wait for a place against the check's time", async () => {
    const { checks, running, of, ended } = checksWith({ mostPrograms: 4, checkMs: 240 });
    await checks.check("report");
    await checks.check("deck");
    for (let at = 0; at < 12; at += 1) {
      of("report").judges(`report-${at}`);
      of("deck").judges(`deck-${at}`);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    expect(ended).toEqual([]);
    expect(running("report", "deck")).toEqual([4, 1]);
  });

  // protects=no program starts for a check whose sentences are all being judged already; fails_when=a free place starts one that has nothing to do and spends the User's plan
  it("starts none for a check with nothing left to hand out", async () => {
    const { checks, running, of, pending, settled } = checksWith({ mostPrograms: 4 });
    await checks.check("report");
    await checks.check("deck");
    pending.set("deck", 0);
    for (let each = 0; each < 3; each += 1) of("report").ends(FINISHED);
    await settled();
    expect(running("report", "deck")).toEqual([1, 1]);
  });

  // protects=checking an answer neither waits for a place nor takes one; fails_when=it waits behind the checks, or slows the next one
  it("leaves the check of an answer out of the count", async () => {
    const { checks, running } = checksWith({ mostPrograms: 4 });
    await checks.checkReply({ turnId: "answer", conversationId: "talk", mindId: "note" });
    await checks.check("report");
    expect(running("answer", "report")).toEqual([1, 4]);
    await checks.checkReply({ turnId: "next", conversationId: "talk", mindId: "note" });
    expect(running("next")).toEqual([1]);
  });
});
