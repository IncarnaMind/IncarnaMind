/**
 * Where a program keeps a session's instructions as its own, a whole check's rules go there once and
 * each page names them, cut as when it brought them (#4036).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { sessionPageRules, sessionRules } from "../../src/core/agents/checkSessionRules";
import { howToJudge, type JudgingRules, rulesText } from "../../src/core/agents/ownCheck";
import { buildAgentShim } from "../helpers/agents";
import { untilStopped } from "../helpers/checkInConversation";
import { type Agent, called, type Given, mindIdOf, runner, written } from "../helpers/ownRunShared";

const RULES = "Judge every sentence below by these rules";
const NAMED = "IncarnaMind's rules for judging sentences";

const LOG = Array.from(
  { length: 60 },
  (_, at) =>
    `Station ${at + 1} logged ${at + 11} high tides in March, ${"with the gauge read at dawn and dusk on the north quay ".repeat(6)}by the keeper.`,
);
const LINES = LOG.slice(0, 15);

const reported = (agent: Agent, mindId: string, given: Given) =>
  called(agent, "report_check", {
    mindId,
    task: given.task,
    results: (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", cites: [] })),
  });

const textsOf = (given: Given) => (given.sentences ?? []).map(({ text }) => text);

/** One session's pages to the last, and the instructions it began with. */
async function pagesOf(options?: { rulesOnPages: boolean }) {
  const pages: Given[] = [];
  const run = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let next = (await called(agent, "check_mind_yourself", { mindId })).given;
    while ((next.sentences ?? []).length > 0) {
      pages.push(next);
      next = (await reported(agent, mindId, next)).given;
    }
    return { kind: "finished", reply: "" };
  }, options);
  const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
  try {
    await core.checkWithOwnAi(mindId);
    await ended();
    return { pages, runs: run.runs, folderId: (await core.listMinds())[0]?.folderId ?? null };
  } finally {
    await core.close();
  }
}

describe("a whole check's rules in the session's own instructions (#4036)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=a session has the same rules, word for word, in its instructions instead of on every page, and each page gives the sentences and Passages it would give with the rules on it; fails_when=a page still brings the rules, names none, or is cut otherwise, or the instructions hold other rules than a page did
  it("gives the rules once, with pages cut as when each brought them", async () => {
    const [once, each] = await Promise.all([pagesOf(), pagesOf({ rulesOnPages: true })]);
    expect(once.runs).toHaveLength(1);
    expect(once.runs[0]?.rules?.text).toContain(howToJudge(once.folderId, true, true));
    expect(each.pages.length).toBeGreaterThan(2);
    expect(once.pages.map(textsOf)).toEqual(each.pages.map(textsOf));
    expect(once.pages.map((page) => page.passages?.length)).toEqual(
      each.pages.map((page) => page.passages?.length),
    );
    for (const page of each.pages) expect(page.how).toContain(RULES);
    for (const page of once.pages) {
      expect(page.how).toContain(NAMED);
      expect(page.how).not.toContain(RULES);
      expect(Buffer.byteLength(page.how ?? "")).toBeLessThan(1_500);
    }
  }, 180_000);

  // protects=a model that no longer has the rules gets them whole with the page's sentences by one call with its task, and the pages after it name them again; fails_when=that call names the rules instead of giving them, or gives other sentences
  it("gives the rules back whole to a call with the page's task", async () => {
    const seen: Given[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const first = (await called(agent, "check_mind_yourself", { mindId })).given;
      const again = (await called(agent, "check_mind_yourself", { mindId, task: first.task }))
        .given;
      seen.push(first, again, (await reported(agent, mindId, again)).given);
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    try {
      await core.checkWithOwnAi(mindId);
      await ended();
      const [first, again, after] = seen;
      expect(first?.how).not.toContain(RULES);
      expect(again?.how).toContain(RULES);
      expect(textsOf(again ?? {})).toEqual(expect.arrayContaining(textsOf(first ?? {})));
      expect(after?.how).toContain(NAMED);
      expect(after?.how).not.toContain(RULES);
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a check carried on after Stop begins its new session with the rules, and its first page only names them; fails_when=the new session has them in neither its instructions nor its pages
  it("gives the rules to the session that carries a stopped check on", async () => {
    const seen: Given[] = [];
    let reportedOnce: () => void = () => undefined;
    const firstReported = new Promise<void>((resolve) => {
      reportedOnce = resolve;
    });
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const page = (await called(agent, "check_mind_yourself", { mindId })).given;
      seen.push(page);
      await reported(agent, mindId, page);
      if (seen.length > 1) return { kind: "finished", reply: "" };
      reportedOnce();
      return untilStopped(request);
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    try {
      await core.checkWithOwnAi(mindId);
      await firstReported;
      await core.stopOwnAiCheck(mindId);
      expect((await ended()).at(-1)?.outcome).toBe("stopped");
      await core.checkWithOwnAi(mindId);
      await expect.poll(() => seen.length, { timeout: 30_000 }).toBe(2);
      expect(run.runs[1]?.rules?.text).toBe(run.runs[0]?.rules?.text);
      expect(run.runs[1]?.rules?.text).toContain(RULES);
      expect(seen[1]?.how).toContain(NAMED);
      expect(seen[1]?.how).not.toContain(RULES);
      expect(textsOf(seen[1] ?? {})).not.toEqual(textsOf(seen[0] ?? {}));
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=a Note moved to another Folder while it is checked gets that Folder's rules on its pages, as the instructions send searches to the first; fails_when=a page after the move only names the instructions' rules
  it("brings the rules on the page when the instructions hold another Folder's", async () => {
    let move: () => Promise<unknown> = async () => undefined;
    const seen: Given[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const first = (await called(agent, "check_mind_yourself", { mindId })).given;
      await move();
      seen.push(first, (await reported(agent, mindId, first)).given);
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, LINES, { log: LOG });
    try {
      const other = await core.createLibraryGroup({ name: "Inland", description: "" });
      const [log] = await core.listDocuments();
      if (!log) throw new Error("The log isn't there.");
      await core.assignDocumentGroup(log.id, other.id);
      const [agent] = (await core.getAgents()).pairings;
      if (!agent) throw new Error("No AI is connected.");
      await core.updateAgent(agent.id, { folderIds: [...(agent.folderIds ?? []), other.id] });
      move = () => core.moveToFolder({ mindIds: [mindId], folderId: other.id });
      await core.checkWithOwnAi(mindId);
      await ended();
      expect(seen[0]?.how).not.toContain(RULES);
      expect(seen[1]?.how).toContain(RULES);
      expect(seen[1]?.how).toContain(other.id);
    } finally {
      await core.close();
    }
  }, 180_000);

  // protects=whatever a page's rules say that the instructions' don't is on the page itself; fails_when=a line only some pages need is in neither
  it("keeps on the page every line the instructions don't have", () => {
    const { held, text } = sessionRules("f1");
    const need: JudgingRules = {
      given: true,
      folderId: "f1",
      framed: true,
      opening: true,
      sums: true,
      clauses: true,
      firstRow: true,
      sheets: true,
      notRead: true,
      rows: true,
      languages: "English and Chinese",
    };
    const page = sessionPageRules(held, need) ?? "";
    const missing = rulesText(need)
      .split("\n")
      .filter((line) => !text.includes(line) && !page.includes(line));
    // The report's own line: what the page adds to it stands on the page's.
    expect(missing.map((line) => line.slice(0, 24))).toEqual(["Then call `report_check`"]);
    for (const asked of ["`rows` (for each row", "`opening: true`", "`doesntAddUp`"]) {
      expect(page.slice(page.lastIndexOf("\n"))).toContain(asked);
    }
    expect(sessionPageRules(held, { ...need, folderId: "f2" })).toBeUndefined();
    expect(sessionPageRules(held, { ...need, given: false })).toBeUndefined();
    expect(sessionPageRules(undefined, need)).toBeUndefined();
  });
});
