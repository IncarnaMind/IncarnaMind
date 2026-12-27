/**
 * How a long Note's check on the User's own Claude Code ends and what it leaves (#3946): whatever
 * stops its runs, the Note's button and card count every sentence of the check still without a
 * result; a sentence's number names one sentence in the whole check, and a report meant for
 * another task lands nothing; a sentence is with one run at a time.
 */

import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { editMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";
import {
  type Agent,
  called,
  type Given,
  gate,
  judging,
  LOG,
  mindIdOf,
  type RunEnd,
  type RunRequest,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

const COPY_OF_FIRST = LOG[0] ?? "";

const aborted = (request: RunRequest) =>
  new Promise<void>((resolve) => {
    if (request.signal.aborted) resolve();
    request.signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** Reports a draw's sentences, each supported by its own quote; the result's next draw. */
async function report(agent: Agent, mindId: string, given: Given) {
  return called(agent, "report_check", {
    mindId,
    task: given.task,
    results: supportedFrom(given),
  });
}

/** A run that reports its first draw only, then waits for `until` before it ends as `end`. */
const firstOnly =
  (
    until: () => Promise<void> = async () => undefined,
    end: RunEnd = { kind: "finished", reply: "" },
  ) =>
  async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
    const mindId = mindIdOf(request);
    const { given } = await called(agent, "check_mind_yourself", { mindId });
    await report(agent, mindId, given);
    await until();
    return end;
  };

/**
 * A Note of six sentences, the first three on the stations' log and the rest on a tides log, whose
 * check's one run gives the stations' log a new version after its first report and, `again`, once
 * more once nothing is left, and then draws again: each draw's sentences, and the Note after.
 */
async function sourceChangedMidCheck(again: boolean) {
  const lines = LOG.slice(0, 6);
  const drawn: string[][] = [];
  let newVersion = async () => undefined;
  const run = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let { given } = await called(agent, "check_mind_yourself", { mindId });
    while ((given.sentences ?? []).length > 0) {
      drawn.push((given.sentences ?? []).map((each) => each.text));
      const next = (await report(agent, mindId, given)).given;
      if (drawn.length === 1) await newVersion();
      given = next;
    }
    if (again) {
      await newVersion();
      const more = (await called(agent, "check_mind_yourself", { mindId })).given;
      drawn.push((more.sentences ?? []).map((each) => each.text));
    }
    return { kind: "finished", reply: "" };
  });
  const { core, mindId, ended } = await written(run.adapter, lines, { log: lines.slice(0, 3) });
  const folderId = (await core.listMinds()).find((each) => each.id === mindId)?.folderId;
  const [tides] = await addAndProcess(core, [
    await writeSourceFile(
      await createSourceFolder(),
      "Tides.md",
      ["# Tides", "", ...lines.slice(3)].join("\n\n"),
    ),
  ]);
  if (!tides || !folderId) throw new Error("The tides log wasn't added.");
  await core.assignDocumentGroup(tides.id, folderId);
  const stations = (await core.listDocuments()).find((each) => each.id !== tides.id);
  if (!stations) throw new Error("The stations' log is missing.");
  let versions = 0;
  newVersion = async () => {
    versions += 1;
    const before = (await core.listDocuments()).find((each) => each.id === stations.id);
    const added = `Station ${70 + versions} logged ${80 + versions} high tides in March.`;
    await writeFile(stations.path, ["# Stations", "", ...lines.slice(0, 3), added].join("\n\n"));
    await core.reconcileDocuments();
    await waitForDocuments(core, (documents) => {
      const now = documents.find((each) => each.id === stations.id);
      expect(now?.contentHash).not.toBe(before?.contentHash);
      expect(now?.status).toBe("ready");
    });
  };
  await core.checkWithOwnAi(mindId);
  const end = (await ended())[0];
  const view = await noteCheckView(core, mindId);
  return { lines, drawn, end, view };
}

/** Waits until `count()` reaches `at`. */
const reaching = (count: () => number, at: number) =>
  expect.poll(count, { timeout: 20_000 }).toBeGreaterThanOrEqual(at);

describe("a long Note's check on the User's own Claude Code, as it ends (#3946)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=Stop while runs go leaves the Note's button and card counting every sentence the check didn't judge, and a run's report after Stop lands nothing; fails_when=the Note reads Checked with sentences never judged, or a report after Stop lands
  it("counts what is left after Stop with runs going, and lands no report after it", async () => {
    let drew = 0;
    let reported = 0;
    const late: boolean[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      drew += 1;
      if (request === run.runs[0]) {
        await report(agent, mindId, given);
        reported += 1;
      }
      await aborted(request);
      if (request !== run.runs[0]) late.push((await report(agent, mindId, given)).refused);
      return { kind: "failed", reason: "other" };
    });
    const { core, mindId, ended, marks } = await written(run.adapter, LOG);

    await core.checkWithOwnAi(mindId);
    await reaching(() => drew, 4);
    await reaching(() => reported, 1);
    await core.stopOwnAiCheck(mindId);
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "stopped" })]);
    expect(late).toEqual([true, true, true]);
    expect((await marks()).map(([, state]) => state)).toEqual(Array(3).fill("supported"));
    const view = await noteCheckView(core, mindId);
    expect(view.button).toMatchObject({
      kind: "check",
      words: "Check",
      count: null,
      title: "57 sentences not checked yet",
    });
    expect(view.card).toMatchObject({ kind: "partly-checked", sentences: 57 });
  });

  // protects=quitting the app mid-check leaves the Note counting every sentence the check didn't judge when it opens again; fails_when=the reopened Note reads Checked with sentences never judged
  it("counts what is left after the app quits mid-check and opens again", async () => {
    let drew = 0;
    let reported = 0;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      drew += 1;
      if (request === run.runs[0]) {
        await report(agent, mindId, given);
        reported += 1;
      }
      await aborted(request);
      return { kind: "failed", reason: "other" };
    });
    const { core, dataDir, mindId, marks } = await written(run.adapter, LOG);

    await core.checkWithOwnAi(mindId);
    await reaching(() => drew, 4);
    await reaching(() => reported, 1);
    expect((await marks()).map(([, state]) => state)).toEqual(Array(3).fill("supported"));
    core.close();
    const reopened = startCore(dataDir);
    try {
      const view = await noteCheckView(reopened, mindId);
      expect(view.marks).toHaveLength(3);
      expect(view.button).toMatchObject({
        kind: "check",
        count: null,
        title: "57 sentences not checked yet",
      });
      expect(view.card).toMatchObject({ kind: "partly-checked", sentences: 57 });
    } finally {
      reopened.close();
    }
  });

  // protects=one run of four failing while the others judge the rest ends the check as failed, says its problem, and leaves the Note counting the sentences that run held; fails_when=the check reads landed or Checked with that run's sentences never judged
  it("says a failed run's problem and counts the sentences it held", async () => {
    // The runs start in any order: the failing run holds its three sentences only if it draws
    // them before the others judge the rest (#1741).
    const drawn = gate();
    const others = gate();
    let finished = 0;
    const run = runner(async (agent, request) => {
      if (request === run.runs[1]) {
        await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) });
        drawn.open();
        await others.shut;
        return { kind: "failed", reason: "service" };
      }
      await drawn.shut;
      const end = await judging({ drawn: [], bytes: [] })(agent, request);
      finished += 1;
      if (finished === 3) others.open();
      return end;
    });
    const { core, mindId, ended, marks } = await written(run.adapter, LOG);

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([
      expect.objectContaining({ outcome: "failed", problem: "service" }),
    ]);
    expect(run.runs).toHaveLength(4);
    expect((await marks()).filter(([, state]) => state === "supported")).toHaveLength(57);
    const view = await noteCheckView(core, mindId);
    expect(view.button).toMatchObject({
      kind: "check",
      count: null,
      title: "3 sentences not checked yet",
    });
    expect(view.card).toMatchObject({ kind: "partly-checked", sentences: 3 });
  });

  // protects=a run that ends at the plan's limit starts no further run, the plan limit is the problem shown though another run failed first, and the Note counts what is left; fails_when=runs go on after the plan's limit, the first failure is shown instead, or the Note reads Checked
  it("starts no run after the plan's limit, says it first, and counts what is left", async () => {
    const serviceEnded = gate();
    const limitEnded = gate();
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      if (request === run.runs[0]) {
        await called(agent, "check_mind_yourself", { mindId });
        setTimeout(serviceEnded.open, 50);
        return { kind: "failed", reason: "service" };
      }
      if (request === run.runs[3]) {
        await called(agent, "check_mind_yourself", { mindId });
        await serviceEnded.shut;
        setTimeout(limitEnded.open, 50);
        return { kind: "failed", reason: "plan-limit" };
      }
      return firstOnly(() => limitEnded.shut)(agent, request);
    });
    const { core, mindId, ended } = await written(run.adapter, LOG);

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([
      expect.objectContaining({ outcome: "failed", problem: "plan-limit" }),
    ]);
    expect(run.runs).toHaveLength(4);
    const view = await noteCheckView(core, mindId);
    expect(view.marks).toHaveLength(6);
    expect(view.button).toMatchObject({
      kind: "check",
      count: null,
      title: "54 sentences not checked yet",
    });
    expect(view.card).toMatchObject({ kind: "partly-checked", sentences: 54 });
  });

  // protects=one clock for the whole check: its runs side by side stop together when it runs out, the check fails for want of a new result, and the Note counts what is left; fails_when=each run keeps its own clock, the check reads stopped or Checked
  it("stops every run when the check's one clock runs out, and counts what is left", async () => {
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      if (request === run.runs[0]) await report(agent, mindId, given);
      await aborted(request);
      return { kind: "failed", reason: "other" };
    });
    const lines = LOG.slice(0, 20);
    const { core, mindId, ended } = await written(run.adapter, lines, {
      overrides: { ownAiCheckMs: 3_000 },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([
      expect.objectContaining({ outcome: "failed", problem: "no-new-results" }),
    ]);
    expect(run.runs).toHaveLength(2);
    const view = await noteCheckView(core, mindId);
    expect(view.marks).toHaveLength(3);
    expect(view.button).toMatchObject({
      kind: "check",
      count: null,
      title: "17 sentences not checked yet",
    });
  });

  // protects=a run whose check reached its time limit is told so on its next call, that what it reported stands and nothing more is taken; fails_when=the AI is told "The User stopped this request" though the User stopped nothing
  it("tells each run's AI that the check reached its time limit, not that the User stopped it", async () => {
    const told: string[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      const next = (await report(agent, mindId, given)).given;
      await aborted(request);
      const late = await report(agent, mindId, next);
      if (late.refused) told.push(late.text);
      return { kind: "failed", reason: "other" };
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 20), {
      overrides: { ownAiCheckMs: 3_000 },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([
      expect.objectContaining({ outcome: "failed", problem: "no-new-results" }),
    ]);
    expect(told).toEqual(run.runs.map(() => translate("en", "agents.problem.checkTimedOut")));
  });

  // protects=a check that judged every sentence before its one clock ran out is done, not timed out; fails_when=it reads "gave no new result for 15 minutes… Try again" with every sentence marked (#3955)
  it("lands a check that judged every sentence when its clock runs out", async () => {
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0) given = (await report(agent, mindId, given)).given;
      await aborted(request);
      return { kind: "failed", reason: "other" };
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 3), {
      overrides: { ownAiCheckMs: 3_000 },
    });

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    const view = await noteCheckView(core, mindId);
    expect(view.marks).toHaveLength(3);
    expect(view.button).toMatchObject({ kind: "checked" });
  });

  // protects=runs that each finish early leave their sentences to further runs, eight at most, and the Note counts what no run judged, drawn or never drawn; fails_when=more than eight runs start, sentences never drawn are left uncounted, or the Note reads Checked
  it("gives what runs left to further runs, eight in all, and counts the rest", async () => {
    const run = runner(firstOnly());
    const { core, mindId, ended } = await written(run.adapter, LOG);

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(run.runs).toHaveLength(8);
    const view = await noteCheckView(core, mindId);
    expect(view.marks).toHaveLength(24);
    expect(view.button).toMatchObject({
      kind: "check",
      count: null,
      title: "36 sentences not checked yet",
    });
    expect(view.card).toMatchObject({ kind: "partly-checked", sentences: 36 });
  });

  // protects=a second press while the runs go starts none beside them and the check still ends Checked; fails_when=a second press starts more runs or a second check
  it("starts no more runs at a second press while they go", async () => {
    const go = gate();
    const run = runner(async (agent, request) => {
      await go.shut;
      return judging({ drawn: [], bytes: [] })(agent, request);
    });
    const { core, mindId, ended } = await written(run.adapter, LOG.slice(0, 20));

    const first = await core.checkWithOwnAi(mindId);
    await reaching(() => run.runs.length, 2);
    const second = await core.checkWithOwnAi(mindId);
    expect(second).toEqual(first);
    go.open();
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed" })]);
    expect(run.runs).toHaveLength(2);
    const view = await noteCheckView(core, mindId);
    expect(view.button).toMatchObject({ kind: "checked" });
  });
});

describe("the reports of a long Note's check on the User's own Claude Code (#3946)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence's number names one sentence in the whole check, a report naming a number its task doesn't hold is refused whole in words that say which task gave which, and the ask to report a sentence again names its task, so no result lands on another sentence; fails_when=a second task numbers from 1 again, a result meant for the first task's sentence lands on the second's, or the ask names no task
  it("numbers sentences across the check and refuses a result meant for another task", async () => {
    const lines = LOG.slice(0, 10);
    const steps: { refused: boolean; text: string; given: Given }[] = [];
    let first: Given = {};
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      first = (await called(agent, "check_mind_yourself", { mindId })).given;
      const right = supportedFrom(first);
      const [one, two, three] = right;
      const once = await called(agent, "report_check", {
        mindId,
        task: first.task,
        results: [one, two],
      });
      steps.push(once);
      const next = once.given;
      steps.push(
        await called(agent, "report_check", { mindId, task: next.task, results: [three] }),
      );
      steps.push(
        await called(agent, "report_check", { mindId, task: first.task, results: [three] }),
      );
      steps.push(await report(agent, mindId, next));
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, quoted, progress } = await written(run.adapter, lines);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    const [once, wrong, again, last] = steps;
    expect(first.sentences?.map((each) => each.n)).toEqual([1, 2, 3]);
    expect(once?.given.unreported).toEqual([3]);
    expect(once?.given.next).toContain(`task ${first.task}`);
    const second = once?.given;
    expect(second?.sentences?.map((each) => each.n)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(wrong?.refused).toBe(true);
    expect(wrong?.text).toContain(`task ${second?.task} didn’t give sentence 3.`);
    expect(wrong?.text).toContain(`task ${first.task} gave sentences 1–3`);
    expect(wrong?.text).toContain(`task ${second?.task} gave sentences 4–10`);
    expect(again?.refused).toBe(false);
    expect(last?.refused).toBe(false);
    expect(await quoted()).toEqual(lines.map((line) => [line, line]));
    // The sentence its first report gave no result for isn't counted done until one lands.
    expect(progress.map(({ done, total }) => [done, total])).toEqual([
      [0, 10],
      [2, 10],
      [3, 10],
      [10, 10],
    ]);
  });

  // protects=the count is of sentences that carry a result, of those the Note still holds; fails_when=a deleted sentence stays in the total, or a reported sentence that landed nothing counts as done
  it("counts the sentences with a result, of those the Note still holds", async () => {
    const lines = LOG.slice(0, 14);
    let deleting: (() => void) | null = null;
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      const [one, two, three] = supportedFrom(given);
      const once = await called(agent, "report_check", {
        mindId,
        task: given.task,
        // A working IncarnaMind can't confirm lands no mark: reported, not done.
        results: [
          one,
          two,
          {
            ...three,
            working: {
              inputs: [{ name: "tides", value: 13, cite: "[cite:nowhere.1]" }],
              expression: "tides",
              figure: "13",
            },
          },
        ],
      });
      deleting?.();
      deleting = null;
      await called(agent, "report_check", { mindId, task: given.task, results: [three] });
      await report(agent, mindId, once.given);
      return { kind: "finished", reply: "" };
    });
    const { core, client, mindId, ended, progress } = await written(run.adapter, lines);
    // The last sentence, never drawn, goes from the Note while it is checked.
    deleting = () => editMind(client, (blocks) => blocks.slice(0, -1));

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([expect.objectContaining({ outcome: "landed" })]);
    expect(progress.map(({ done, total }) => [done, total])).toEqual([
      [0, 14],
      [2, 14],
      [3, 13],
      [13, 13],
    ]);
  });

  // protects=a sentence whose result needs a re-check once its Document changed mid-check is judged again in that check, and the Note ends checked; fails_when=it is never drawn again, counted as judged, and the check ends with it reading Needs re-check
  it("judges again a sentence whose Document changed after its result landed", async () => {
    const { lines, drawn, end, view } = await sourceChangedMidCheck(false);
    expect(end?.outcome).toBe("landed");
    expect(drawn).toEqual([lines.slice(0, 3), lines.slice(3), lines.slice(0, 3)]);
    expect(view.health.recheck).toEqual([]);
    expect(view.button).toMatchObject({ kind: "checked" });
  });

  // protects=a check judges a sentence again once at most for its Document's changes, so a Document changing all along can't keep a check going; fails_when=a second change draws it a third time
  it("judges a sentence again once in a check, leaving a second change's Needs re-check", async () => {
    const { lines, drawn, end, view } = await sourceChangedMidCheck(true);
    expect(end?.outcome).toBe("landed");
    expect(drawn).toEqual([lines.slice(0, 3), lines.slice(3), lines.slice(0, 3), []]);
    expect(view.health.recheck).toHaveLength(3);
  });

  // protects=a report naming a task this run wasn't given lands nothing, though it is another run's, and says which tasks are its own; fails_when=a run's report lands on sentences another run holds
  it("refuses a report on a task another run holds", async () => {
    const lines = LOG.slice(0, 20);
    let theirs: Given | null = null;
    const tries: { refused: boolean; text: string }[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      if (request === run.runs[0]) {
        theirs = (await called(agent, "check_mind_yourself", { mindId })).given;
        await reaching(() => tries.length, 2);
        let given = (await report(agent, mindId, theirs)).given;
        while ((given.sentences ?? []).length > 0)
          given = (await report(agent, mindId, given)).given;
        return { kind: "finished", reply: "" };
      }
      const mine = (await called(agent, "check_mind_yourself", { mindId })).given;
      await reaching(() => (theirs ? 1 : 0), 1);
      const other = theirs ?? {};
      tries.push(
        await called(agent, "report_check", {
          mindId,
          task: other.task,
          results: supportedFrom(mine).map((each, at) => ({
            ...each,
            n: other.sentences?.[at]?.n ?? each.n,
          })),
        }),
      );
      tries.push(
        await called(agent, "report_check", {
          mindId,
          task: "made-up",
          results: supportedFrom(mine),
        }),
      );
      let given = (await report(agent, mindId, mine)).given;
      while ((given.sentences ?? []).length > 0) given = (await report(agent, mindId, given)).given;
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, quoted } = await written(run.adapter, lines);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(tries.map((each) => each.refused)).toEqual([true, true]);
    expect(tries[0]?.text).toContain("isn’t one this check gave you");
    expect(await quoted()).toEqual(lines.map((line) => [line, line]));
  });

  // protects=a report again on a task already reported lands its results again and draws nothing more, so no sentence goes out twice; fails_when=a duplicate report draws a second task beside the one held
  it("draws nothing more for a report again on a task already reported", async () => {
    const lines = LOG.slice(0, 14);
    const drawn: string[][] = [];
    let duplicate: Given = {};
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      drawn.push((given.sentences ?? []).map((each) => each.text));
      const next = (await report(agent, mindId, given)).given;
      drawn.push((next.sentences ?? []).map((each) => each.text));
      duplicate = (await report(agent, mindId, given)).given;
      const after = (await report(agent, mindId, next)).given;
      drawn.push((after.sentences ?? []).map((each) => each.text));
      await report(agent, mindId, after);
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, marks } = await written(run.adapter, lines);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(duplicate.task).toBeUndefined();
    expect(duplicate.marked).toBe(3);
    expect(drawn.flat()).toEqual(lines);
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
  });

  // protects=a sentence edited while a run judges it is drawn again by one run, and the results of the others in its report stay (#4138); fails_when=the report is refused whole, a sentence is judged twice, or two runs judge one sentence
  it("asks an edited sentence alone again, and keeps each sentence with one run", async () => {
    const lines = LOG.slice(0, 20);
    const edited = "Station 1 logged 99 high tides in March.";
    let editing: (() => void) | null = null;
    const aDrew = gate();
    const bDrew = gate();
    const aReported = gate();
    const drawn: string[] = [];
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const first = request === run.runs[0];
      if (!first) await aDrew.shut;
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      const drew = first ? aDrew : bDrew;
      drew.open();
      if (first) {
        await bDrew.shut;
        editing?.();
      } else await aReported.shut;
      while ((given.sentences ?? []).length > 0) {
        drawn.push(...(given.sentences ?? []).map((each) => each.text));
        const reported = await report(agent, mindId, given);
        expect(reported.refused).toBe(false);
        given = reported.given;
        if (first) aReported.open();
      }
      return { kind: "finished", reply: "" };
    });
    const { core, client, mindId, ended, marks } = await written(run.adapter, lines);
    editing = () =>
      editMind(client, ([one, ...rest]) => [
        { ...one, content: [{ type: "text", text: edited }] },
        ...rest,
      ]);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect([...drawn].sort()).toEqual([...lines, edited].sort());
    expect(await marks()).toEqual([
      [edited, "unsupported"],
      ...lines.slice(1).map((line) => [line, "supported"]),
    ]);
  });

  // protects=every draw fits what a run can read, long Passages included: the sentences that don't fit go to the next draw, none twice and none lost; fails_when=a draw's result grows past what Claude Code reads inline, or a sentence left out of one draw is never given
  it("keeps every draw within what a run reads, giving what didn't fit to the next", async () => {
    const filler =
      "by the tide gauge on the harbour wall beside the lifeboat slip, read by hand at dawn and dusk by whoever keeps the station that week and written up in the ledger kept in the hut";
    const log = LOG.map(
      (line, at) =>
        `${line.slice(0, -1)}, ${filler}, ${filler}, ${filler}, ${filler}, reading ${at + 1} of the month.`,
    );
    const lines = log.slice(0, 15);
    const drawn = { drawn: [] as string[][], bytes: [] as number[] };
    const run = runner(judging(drawn));
    const { core, mindId, ended, marks } = await written(run.adapter, lines, {
      log,
      cited: true,
      program: "codex",
    });

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(Math.max(...drawn.bytes)).toBeLessThan(40_000);
    expect([...drawn.drawn.flat()].sort()).toEqual([...lines].sort());
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
    // One run: its second draw, with twelve left, didn't fit ten and gave the rest to the next.
    expect(run.runs).toHaveLength(1);
    expect(drawn.drawn[1]?.length).toBeLessThan(10);
  });

  // protects=a sentence too long to be shown with its Passages is given no [cite:…] for a quote whose Passage it wasn't shown, so the model cites only what it was sent; fails_when=the sentence's cited keeps the token of a dropped Passage
  it("gives a sentence too long for its Passages no [cite:…] of a Passage it wasn't shown", async () => {
    const filler =
      "by the tide gauge on the harbour wall beside the lifeboat slip, read by hand at dawn and dusk";
    const long = `${COPY_OF_FIRST.slice(0, -1)}, ${Array(140).fill(filler).join(", ")}.`;
    let given: Given = {};
    const run = runner(async (agent, request) => {
      given = (await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) })).given;
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, [long], {
      cited: true,
      quoting: () => COPY_OF_FIRST,
      program: "codex",
    });

    await core.checkWithOwnAi(mindId);
    await ended();
    const [sentence] = given.sentences ?? [];
    expect(sentence?.text).toBe(long);
    expect(sentence?.passages).toEqual([]);
    expect(given.passages).toEqual([]);
    expect(sentence?.cited).toBeUndefined();
  });

  it("judging helper ends its run after three refused report_check calls in a row and resets on a taken report", async () => {
    const outcomes = [true, true, false, true, true, true, false];
    let reports = 0;
    let draws = 0;
    const page = (n: number) => ({
      task: `task-${n}`,
      sentences: [{ n: 1, text: `Sentence ${n}.`, passages: ["p1"] }],
      passages: [{ ref: "p1", text: `[:1.1aa] Sentence ${n}.` }],
    });
    const agent = {
      async callTool({ name }: { name: string }) {
        if (name === "check_mind_yourself") {
          draws += 1;
          return { isError: false, structuredContent: page(draws), content: [{ text: "{}" }] };
        }
        const refused = outcomes[reports] ?? true;
        reports += 1;
        return refused
          ? { isError: true, content: [{ text: "Database is held." }] }
          : { isError: false, structuredContent: page(draws + 10), content: [{ text: "{}" }] };
      },
    } as unknown as Parameters<ReturnType<typeof judging>>[0];

    const log = { drawn: [] as string[][], bytes: [] as number[] };
    const result = await judging(log)(agent, {
      prompt: "Check this Note (mindId: m1)",
    } as Parameters<ReturnType<typeof judging>>[1]);
    expect(result).toEqual({ kind: "finished", reply: "" });
    expect(reports).toBe(6);
    expect(draws).toBe(5);
  });
});
