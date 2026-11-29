/**
 * A long Note checked on the User's own Claude Code in the background (#3946): its sentences go out
 * a few at a time, each with the Passages a check reads first, to runs side by side, so marks land
 * as they are decided and the Check button counts them. The runner stands in for the command line:
 * it connects through the shim with the launch IncarnaMind gave it and calls the Tools as `claude`
 * would.
 */

import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { OwnAiCheckEnd, OwnAiCheckProgress } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { citationOf } from "../helpers/citations";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

interface Given {
  task?: string;
  sentences?: { n: number; text: string; passages?: string[]; cited?: string[] }[];
  passages?: { ref: string; passageId: string; text: string }[];
  left?: number;
}

const STATIONS = Array.from(
  { length: 40 },
  (_, at) => `Station ${at + 1} logged ${at + 11} high tides in March.`,
);

/** A call's result as the agent reads it, and its size in bytes. */
async function called(agent: Agent, name: string, args: Record<string, unknown>) {
  const result = (await agent.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  const text = result.content?.[0]?.text ?? "";
  return {
    refused: result.isError === true,
    text,
    bytes: Buffer.byteLength(text),
    given: (result.structuredContent ?? {}) as Given,
  };
}

/** The [cite:…] a given Passage puts before `sentence`, as the agent copies it. */
function citeOf(passage: string, sentence: string): string | null {
  const at = passage.indexOf(sentence);
  if (at < 0) return null;
  return [...passage.slice(0, at).matchAll(/\[cite:[^\]\s]+\]/g)].at(-1)?.[0] ?? null;
}

/**
 * The agent the command line would be: every sentence it is given judged supported from the
 * Passages given with it, reported, and the next ones taken from the report, until none is left.
 */
function judging(log: { drawn: string[][]; bytes: number[]; before?: () => void | Promise<void> }) {
  return async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
    const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
    let call = await called(agent, "check_mind_yourself", { mindId });
    log.bytes.push(call.bytes);
    let given = call.given;
    while ((given.sentences ?? []).length > 0 && given.task) {
      const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
      const sentences = given.sentences ?? [];
      log.drawn.push(sentences.map((each) => each.text));
      await log.before?.();
      const results = sentences.map((sentence) => {
        const cites = (sentence.passages ?? [])
          .map((ref) => citeOf(passages.get(ref) ?? "", sentence.text))
          .filter((cite): cite is string => cite !== null)
          .slice(0, 1);
        return { n: sentence.n, verdict: cites.length > 0 ? "supported" : "not found", cites };
      });
      call = await called(agent, "report_check", { mindId, task: given.task, results });
      if (call.refused) {
        call = await called(agent, "check_mind_yourself", { mindId });
      }
      log.bytes.push(call.bytes);
      given = call.given;
    }
    return { kind: "finished", reply: "" };
  };
}

function runner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    status: async () => ({ kind: "ready" }),
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs };
}

/**
 * A User with no model set up, the stations' log in "Coast", Claude Code, and a Note of `lines`,
 * each citing its line of the log when `cited`.
 */
async function written(ownAi: OwnAiRunner, lines: readonly string[], { cited = false } = {}) {
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [
    await writeSourceFile(sources, "Stations.md", ["# Stations", "", ...STATIONS].join("\n\n")),
  ]);
  if (!log) throw new Error("The log wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(log.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const mind = await core.createMind({ title: "Station notes", folderId: coast.id });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    await Promise.all(
      lines.map(async (line) => {
        const paragraph = note(line);
        if (!cited) return paragraph;
        return {
          ...paragraph,
          content: [...(paragraph.content ?? []), await citationOf(core, log, line)],
        };
      }),
    ),
  );
  await client.settled();
  const ends: OwnAiCheckEnd[] = [];
  const progress: OwnAiCheckProgress[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  core.on("agents.ownCheckProgress", (each) => progress.push(each));
  const ended = () =>
    expect
      .poll(() => ends.length, { timeout: 30_000 })
      .toBeGreaterThan(0)
      .then(() => ends);
  const marks = async () => {
    await client.settled();
    return claimSpans(readMind(client)).map((span) => [span.sentence.text, span.check.state]);
  };
  const quoted = async () => {
    await client.settled();
    return claimSpans(readMind(client)).map((span) => [
      span.sentence.text,
      span.check.parts?.[0]?.evidence[0]?.quote ?? null,
    ]);
  };
  return { core, client, mindId: mind.id, ended, marks, quoted, progress };
}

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
    expect(new Set(run.runs.map((each) => each.server.env.INCARNAMIND_AGENT_TOKEN)).size).toBe(1);
    expect(progress.at(-1)).toEqual(
      expect.objectContaining({ mindId, done: STATIONS.length, total: STATIONS.length }),
    );
    const counts = progress.map((each) => each.done);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    // Claude Code keeps a much longer result in a file, which a check's run may not read.
    expect(Math.max(...log.bytes)).toBeLessThan(40_000);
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
