/**
 * A check's program is ended at the report that leaves it nothing to do, not answered (#4036):
 * answered, it sends its AI the whole session once more for a closing line nobody reads.
 */
import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { buildAgentShim } from "../helpers/agents";
import {
  type Agent,
  called,
  type Given,
  gate,
  LOG,
  mindIdOf,
  type RunEnd,
  type RunRequest,
  runner,
  STATIONS,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";
import { createOwnRunTraces } from "../helpers/ownRunTraces";

type Results = ReturnType<typeof supportedFrom>;

/**
 * Runs a check whose AI judges as `judged` says, page by page, and records what each run was
 * answered: `ended` where its program was ended instead.
 */
async function checked(
  lines: readonly string[],
  judged: (results: Results, page: number, given: Given) => Results = (results) => results,
  onRun?: (agent: Agent, request: RunRequest, run: number) => Promise<RunEnd | undefined>,
  traces = createOwnRunTraces(),
) {
  const told: (string | "ended")[][] = [];
  const doneAtEnd: number[] = [];
  const run = runner(
    async (agent, request) => {
      const at = run.runs.indexOf(request);
      const answers: string[] = [];
      told[at] = answers;
      request.signal.addEventListener("abort", () => {
        answers.push("ended");
        doneAtEnd.push(setup.progress.at(-1)?.done ?? 0);
      });
      const other = await onRun?.(agent, request, at);
      if (other) return other;
      const mindId = mindIdOf(request);
      let given = (await called(agent, "check_mind_yourself", { mindId })).given;
      for (let page = 1; (given.sentences ?? []).length > 0; page += 1) {
        let answer = await called(agent, "report_check", {
          mindId,
          task: given.task,
          results: judged(supportedFrom(given), page, given),
        });
        answers.push(answer.text);
        // Told of sentences to report again, the AI does.
        const again = new Set([
          ...(answer.given.unreported ?? []),
          ...(answer.given.unconfirmed ?? []),
        ]);
        if (again.size > 0) {
          const next = answer.given;
          answer = await called(agent, "report_check", {
            mindId,
            task: given.task,
            results: supportedFrom(given).filter(({ n }) => again.has(n)),
          });
          answers.push(answer.text);
          given = (next.sentences ?? []).length > 0 ? next : answer.given;
        } else {
          given = answer.given;
        }
      }
      return { kind: "finished", reply: "Done." };
    },
    { endsWhileWaiting: true },
  );
  const logged: string[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event) => logged.push(event),
    error: (event) => logged.push(event),
  };
  const setup = await written(run.adapter, lines, {
    overrides: { log, requestTraces: traces.store },
  });
  onTestFinished(() => setup.core.close());
  await setup.core.checkWithOwnAi(setup.mindId);
  const ends = await setup.ended();
  return { ...setup, ends, run, told, doneAtEnd, logged, events: traces.events };
}

const supported = (marks: unknown[][]) => marks.filter(([, state]) => state === "supported").length;

describe("a check's last report", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=each run's program is ended at the report that leaves it nothing, with every result saved and shown first, and nothing says it stopped or failed; fails_when=a last report is answered, a mark is missing at the end, or the end reads as a stop
  it("ends each program, unanswered, once its marks are saved and shown", async () => {
    const { ends, told, marks, doneAtEnd, logged, events } = await checked(LOG);

    expect(ends).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(supported(await marks())).toBe(60);
    expect(told.map((answers) => answers.at(-1))).toEqual(told.map(() => "ended"));
    expect(told.flat().filter((answer) => answer === "ended")).toHaveLength(told.length);
    expect(Math.max(...doneAtEnd)).toBe(60);
    expect(logged).toEqual([]);
    const runEnds = events.filter(({ event }) => event === "run.end");
    expect(runEnds.map(({ data }) => data)).toEqual(
      told.map(() => expect.objectContaining({ stopped: false })),
    );
    expect(events.filter(({ event }) => event === "error")).toEqual([]);
    const reports = events.filter(
      ({ event, data }) => event === "tool.end" && data.name === "report_check",
    );
    expect(reports.length).toBeGreaterThan(told.length);
    expect(reports.filter(({ data }) => data.ok !== true)).toEqual([]);
  }, 60_000);

  // protects=a last report that asks for a sentence again is answered, for an entry left out, a cite that isn't there, or one an earlier page left; fails_when=the program is ended with a sentence it was asked for unreported
  it.each([
    ["an entry it left out", (results: Results) => results.slice(1), 1],
    [
      "a quote that can't be confirmed",
      (results: Results) =>
        results.map((each, at) => (at === 0 ? { ...each, cites: ["[:9.9zz]"] } : each)),
      1,
    ],
  ])("is answered to ask again for %s", async (_what, slip, from) => {
    const { ends, told, marks, run } = await checked(LOG.slice(0, 3), (results, page) =>
      page === from ? slip(results) : results,
    );

    expect(ends).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(run.runs).toHaveLength(1);
    expect(told[0]).toHaveLength(2);
    expect(told[0]?.[0]).toContain("report");
    expect(told[0]?.[1]).toBe("ended");
    expect(supported(await marks())).toBe(3);
  });

  // protects=a run that still owes a sentence of an earlier page isn't ended at its later pages' reports; fails_when=its program is ended while it was told to report that sentence
  it("is answered while a sentence of an earlier page has no result", async () => {
    let lastAnswer = "";
    const lines = LOG.slice(0, 8);
    const { ends, told, marks, run } = await checked(
      lines,
      undefined,
      async (agent, request, at) => {
        if (at > 0) return undefined;
        const mindId = mindIdOf(request);
        const first = (await called(agent, "check_mind_yourself", { mindId })).given;
        let given = (
          await called(agent, "report_check", {
            mindId,
            task: first.task,
            results: supportedFrom(first).slice(1),
          })
        ).given;
        while ((given.sentences ?? []).length > 0) {
          const answer = await called(agent, "report_check", {
            mindId,
            task: given.task,
            results: supportedFrom(given),
          });
          lastAnswer = answer.text;
          given = answer.given;
        }
        await called(agent, "report_check", {
          mindId,
          task: first.task,
          results: supportedFrom(first).slice(0, 1),
        });
        return { kind: "failed", reason: "other" };
      },
    );

    expect(lastAnswer).not.toBe("");
    expect(told[0]).toEqual(["ended"]);
    expect(run.runs).toHaveLength(1);
    expect(ends).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(supported(await marks())).toBe(lines.length);
  });

  // protects=the page of a run that fails after the others were ended is judged by a new run, and the check lands; fails_when=its sentences stay unjudged because nobody is left to take them
  it("leaves the pages of a run that fails to a new run", async () => {
    const drew = gate();
    const traces = createOwnRunTraces();
    const over = () => traces.events.filter(({ event }) => event === "run.end").length;
    const { ends, marks, run } = await checked(
      STATIONS,
      undefined,
      async (agent, request, at) => {
        if (at !== 1) {
          await drew.shut;
          return undefined;
        }
        await called(agent, "check_mind_yourself", { mindId: mindIdOf(request) });
        drew.open();
        await expect.poll(over, { timeout: 20_000 }).toBe(2);
        return { kind: "failed", reason: "service" };
      },
      traces,
    );

    expect(ends).toEqual([expect.objectContaining({ outcome: "landed", problem: null })]);
    expect(run.runs).toHaveLength(4);
    expect(supported(await marks())).toBe(STATIONS.length);
  }, 60_000);
});
