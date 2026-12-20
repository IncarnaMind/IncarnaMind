/**
 * A Note checked on the User's own Claude Code in the background (#3946), as the shared-check
 * tests drive it: the runner stands in for the command line, connecting through the shim with the
 * launch IncarnaMind gave it and calling the Tools as `claude` would.
 */

import { expect } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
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
  more?: string;
  sentences?: { n: number; text: string; passages?: string[]; cited?: string[] }[];
  passages?: { ref: string; passageId: string; text?: string; held?: true }[];
  left?: number;
  next?: string | null;
  marked?: number;
  unconfirmed?: number[];
  unreported?: number[];
}

/** The stations' log, one line each; a Note's sentences are its lines. */
export const LOG = Array.from(
  { length: 60 },
  (_, at) => `Station ${at + 1} logged ${at + 11} high tides in March.`,
);
export const STATIONS = LOG.slice(0, 40);

const sessionTexts = new WeakMap<Agent, Map<string, string[]>>();
const historyOfGiven = new WeakMap<Given, ReadonlyMap<string, readonly string[]>>();

/** Texts of `passage`, or every earlier text this `agent` session received for `passage.passageId`. */
export function passageTextsOf(
  given: Given,
  passage: { passageId: string; text?: string } | undefined,
): readonly string[] {
  if (!passage) return [];
  if (passage.text !== undefined) return [passage.text];
  return historyOfGiven.get(given)?.get(passage.passageId) ?? [];
}

/** A call's result as the agent reads it, and its size in bytes. */
export async function called(agent: Agent, name: string, args: Record<string, unknown>) {
  const result = (await agent.callTool({ name, arguments: args })) as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  const text = result.content?.[0]?.text ?? "";
  const given = (result.structuredContent ?? {}) as Given;
  let held = sessionTexts.get(agent);
  if (!held) {
    held = new Map();
    sessionTexts.set(agent, held);
  }
  for (const each of given.passages ?? []) {
    if (each.text === undefined) continue;
    const known = held.get(each.passageId) ?? [];
    if (!known.includes(each.text)) held.set(each.passageId, [...known, each.text]);
  }
  historyOfGiven.set(given, held);
  return {
    refused: result.isError === true,
    text,
    bytes: Buffer.byteLength(text),
    given,
  };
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
  const passages = new Map(
    (given.passages ?? []).map((each) => [each.ref, passageTextsOf(given, each)]),
  );
  return (given.sentences ?? []).map((sentence) => {
    const cites = (sentence.passages ?? [])
      .flatMap((ref) => passages.get(ref) ?? [])
      .map((text) => citeOf(text, sentence.text))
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
    while ((given.sentences ?? []).length > 0 && given.task) {
      log.drawn.push((given.sentences ?? []).map((each) => each.text));
      await log.before?.();
      call = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: supportedFrom(given),
      });
      if (call.refused) {
        call = await called(agent, "check_mind_yourself", { mindId });
      }
      log.bytes.push(call.bytes);
      given = call.given;
    }
    return { kind: "finished", reply: "" };
  };
}

export function runner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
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
 * each citing its line of the log when `cited`, or the line of the log `quoting` gives for it.
 */
export async function written(
  ownAi: OwnAiRunner,
  lines: readonly string[],
  {
    cited = false,
    log = LOG,
    overrides = {} as TestAdapters,
    quoting = (line: string) => line,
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
