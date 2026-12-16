/**
 * A core with Antigravity, a program with no background Check, as the User's program (#4343): a
 * Harbour file, a Note of two of its sentences, and a scripted program that checks what the
 * request's preloaded check data gives it.
 */
import { expect } from "vitest";
import type { Embedder, OwnAiPrompt, OwnAiRunner } from "../../src/core/adapters";
import type { CheckItemStart, OwnAiCheckEnd, OwnAiCheckStarted } from "../../src/core/api";
import { connectLegacyAgent, resultText, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { conversationFilesOn, fileCitation, filesFolderOf } from "./conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { note, writeMind } from "./minds";

const HARBOUR = [
  "# Harbour",
  "",
  "The 07:40 crossing leaves from Pier 2.",
  "",
  "The harbour office opens at 08:00 on weekdays.",
].join("\n");
export const FERRY = "The 07:40 crossing leaves from Pier 2.";
export const OFFICE = "The harbour office opens at 08:00 on weekdays.";

export type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
export type RunRequest = Parameters<OwnAiRunner["run"]>[0];
export type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
export interface Offer {
  mindId: string;
  task: string;
  sentences: { n: number; text: string }[];
}

export const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as { isError?: boolean; structuredContent?: T };
  expect(isError ?? false, resultText(result)).toBe(false);
  return structuredContent as T;
};

export const offerInPrompt = (prompt: OwnAiPrompt): Offer | null => {
  const text = typeof prompt === "function" ? prompt() : prompt;
  const found = text.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  return found?.[1] ? (JSON.parse(found[1]) as Offer) : null;
};

export const offerIn = (request: RunRequest): Offer | null =>
  offerInPrompt(request.deliverPrompt ? request.deliverPrompt() : request.prompt);

/**
 * Reports every sentence of `offer` supported, each with a Citation from the Harbour file: from its
 * text file when `request`'s conversation has its files on (#4392), else through search and cite.
 */
export async function reportSupported(
  agent: Agent,
  offer: Offer,
  request?: RunRequest,
): Promise<void> {
  const folder = request ? filesFolderOf(request) : null;
  const results = [];
  for (const sentence of offer.sentences) {
    if (folder) {
      const cite = await fileCitation(folder, sentence.text);
      if (!cite) throw new Error(`No laid-out file holds “${sentence.text}”.`);
      results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
      continue;
    }
    const { passages } = structured<{ passages: { passageId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: sentence.text } }),
    );
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: passages.map(({ passageId }) => ({ passageId, quote: sentence.text })),
        },
      }),
    );
    const cite = citations.find((each) => each.cite !== null)?.cite ?? "";
    results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
  }
  structured(
    await agent.callTool({
      name: "report_check",
      arguments: { mindId: offer.mindId, task: offer.task, results },
    }),
  );
}

/** Reports every preloaded sentence supported. */
export async function checkEvery(agent: Agent, request: RunRequest): Promise<RunEnd> {
  const offer = offerIn(request);
  if (!offer) return { kind: "finished", reply: "Nothing to check." };
  await reportSupported(agent, offer, request);
  return { kind: "finished", reply: "Both sentences are backed." };
}

export const untilStopped = (request: RunRequest) =>
  new Promise<RunEnd>((resolve) => {
    const done = () => resolve({ kind: "finished", reply: "" });
    if (request.signal.aborted) done();
    request.signal.addEventListener("abort", done, { once: true });
  });

export const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

export function makeRunner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  options: {
    installed?: (client: string) => boolean;
    /** Held until it resolves: the program's status, asked once in a request's preflight. */
    status?: () => Promise<void>;
  } = {},
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async (client) => options.installed?.(client) ?? true,
    purge: async () => true,
    choosesModes: (client: string) => client === "antigravity",
    status: async () => {
      await options.status?.();
      return { kind: "ready" };
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs };
}

/** The requests sent into a run, as a program queues them until its reply ends. */
export function sentQueue(request: RunRequest) {
  const queued: { id: string; prompt: OwnAiPrompt }[] = [];
  let heard: () => void = () => undefined;
  request.own?.meanwhile?.(
    (id, prompt) => {
      queued.push({ id, prompt });
      heard();
    },
    (id) => {
      const at = queued.findIndex((each) => each.id === id);
      return at !== -1 && queued.splice(at, 1).length === 1;
    },
  );
  return {
    queued,
    next: () =>
      new Promise<{ id: string; prompt: OwnAiPrompt }>((resolve) => {
        const take = () => {
          const first = queued.shift();
          if (first) resolve(first);
          else heard = take;
        };
        take();
      }),
  };
}

/** A core with no model, Antigravity as the User's program, a Harbour file and a Note. */
export async function setup(
  ownAi: OwnAiRunner,
  extra: {
    openLink?: (url: string) => Promise<void>;
    programs?: readonly string[];
    embedder?: Embedder;
    /** The conversation's files on, as the app will run it (#4392). */
    files?: boolean;
  } = {},
) {
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    {
      ...(extra.files ? await conversationFilesOn(ownAi) : { ownAi }),
      ...(extra.openLink && { agents: { openLink: extra.openLink } }),
      ...(extra.embedder && { embedder: extra.embedder }),
    },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [harbour] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", HARBOUR),
  ]);
  if (!harbour) throw new Error("The Harbour file was not added.");
  const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
  await core.assignDocumentGroup(harbour.id, bay.id);
  for (const program of extra.programs ?? ["antigravity"]) {
    await core.setOwnAiProgram(program as Parameters<typeof core.setOwnAiProgram>[0], true);
  }
  /** A Note of the two Harbour sentences in the Folder. */
  const addNote = async (title: string) => {
    const mind = await core.createMind({ title, folderId: bay.id });
    const client = await connectToMind(core, mind.id);
    const blocks = [note(FERRY), note(OFFICE)];
    writeMind(client, blocks);
    await client.settled();
    await core.chooseNoteMode(mind.id, null, "auto");
    return { mindId: mind.id, blockIds: blocks.map((each) => String(each.attrs?.id)) };
  };
  const { mindId, blockIds } = await addNote("Kestrel notes");
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const told: OwnAiCheckStarted[] = [];
  core.on("agents.ownCheckStarted", (each) => told.push(each));
  const pressOn = (id: string, again = false) =>
    core.checkItem({ item: { kind: "note", mindId: id }, ...(again && { again: true }) });
  const statesOf = async (id: string) =>
    (await core.checkStates([{ kind: "note", mindId: id }])).map(
      (each) => `${each.kind} ${each.done}/${each.total}`,
    );
  const press = (again = false) => pressOn(mindId, again);
  const states = () => statesOf(mindId);
  return {
    core,
    dataDir,
    harbour,
    bay,
    mindId,
    blockIds,
    ends,
    told,
    press,
    states,
    addNote,
    pressOn,
    statesOf,
  };
}

export const startedIn = (start: CheckItemStart) => {
  if (start.kind !== "own-ai" || start.start.kind !== "started") {
    throw new Error(`The Check did not start: ${JSON.stringify(start)}`);
  }
  const { conversationId, turnId, pairing } = start.start;
  if (!conversationId || !turnId) throw new Error("The Check went in no conversation.");
  return { conversationId, turnId, pairing };
};
