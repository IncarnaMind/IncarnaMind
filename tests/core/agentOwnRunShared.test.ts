/**
 * A long Note checked on the User's own Claude Code in the background (#3946): its sentences go out
 * a few at a time, each with the Passages a check reads first, to runs side by side, so marks land
 * as they are decided and the Check button counts them. The runner stands in for the command line:
 * it connects through the shim with the launch IncarnaMind gave it and calls the Tools as `claude`
 * would.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { editMind } from "../helpers/minds";
import {
  called,
  citeOf,
  type Given,
  judging,
  runner,
  STATIONS,
  written,
} from "../helpers/ownRunShared";

describe("a long Note checked on the User's own Claude Code (#3946)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a long Note's check hands out its sentences a few at a time, each with its Passages, to runs side by side, each run's first few soon, every sentence to one run only, every mark landing and the count reaching the whole; fails_when=one run judges the whole Note, a run's first draw is a long one, a sentence goes to two runs or to none, or the button's count never reaches the total
  it("hands the sentences out a few at a time to runs side by side, counting them as they land", async () => {
    const log = { drawn: [] as string[][], bytes: [] as number[] };
    const firsts: number[] = [];
    // Each run reports once every run has its first sentences, as a model's turns are slow.
    const wanted = Math.ceil(STATIONS.length / 15);
    const waiting: (() => void)[] = [];
    const everyRunDrew = () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === wanted) for (const go of waiting) go();
      });
    const run = runner(async (agent, request) => {
      let first = true;
      const mine = {
        drawn: [] as string[][],
        bytes: [] as number[],
        before: () => {
          if (!first) return;
          first = false;
          return everyRunDrew();
        },
      };
      const end = await judging(mine)(agent, request);
      firsts.push(mine.drawn[0]?.length ?? 0);
      log.drawn.push(...mine.drawn);
      log.bytes.push(...mine.bytes);
      return end;
    });
    const { core, mindId, ended, marks, progress } = await written(run.adapter, STATIONS);

    await core.checkWithOwnAi(mindId);
    expect(await ended()).toEqual([
      expect.objectContaining({ mindId, outcome: "landed", problem: null }),
    ]);
    expect(await marks()).toEqual(STATIONS.map((line) => [line, "supported"]));
    // The first marks come soon: each run's first draw is small.
    expect(firsts).toEqual(run.runs.map(() => 3));
    const given = log.drawn.flat();
    expect([...given].sort()).toEqual([...STATIONS].sort());
    expect(run.runs).toHaveLength(wanted);
    // Each run gets its own ephemeral grant token so a repeated refusal aborts only that run (#3961).
    expect(new Set(run.runs.map((each) => each.server.env.INCARNAMIND_AGENT_TOKEN)).size).toBe(
      wanted,
    );
    expect(progress.at(-1)).toEqual(
      expect.objectContaining({ mindId, done: STATIONS.length, total: STATIONS.length }),
    );
    const counts = progress.map((each) => each.done);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    // Claude Code keeps a much longer result in a file, which a check's run may not read.
    expect(Math.max(...log.bytes)).toBeLessThan(40_000);
  });

  // protects=while a long Note's check runs, its state in a list counts every sentence it was given, as the Check button does; fails_when=only the sentences drawn or decided so far are counted, so it reads "Checking 6 of 6" with most of the Note still to come (#5036)
  it("counts the whole Note in a list while its check runs", async () => {
    const seen: { done: number; total: number }[] = [];
    let state = async (): Promise<void> => {};
    const run = runner(judging({ drawn: [], bytes: [], before: () => state() }));
    const { core, mindId, ended } = await written(run.adapter, STATIONS);
    state = async () => {
      const [item] = await core.checkStates([{ kind: "note", mindId }]);
      if (item?.kind === "checking") seen.push({ done: item.done, total: item.total });
    };

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen.map((each) => each.total))).toEqual(new Set([STATIONS.length]));
    expect(Math.max(...seen.map((each) => each.done))).toBeLessThan(STATIONS.length);
  });

  // protects=a long Note's check starts every run it needs as it starts, so its first marks wait on no run's first draw; fails_when=the runs beside the first start only once it has drawn
  it("starts the runs a long Note needs as it starts", async () => {
    const startedBeside: number[] = [];
    const run = runner(async (agent, request) => {
      startedBeside.push(run.runs.length);
      return judging({ drawn: [], bytes: [] })(agent, request);
    });
    const { core, mindId, ended, marks } = await written(run.adapter, STATIONS);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(startedBeside).toEqual(run.runs.map(() => Math.ceil(STATIONS.length / 15)));
    expect(await marks()).toEqual(STATIONS.map((line) => [line, "supported"]));
  });

  // protects=each sentence comes with the Passage a search for it finds, its [cite:…] after each of the Passage's sentences, so the agent cites without searching; fails_when=a drawn sentence comes without its Passage, or the Passage's Citations can't be reported as given
  it("gives each sentence the Passage that holds it, whose Citations a report takes as they are", async () => {
    const lines = STATIONS.slice(0, 5);
    const seen: { sentences: Given["sentences"]; passages: Given["passages"] }[] = [];
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      seen.push({ sentences: given.sentences, passages: given.passages });
      return judging({ drawn: [], bytes: [] })(agent, request);
    });
    const { core, mindId, ended, marks } = await written(run.adapter, lines);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    const [first] = seen;
    for (const sentence of first?.sentences ?? []) {
      const texts = (sentence.passages ?? []).map(
        (ref) => first?.passages?.find((each) => each.ref === ref)?.text ?? "",
      );
      expect(texts.some((text) => citeOf(text, sentence.text) !== null)).toBe(true);
    }
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
  });

  // protects=each sentence comes with its Citation's Passage shown around the words it cites, with their [cite:…], though another sentence of the draw cites the same long Passage elsewhere; fails_when=a sentence's Passage is shown around another sentence's words, so its own are cut off
  it("shows each sentence the words its Citation quotes, though another cites the same Passage", async () => {
    const lines = [STATIONS[0], STATIONS[1], STATIONS[2], STATIONS[3], STATIONS[39]].filter(
      (line): line is string => line !== undefined,
    );
    const seen: Given[] = [];
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && given.task) {
        seen.push(given);
        const results = (given.sentences ?? []).map((sentence) => ({
          n: sentence.n,
          verdict: "supported",
          cites: sentence.cited ?? [],
        }));
        ({ given } = await called(agent, "report_check", { mindId, task: given.task, results }));
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, lines, { cited: true });

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(seen.flatMap((given) => (given.sentences ?? []).map((each) => each.text))).toEqual(
      lines,
    );
    expect(seen.map((given) => given.sentences?.length)).toEqual([3, 2]);
    for (const given of seen) {
      for (const sentence of given.sentences ?? []) {
        const texts = (sentence.passages ?? []).map(
          (ref) => given.passages?.find((each) => each.ref === ref)?.text ?? "",
        );
        expect(texts.some((text) => citeOf(text, sentence.text) !== null)).toBe(true);
      }
    }
  });

  // protects=a sentence that cites its quote comes with that quote's [cite:…], which report_check takes as it is, so the agent copies no token from a Passage's text; fails_when=a drawn sentence's cited is missing, or its token lands on another sentence's quote
  it("gives each sentence the [cite:…] of the quote it cites, for its result as it is", async () => {
    const lines = STATIONS.slice(0, 5);
    const run = runner(async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      let { given } = await called(agent, "check_mind_yourself", { mindId });
      while ((given.sentences ?? []).length > 0 && given.task) {
        const results = (given.sentences ?? []).map((sentence) => ({
          n: sentence.n,
          verdict: "supported",
          cites: sentence.cited ?? [],
        }));
        ({ given } = await called(agent, "report_check", { mindId, task: given.task, results }));
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, marks, quoted } = await written(run.adapter, lines, {
      cited: true,
    });

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
    expect(await quoted()).toEqual(lines.map((line) => [line, line]));
  });

  // protects=a run that stops before it judged every sentence it was given leaves them to one more run, so none is left unmarked; fails_when=the check ends with sentences no run judged
  it("gives the sentences a run left unjudged to one more run", async () => {
    const lines = STATIONS.slice(0, 5);
    const run = runner(async (agent, request) => {
      if (request !== run.runs[0]) return judging({ drawn: [], bytes: [] })(agent, request);
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const { given } = await called(agent, "check_mind_yourself", { mindId });
      const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
      const results = (given.sentences ?? []).map((sentence) => ({
        n: sentence.n,
        verdict: "supported",
        cites: [citeOf(passages.get(sentence.passages?.[0] ?? "") ?? "", sentence.text)],
      }));
      // It reports its first sentences, and stops at the next ones the report gives it.
      await called(agent, "report_check", { mindId, task: given.task, results });
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended, marks } = await written(run.adapter, lines);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(run.runs).toHaveLength(2);
    expect(await marks()).toEqual(lines.map((line) => [line, "supported"]));
  });

  // protects=a sentence the User edits while their AI checks it is judged again as it now reads, by the next draw; fails_when=an edited sentence is left with no result, or the old result lands on its new words
  it("gives an edited sentence out again as it now reads", async () => {
    const lines = STATIONS.slice(0, 5);
    const edited = "Station 1 logged 99 high tides in March.";
    let editing: (() => void) | null = null;
    const log = {
      drawn: [] as string[][],
      bytes: [] as number[],
      before: () => {
        editing?.();
        editing = null;
      },
    };
    const run = runner(judging(log));
    const { core, client, mindId, ended, marks } = await written(run.adapter, lines);
    editing = () =>
      editMind(client, ([first, ...rest]) => [
        { ...first, content: [{ type: "text", text: edited }] },
        ...rest,
      ]);

    await core.checkWithOwnAi(mindId);
    expect((await ended())[0]?.outcome).toBe("landed");
    expect(log.drawn.flat()).toContain(edited);
    expect(await marks()).toEqual([
      [edited, "unsupported"],
      ...lines.slice(1).map((line) => [line, "supported"]),
    ]);
  });
});
