/**
 * The Note's Check on a program with no background Check (#4343): one press asks in the Note's
 * conversation, marked as a Check by the core, so the request carries the Note's sentences and
 * Passages whatever its words; the window follows it as a background Check, with Stop. A file's
 * Check on such a program names the programs that check files, from their definitions.
 */

import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  AGENT_CLIENT_DEFINITIONS,
  isSealedCheckClient,
} from "../../src/core/agents/clientDefinitions";
import type { CheckItemStart, OwnAiCheckEnd, OwnAiCheckStarted } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const HARBOUR = [
  "# Harbour",
  "",
  "The 07:40 crossing leaves from Pier 2.",
  "",
  "The harbour office opens at 08:00 on weekdays.",
].join("\n");
const FERRY = "The 07:40 crossing leaves from Pier 2.";
const OFFICE = "The harbour office opens at 08:00 on weekdays.";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
interface Offer {
  mindId: string;
  task: string;
  sentences: { n: number; text: string }[];
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent } = result as { isError?: boolean; structuredContent?: T };
  expect(isError ?? false, resultText(result)).toBe(false);
  return structuredContent as T;
};

const offerIn = (request: RunRequest): Offer | null => {
  const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
  const found = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  return found?.[1] ? (JSON.parse(found[1]) as Offer) : null;
};

/** Reports every preloaded sentence supported, each with a Citation from the Harbour file. */
async function checkEvery(agent: Agent, request: RunRequest): Promise<RunEnd> {
  const offer = offerIn(request);
  if (!offer) return { kind: "finished", reply: "Nothing to check." };
  const results = [];
  for (const sentence of offer.sentences) {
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
  return { kind: "finished", reply: "Both sentences are backed." };
}

const untilStopped = (request: RunRequest) =>
  new Promise<RunEnd>((resolve) => {
    const done = () => resolve({ kind: "finished", reply: "" });
    if (request.signal.aborted) done();
    request.signal.addEventListener("abort", done, { once: true });
  });

function makeRunner(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  installed: (client: string) => boolean = () => true,
) {
  const runs: RunRequest[] = [];
  const adapter: OwnAiRunner = {
    installed: async (client) => installed(client),
    purge: async () => true,
    choosesModes: (client: string) => client === "antigravity",
    status: async () => ({ kind: "ready" }),
    async run(request) {
      runs.push(request);
      request.started?.();
      return act(await connectLegacyAgent(request.server), request);
    },
  };
  return { adapter, runs };
}

/** A core with no model, Antigravity as the User's only program, a Harbour file and a Note. */
async function setup(
  ownAi: OwnAiRunner,
  extra: { openLink?: (url: string) => Promise<void> } = {},
) {
  const { core } = await startAgentsCore(
    checkingModel({}),
    { ownAi, ...(extra.openLink && { agents: { openLink: extra.openLink } }) },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [harbour] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", HARBOUR),
  ]);
  if (!harbour) throw new Error("The Harbour file was not added.");
  const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
  await core.assignDocumentGroup(harbour.id, bay.id);
  await core.setOwnAiProgram("antigravity", true);
  const mind = await core.createMind({ title: "Kestrel notes", folderId: bay.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(FERRY), note(OFFICE)]);
  await client.settled();
  await core.chooseNoteMode(mind.id, null, "auto");
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const told: OwnAiCheckStarted[] = [];
  core.on("agents.ownCheckStarted", (each) => told.push(each));
  const press = () => core.checkItem({ item: { kind: "note", mindId: mind.id } });
  const states = async () =>
    (await core.checkStates([{ kind: "note", mindId: mind.id }])).map(
      (each) => `${each.kind} ${each.done}/${each.total}`,
    );
  return { core, harbour, bay, mindId: mind.id, ends, told, press, states };
}

const startedIn = (start: CheckItemStart) => {
  if (start.kind !== "own-ai" || start.start.kind !== "started") {
    throw new Error(`The Check did not start: ${JSON.stringify(start)}`);
  }
  const { conversationId, turnId, pairing } = start.start;
  if (!conversationId || !turnId) throw new Error("The Check went in no conversation.");
  return { conversationId, turnId, pairing };
};

describe("the Note's Check in its conversation (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4343: one press on a program with no background Check asks once in the Note's conversation, shows the translated request there, carries the Note's sentences however the words read, and ends as a Check with its marks; fails_when=the press asks by the link, the request carries no check data, or the end never reaches the window
  it("asks once in the Note's conversation, in the interface language, and lands its marks", async () => {
    const run = makeRunner(checkEvery);
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    const first = startedIn(await press());
    expect(first.pairing.client).toBe("antigravity");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
    expect(await states()).toEqual(["checked 2/2"]);
    const turns = await core.noteTurnsForMind(mindId);
    expect(turns.map((each) => [each.id, each.request])).toEqual([
      [first.turnId, translate("en", "checks.inConversation.request")],
    ]);
    expect(offerIn(run.runs[0] as RunRequest)?.sentences.map((each) => each.text)).toEqual([
      FERRY,
      OFFICE,
    ]);
  }, 90_000);

  // protects=#4343: the request the person sees is the interface language's sentence, and a Chinese one takes the Check's path as the English one does; fails_when=the Chinese words lose the Note's sentences
  it("asks in Chinese when the interface is, with the same check data", async () => {
    const run = makeRunner(checkEvery);
    const { core, mindId, ends, press } = await setup(run.adapter);
    await core.updateSettings({ user: { language: "zh-CN" } });
    const started = startedIn(await press());
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
    const turn = (await core.noteTurnsForMind(mindId)).find((each) => each.id === started.turnId);
    expect(turn?.request).toBe("对照我的文档核对这篇笔记。");
    expect(offerIn(run.runs[0] as RunRequest)?.sentences).toHaveLength(2);
  }, 90_000);

  // protects=#4343: the path is chosen by what the core marks the request as, not by its words: a Check request with any words carries the check data, the same words unmarked don't; fails_when=changing the sentence or its translation drops the Note's sentences from the request
  it("takes the Check's path by its mark, whatever the request's words", async () => {
    const run = makeRunner(async (_agent, request) => ({
      kind: "finished",
      reply: offerIn(request) ? "With check data." : "Without.",
    }));
    const { core, mindId } = await setup(run.adapter);
    const words = "Have a look at the ferry times.";

    const marked = await core.askInNote({ mindId, words, purpose: { kind: "check" } });
    expect(marked.kind).toBe("started");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(async () => (await core.noteTurnsForMind(mindId)).at(-1)?.outcome, { timeout: 30_000 })
      .toBe("landed");
    const unmarked = await core.askInNote({ mindId, words });
    expect(unmarked.kind).toBe("started");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(2);

    expect(offerIn(run.runs[0] as RunRequest)?.sentences).toHaveLength(2);
    expect(offerIn(run.runs[1] as RunRequest)).toBeNull();
  }, 90_000);

  // protects=#4343: presses while the Check's request is held behind a running turn are that one request, and it runs once when the turn ends; fails_when=a second press sends a second request or the held one never runs
  it("keeps one request for presses while it is held behind a running turn", async () => {
    let release: () => void = () => undefined;
    const typedEnds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = makeRunner(async (agent, request) => {
      if (offerIn(request)) return checkEvery(agent, request);
      await typedEnds;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe("started");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    const [one, two] = (await Promise.all([press(), press()])).map(startedIn);
    const three = startedIn(await press());
    expect(two?.turnId).toBe(one?.turnId);
    expect(three.turnId).toBe(one?.turnId);
    const waiting = await core.noteTurnsForMind(mindId);
    expect(waiting).toHaveLength(2);
    expect(waiting.at(-1)).toMatchObject({ id: one?.turnId });
    expect(await states()).toEqual(["checking 0/0"]);

    release();
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
    expect(run.runs).toHaveLength(2);
    expect(await states()).toEqual(["checked 2/2"]);
  }, 90_000);

  // protects=#4343: a Check pressed while a typed turn runs is told to the window as queued, with its conversation, and told again once its own turn starts, so the button says Queued… and then Checking…; one pressed with nothing running is never queued; fails_when=the window hears it as checking while it waits, or never hears it start
  it("tells the window the Check waits behind a running turn until its own starts", async () => {
    let release: () => void = () => undefined;
    const typedEnds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = makeRunner(async (agent, request) => {
      if (offerIn(request)) return checkEvery(agent, request);
      await typedEnds;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, mindId, ends, told, press } = await setup(run.adapter);

    expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe("started");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    const { conversationId } = startedIn(await press());
    expect(told).toEqual([
      { mindId, pairing: expect.anything(), at: expect.any(String), conversationId, queued: true },
    ]);

    release();
    await expect.poll(() => told.length, { timeout: 30_000 }).toBe(2);
    expect(told[1]).toEqual({ ...told[0], queued: undefined });
    expect("queued" in (told[1] ?? {})).toBe(false);
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });

    startedIn(await press());
    expect(told).toHaveLength(3);
    expect("queued" in (told[2] ?? {})).toBe(false);
  }, 90_000);

  // protects=#4343: Stop while the Check waits behind a typed turn takes its request out of the queue, so the button returns to Check, the request is never sent and the typed turn still finishes; fails_when=Stop stops the typed turn, leaves the button queued, or the request runs after
  it("takes the waiting request out of the queue with Stop", async () => {
    let release: () => void = () => undefined;
    const typedEnds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = makeRunner(async (_agent, _request) => {
      await typedEnds;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    const typed = await core.askInNote({ mindId, words: "Summarise this note." });
    if (typed.kind !== "started") throw new Error("The typed request did not start.");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    const { turnId } = startedIn(await press());
    await core.stopItemCheck({ kind: "note", mindId });
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
    expect((await states())[0]).not.toMatch(/^checking/);

    release();
    const outcomeOf = async (id: string) =>
      (await core.noteTurnsForMind(mindId)).find((each) => each.id === id)?.outcome;
    await expect.poll(() => outcomeOf(typed.turnId), { timeout: 30_000 }).toBe("landed");
    expect(await outcomeOf(turnId)).not.toBe("waiting");
    expect(run.runs).toHaveLength(1);
  }, 90_000);

  // protects=#4343: Send now on the Check's waiting request sends it into the running request at once, and the window hears the Check start when its program takes it; fails_when=Send now leaves the button queued or the Check never ends
  it("starts the waiting Check at once with Send now", async () => {
    let takenWith = "";
    const run = makeRunner(async (_agent, request) => {
      const sent = await new Promise<{ id: string; prompt: string }>((resolve) =>
        request.own?.meanwhile?.((id, prompt) =>
          resolve({ id, prompt: typeof prompt === "function" ? prompt() : prompt }),
        ),
      );
      takenWith = sent.prompt;
      request.progress?.({ kind: "taken", id: sent.id });
      return { kind: "finished", reply: "Checked." };
    });
    const { core, mindId, ends, told, press } = await setup(run.adapter);

    expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe("started");
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    const { conversationId, turnId } = startedIn(await press());
    expect(told.at(-1)?.queued).toBe(true);

    await core.sendNowInNote(conversationId, turnId);
    await expect.poll(() => told.length, { timeout: 30_000 }).toBe(2);
    expect("queued" in (told[1] ?? {})).toBe(false);
    expect(takenWith).toContain("Check this note against my Documents.");
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
  }, 90_000);

  // protects=#4343: Stop on the button stops the Check's turn, and a held request is dropped unsent; fails_when=Stop leaves the turn running or the button checking
  it("stops the Check's turn, and drops a held one, with Stop", async () => {
    const run = makeRunner(async (_agent, request) => untilStopped(request));
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    startedIn(await press());
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    await core.stopItemCheck({ kind: "note", mindId });
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
    expect((await states())[0]).not.toMatch(/^checking/);
  }, 90_000);

  // protects=#4343: deleting the conversation, or taking back the agreement, while the Check's turn runs ends the Check as stopped, as it ends a typed one, so the button returns to Check; fails_when=the button stays checking or shows a failure the typed Check doesn't
  it("ends the Check when its conversation is deleted or the agreement taken back", async () => {
    const run = makeRunner(async (_agent, request) => untilStopped(request));
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    const deleted = startedIn(await press());
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(1);
    await core.deleteNoteConversation(deleted.conversationId);
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
    expect((await states())[0]).not.toMatch(/^checking/);

    const revoked = startedIn(await press());
    await expect.poll(() => run.runs.length, { timeout: 30_000 }).toBe(2);
    await core.revokeConsent("hosted-agents", `agent:${revoked.pairing.id}`);
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(2);
    expect(ends[1]).toMatchObject({ mindId, outcome: "stopped" });
    expect((await states())[0]).not.toMatch(/^checking/);
    const typedLine = (await core.noteTurnsForMind(mindId)).find(
      (each) => each.id === revoked.turnId,
    );
    expect(typedLine).toMatchObject({ outcome: "failed", problem: "access" });
  }, 90_000);
});

describe("a file's Check where only a conversation checks (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const fileChecking = AGENT_CLIENT_DEFINITIONS.filter((each) => isSealedCheckClient(each.id));
  const antigravity = AGENT_CLIENT_DEFINITIONS.find((each) => each.id === "antigravity")?.name;

  // protects=#4343: a file's Check on a program that checks only in a Note's conversation names the programs whose definitions run a background Check, installed ones first, else every one to install; fails_when=the names are a typed list, or an uninstalled program is named as one that can
  it("names the programs that check files, from their definitions", async () => {
    const installedRun = makeRunner(checkEvery);
    const installed = await setup(installedRun.adapter);
    expect(
      await installed.core.checkItem({ item: { kind: "file", documentId: installed.harbour.id } }),
    ).toMatchObject({
      kind: "ask",
      conversationOnly: {
        agent: antigravity,
        can: fileChecking.map((each) => each.name),
        installed: true,
      },
    });

    const onlyRun = makeRunner(checkEvery, (client) => client === "antigravity");
    const only = await setup(onlyRun.adapter);
    expect(
      await only.core.checkItem({ item: { kind: "file", documentId: only.harbour.id } }),
    ).toMatchObject({
      kind: "ask",
      conversationOnly: {
        agent: antigravity,
        can: fileChecking.map((each) => each.name),
        installed: false,
      },
    });
    expect(onlyRun.runs).toHaveLength(0);
  }, 90_000);

  // protects=#4343: the line copied for a program connected from outside says file for a file, and that program's read_request still finds the file's request by the name the line gives; fails_when=the line says note, or the request isn't found by the file's name
  it("copies a line that says file, and the outside program finds the file's request", async () => {
    const links: string[] = [];
    const run = makeRunner(checkEvery);
    const { core, harbour, bay } = await setup(run.adapter, {
      openLink: async (url) => {
        links.push(url);
      },
    });
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [bay.id],
      propose: false,
    });
    await core.checkItem({ item: { kind: "file", documentId: harbour.id }, pairingId: "none" });
    const check = await connectToFileCheck(core, harbour.id);
    await core.askAgent({ pairingId: pairing.id, mindId: check.targetId, ask: { kind: "check" } });
    const line = new URL(links[0] ?? "about:blank").searchParams.get("q") ?? "";
    const title = line.match(/^Check my file “(.+)” in IncarnaMind against my Documents\.$/)?.[1];
    expect(title, line).toBeTruthy();

    const agent = await connectLegacyAgent(launch);
    const read = structured<{ mindId: string; request: string }>(
      await agent.callTool({ name: "read_request", arguments: { note: title } }),
    );
    expect(read.mindId).toBe(check.targetId);
    expect(read.request).toContain(`My message is about my file “${title}” in IncarnaMind`);
  }, 90_000);
});
