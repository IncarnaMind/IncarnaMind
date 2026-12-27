/**
 * A Note checked on the User's own Claude Code in the background (#3946), as the shared-check
 * tests drive it: the runner stands in for the command line, connecting through the shim with the
 * launch IncarnaMind gave it and calling the Tools as `claude` would.
 */

import { expect } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { GivenWorking, SumGap } from "../../src/core/answers/checks/tableTotals";
import type { OwnAiCheckEnd, OwnAiCheckProgress } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { citationOf } from "./citations";
import type { TestAdapters } from "./core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { note, readMind, writeMind } from "./minds";

export type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

export interface Given {
  task?: string;
  how?: string;
  sentences?: {
    n: number;
    text: string;
    frame?: number;
    cell?: string;
    row?: string;
    column?: string;
    takesOnly?: string[];
    rowText?: string;
    sums?: SumGap[];
    workings?: GivenWorking[];
    links?: { on: string; document: string }[];
    clauses?: string[];
    passages?: string[];
    cited?: string[];
  }[];
  citedNumbers?: { number: number; entry: string }[];
  references?: { b: number; text: string }[];
  passages?: {
    ref: string;
    passageId: string;
    document: string;
    folder?: string;
    location?: string | null;
    text: string;
  }[];
  frames?: { id: number; above?: string; headers?: string; rowLine?: string }[];
  left?: number;
  next?: string | null;
  marked?: number;
  unconfirmed?: number[];
  unreported?: number[];
  textEnds?: { begins: string; ends?: string };
  sheetsNext?: number;
}

/** The stations' log, one line each; a Note's sentences are its lines. */
export const LOG = Array.from(
  { length: 60 },
  (_, at) => `Station ${at + 1} logged ${at + 11} high tides in March.`,
);
export const STATIONS = LOG.slice(0, 40);

/** A call's result as the agent reads it, and its size in bytes. */
export async function called(agent: Agent, name: string, args: Record<string, unknown>) {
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

/**
 * Reports a page, reading first the sheet parts that did not fit beside its rows, as the page asks:
 * a report before them is held back, and a run that stops there has its rows given out again.
 */
export async function reportPage(
  agent: Agent,
  mindId: string,
  page: Pick<Given, "task" | "sheetsNext">,
  results: unknown[],
) {
  for (let from = page.sheetsNext; from !== undefined; ) {
    from = (await called(agent, "check_mind_yourself", { mindId, sheetsFrom: from })).given
      .sheetsNext;
  }
  return called(agent, "report_check", { mindId, task: page.task, results });
}

/** The citation handle a given Passage puts before `sentence`, as the agent copies it. */
export function citeOf(passage: string, sentence: string): string | null {
  const at = passage.indexOf(sentence);
  if (at < 0) return null;
  return (
    [...passage.slice(0, at).matchAll(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/g)].at(-1)?.[0] ??
    null
  );
}

/** The Note's id in a run's prompt. */
export const mindIdOf = (request: RunRequest) =>
  request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";

/** Each of a draw's sentences judged supported by the quote of its own Passage that holds it. */
export function supportedFrom(given: Given) {
  const passages = new Map((given.passages ?? []).map((each) => [each.ref, each.text]));
  return (given.sentences ?? []).map((sentence) => {
    const cites = (sentence.passages ?? [])
      .map((ref) => citeOf(passages.get(ref) ?? "", sentence.text))
      .filter((cite): cite is string => cite !== null)
      .slice(0, 1);
    return { n: sentence.n, verdict: cites.length > 0 ? "supported" : "not found", cites };
  });
}

/**
 * The agent the command line would be: every sentence it is given judged supported from the
 * Passages given with it, reported, and the next ones taken from the report, until none is left.
 */
export function judging(log: {
  drawn: string[][];
  bytes: number[];
  before?: () => void | Promise<void>;
}) {
  return async (agent: Agent, request: RunRequest): Promise<RunEnd> => {
    const mindId = mindIdOf(request);
    let call = await called(agent, "check_mind_yourself", { mindId });
    log.bytes.push(call.bytes);
    let given = call.given;
    let refusedInRow = 0;
    while ((given.sentences ?? []).length > 0 && given.task) {
      log.drawn.push((given.sentences ?? []).map((each) => each.text));
      await log.before?.();
      call = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: supportedFrom(given),
      });
      if (call.refused) {
        refusedInRow += 1;
        if (refusedInRow >= 3) {
          log.bytes.push(call.bytes);
          break;
        }
        call = await called(agent, "check_mind_yourself", { mindId });
      } else {
        refusedInRow = 0;
      }
      log.bytes.push(call.bytes);
      given = call.given;
    }
    return { kind: "finished", reply: "" };
  };
}

/** A program's run, over at once when it is ended, whatever it waits for. */
async function whileRunning(signal: AbortSignal, act: () => Promise<RunEnd>): Promise<RunEnd> {
  signal.throwIfAborted();
  const acting = act();
  acting.catch(() => undefined);
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    acting.then(resolve, reject);
  });
}

export function runner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  { rulesOnPages = false, endsWhileWaiting = false } = {},
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    status: async () => ({ kind: "ready" }),
    async run(request) {
      runs.push(request);
      // As the app's own runner does for the programs that keep a session's instructions (#4036).
      if (!rulesOnPages) request.rules?.held();
      request.started?.();
      const acting = async () => act(await connectLegacyAgent(request.server), request);
      return endsWhileWaiting ? whileRunning(request.signal, acting) : acting();
    },
    endsWhileWaiting: () => endsWhileWaiting,
  };
  return { adapter, runs };
}

/** A program that didn't take a check's rules into its instructions, so each page brings them. */
export const pagedRulesRunner = (act: Parameters<typeof runner>[0]) =>
  runner(act, { rulesOnPages: true });

/**
 * A User with no model set up, the stations' log in "Coast", Claude Code or `program` (Codex
 * keeps a part of a check at 32,000 bytes, #3948), and a Note of `lines`, each
 * citing its line of the log when `cited`, or the line of the log `quoting` gives for it.
 */
export async function written(
  ownAi: OwnAiRunner,
  lines: readonly string[],
  {
    cited = false,
    log = LOG,
    overrides = {} as TestAdapters,
    quoting = (line: string) => line,
    program = "claude-code" as "claude-code" | "codex",
  } = {},
) {
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi, ...overrides },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [stations] = await addAndProcess(core, [
    await writeSourceFile(sources, "Stations.md", ["# Stations", "", ...log].join("\n\n")),
  ]);
  if (!stations) throw new Error("The log wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(stations.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: program === "codex" ? "Codex" : "Claude Code",
    client: program,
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
          content: [...(paragraph.content ?? []), await citationOf(core, stations, quoting(line))],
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
    return claimSpans(readMind(client), null).map((span) => [span.sentence.text, span.check.state]);
  };
  const quoted = async () => {
    await client.settled();
    return claimSpans(readMind(client), null).map((span) => [
      span.sentence.text,
      span.check.parts?.[0]?.evidence[0]?.quote ?? null,
    ]);
  };
  return { core, dataDir, client, mindId: mind.id, ended, marks, quoted, progress };
}

/** A promise opened from outside: `reached` once a run is there, `open` to let it go on. */
export function gate() {
  let open: () => void = () => undefined;
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { shut, open };
}
