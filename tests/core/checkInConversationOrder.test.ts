/**
 * The Note's Check in its conversation (#4343) whatever order things happen in: the core alone says
 * which turn is the Note's Check and how it stands, whichever route asked it; Stop always takes it
 * back or stops it; and the Check goes to an installed program that can take it.
 */

import { beforeAll, describe, expect, it } from "vitest";
import {
  AGENT_CLIENT_DEFINITIONS,
  isNoteConversationClient,
  isSealedCheckClient,
} from "../../src/core/agents/clientDefinitions";
import { InvalidInputError } from "../../src/core/errors";
import { buildAgentShim } from "../helpers/agents";
import {
  checkEvery,
  FERRY,
  gate,
  makeRunner,
  offerIn,
  offerInPrompt,
  type RunRequest,
  reportSupported,
  sentQueue,
  setup,
  startedIn,
  structured,
  untilStopped,
} from "../helpers/checkInConversation";

const SECONDS = { timeout: 30_000 };

/** A typed request that runs until `typed` opens, and a Check that checks what it is given. */
function typedThenCheck(typed: Promise<void>) {
  return makeRunner(async (agent, request) => {
    if (offerIn(request)) return checkEvery(agent, request);
    await typed;
    return { kind: "finished", reply: "A summary." };
  });
}

const turnOf = async (
  core: Awaited<ReturnType<typeof setup>>["core"],
  mindId: string,
  turnId: string,
) => (await core.noteTurnsForMind(mindId)).find((each) => each.id === turnId);

describe("the Note's conversation Check, in any order (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4343: a Check whose request is stopped in its preflight, as when the agreement is taken back, tells no window it started and returns stopped, so nothing can write Checking… after its end; fails_when=the press returns started for a turn that already ended
  it("returns stopped, telling nothing, when its request ends in its preflight", async () => {
    const held = gate();
    let asked = false;
    const run = makeRunner(checkEvery, {
      status: () => {
        asked = true;
        return held.opened;
      },
    });
    const { core, mindId, ends, told, press, states } = await setup(run.adapter);
    const [pairing] = await core.listNoteAgents(mindId);
    const pressed = press();
    await expect.poll(() => asked, SECONDS).toBe(true);
    await core.revokeConsent("hosted-agents", `agent:${pairing?.id}`);
    held.open();

    expect(await pressed).toMatchObject({ kind: "own-ai", start: { kind: "stopped" } });
    expect(told).toEqual([]);
    expect(ends).toEqual([]);
    expect((await core.listRunningChecks()).ownAi).toEqual([]);
    expect((await states())[0]).not.toMatch(/^checking/);
    expect(run.runs).toHaveLength(0);
  }, 90_000);

  // protects=#4343: a Check that fails at once is told started and then failed, in that order, before its press returns, and the core follows nothing after; fails_when=the end is told before the start or the core still lists it
  it("tells started then failed for a Check that fails at once", async () => {
    const run = makeRunner(async () => ({ kind: "failed", reason: "plan-limit" }));
    const { core, mindId, ends, told, press } = await setup(run.adapter);
    const order: string[] = [];
    core.on("agents.ownCheckStarted", () => order.push("started"));
    core.on("agents.ownCheck", (end) => order.push(end.outcome));

    startedIn(await press());
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(order).toEqual(["started", "failed"]);
    expect(told).toHaveLength(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "failed", problem: "plan-limit" });
    expect((await core.listRunningChecks()).ownAi).toEqual([]);
  }, 90_000);

  // protects=#4343: Stop pressed while the press still chooses the program asks nothing, so the Check never starts; fails_when=the Check runs after Stop
  it("asks nothing when Stop comes before its request", async () => {
    const choosing = gate();
    let holding = false;
    let held = false;
    const run = makeRunner(checkEvery);
    const { core, mindId, ends, told, press, states } = await setup(run.adapter);
    run.adapter.installed = async () => {
      if (holding) {
        held = true;
        await choosing.opened;
      }
      return true;
    };
    holding = true;
    const pressed = press();
    await expect.poll(() => held, SECONDS).toBe(true);
    await core.stopItemCheck({ kind: "note", mindId });
    holding = false;
    choosing.open();

    expect(await pressed).toMatchObject({ kind: "own-ai", start: { kind: "stopped" } });
    expect(run.runs).toHaveLength(0);
    expect(told).toEqual([]);
    expect(ends).toEqual([]);
    expect(await core.noteTurnsForMind(mindId)).toEqual([]);
    expect((await states())[0]).not.toMatch(/^checking/);
  }, 90_000);

  // protects=#4343: Stop pressed while the press looks for a program, which then finds none installed, answers stopped, not that the program is missing; fails_when=the press the User stopped reports a missing program
  it("answers stopped when Stop comes while it finds no program", async () => {
    const choosing = gate();
    let held = false;
    const run = makeRunner(checkEvery);
    const { core, mindId, ends, told, press } = await setup(run.adapter);
    run.adapter.installed = async () => {
      held = true;
      await choosing.opened;
      return false;
    };
    const pressed = press();
    await expect.poll(() => held, SECONDS).toBe(true);
    await core.stopItemCheck({ kind: "note", mindId });
    choosing.open();

    expect(await pressed).toMatchObject({ kind: "own-ai", start: { kind: "stopped" } });
    expect(run.runs).toHaveLength(0);
    expect(told).toEqual([]);
    expect(ends).toEqual([]);
  }, 90_000);

  // protects=#4343: a request with no input at all is refused as one, whichever program the User has; fails_when=it throws a TypeError reading the missing request
  it("refuses a request with no input as an invalid one", async () => {
    const { core } = await setup(makeRunner(checkEvery).adapter);
    const none = undefined as unknown as Parameters<typeof core.askInNote>[0];
    await expect(core.askInNote(none)).rejects.toBeInstanceOf(InvalidInputError);
  }, 90_000);

  // protects=#4343: Send now on a waiting Check hands its program the Note's check data as an unsteered Check does, so the Check it runs lands its marks; fails_when=the steered request carries no sentences, rules or Passages
  it.each([false, true])(
    "sends the check data with a Check sent at once with Send now, conversation files %s",
    async (files) => {
      const run = makeRunner(async (agent, request) => {
        const sent = await sentQueue(request).next();
        const offer = offerInPrompt(sent.prompt);
        request.progress?.({ kind: "taken", id: sent.id });
        if (!offer) return { kind: "finished", reply: "No check data." };
        await reportSupported(agent, offer, request);
        return { kind: "finished", reply: "Both sentences are backed." };
      });
      const { core, mindId, ends, told, press, states } = await setup(run.adapter, { files });

      expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe(
        "started",
      );
      await expect.poll(() => run.runs.length, SECONDS).toBe(1);
      const { conversationId, turnId } = startedIn(await press());
      expect(told.at(-1)?.queued).toBe(true);

      await core.sendNowInNote(conversationId, turnId);
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect("queued" in (told.at(-1) ?? {})).toBe(false);
      expect(ends[0]).toMatchObject({ mindId, outcome: "landed" });
      expect(await states()).toEqual(["checked 2/2"]);
    },
    90_000,
  );

  // protects=#4343: Stop after Send now, before the program takes the Check, takes its request back, so the button returns to Check, the Check never runs and the typed request goes on; fails_when=Stop does nothing and the Check runs after
  it("takes back a Check sent with Send now that its program has not taken", async () => {
    const typed = gate();
    let queue: ReturnType<typeof sentQueue> | undefined;
    const run = makeRunner(async (_agent, request) => {
      queue = sentQueue(request);
      await typed.opened;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, mindId, ends, press, states } = await setup(run.adapter);

    const first = await core.askInNote({ mindId, words: "Summarise this note." });
    if (first.kind !== "started") throw new Error("The typed request did not start.");
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);
    const { conversationId, turnId } = startedIn(await press());
    await core.sendNowInNote(conversationId, turnId);
    await expect.poll(() => queue?.queued.length, SECONDS).toBe(1);

    await core.stopItemCheck({ kind: "note", mindId });
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
    expect(queue?.queued).toEqual([]);
    expect((await states())[0]).not.toMatch(/^checking/);

    typed.open();
    await expect
      .poll(async () => (await turnOf(core, mindId, first.turnId))?.outcome, SECONDS)
      .toBe("landed");
    expect(await turnOf(core, mindId, turnId)).toBeUndefined();
    expect(run.runs).toHaveLength(1);
  }, 90_000);

  // protects=#4343: Try again on a failed Check in the conversation is the Note's Check again: every window hears it start and end, so the button leaves Check failed for the Note's result; fails_when=the retried request is told to no window and the button keeps the old failure
  it.each([false, true])(
    "follows Try again in the conversation as the Note's Check, conversation files %s",
    async (files) => {
      let fails = true;
      const run = makeRunner(async (agent, request) => {
        if (!fails) return checkEvery(agent, request);
        fails = false;
        return { kind: "failed", reason: "other" };
      });
      const { core, mindId, ends, told, press, states } = await setup(run.adapter, { files });
      const first = startedIn(await press());
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect(ends[0]).toMatchObject({ mindId, outcome: "failed" });

      const failed = await turnOf(core, mindId, first.turnId);
      if (!failed?.purpose) throw new Error("The failed Check kept no mark.");
      const again = await core.askInNote({
        mindId,
        words: failed.request,
        purpose: failed.purpose,
        conversationId: first.conversationId,
        pairingId: first.pairing.id,
      });
      expect(again.kind).toBe("started");
      await expect.poll(() => ends.length, SECONDS).toBe(2);
      expect(told).toHaveLength(2);
      expect(told[1]).toMatchObject({ mindId, conversationId: first.conversationId });
      expect(ends[1]).toMatchObject({ mindId, outcome: "landed" });
      expect(await states()).toEqual(["checked 2/2"]);
    },
    90_000,
  );

  // protects=#4343: Check again on a checked Note gives its program every sentence again, as a background Check again does, and its report replaces the old marks; fails_when=the request carries only sentences not yet judged, or report_check refuses them as taken and the old marks stay
  it.each([false, true])(
    "gives every sentence again with Check again, and marks them anew, conversation files %s",
    async (files) => {
      const marked: number[] = [];
      const run = makeRunner(async (agent, request) => {
        const offer = offerIn(request);
        if (!offer || run.runs.length === 1) return checkEvery(agent, request);
        const report = await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: offer.mindId,
            task: offer.task,
            results: offer.sentences.map(({ n }) => ({ n, verdict: "not found", cites: [] })),
          },
        });
        marked.push(structured<{ marked: number }>(report).marked);
        return { kind: "finished", reply: "Neither is in the Harbour file now." };
      });
      const { core, mindId, ends, press, states } = await setup(run.adapter, { files });
      const look = async () =>
        (await core.checkStates([{ kind: "note", mindId }])).map((each) => each.look);
      startedIn(await press());
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect(await states()).toEqual(["checked 2/2"]);
      expect(await look()).toEqual([0]);

      startedIn(await press(true));
      await expect.poll(() => ends.length, SECONDS).toBe(2);
      expect(offerIn(run.runs[1] as RunRequest)?.sentences).toHaveLength(2);
      expect(marked).toEqual([2]);
      expect(ends[1]).toMatchObject({ mindId, outcome: "landed" });
      expect(await states()).toEqual(["checked 2/2"]);
      expect(await look()).toEqual([2]);
    },
    90_000,
  );

  // protects=#4343: a waiting Check whose words are edited into another question is that question: no longer the Note's Check, and sent with no check data; fails_when=the button stays Queued… or the edited question still carries the Note's sentences
  it("is no longer the Note's Check once its waiting words become another question", async () => {
    const typed = gate();
    const run = typedThenCheck(typed.opened);
    const { core, mindId, ends, press } = await setup(run.adapter);
    expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe("started");
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);
    const { conversationId, turnId } = startedIn(await press());

    const edit = { conversationId, turnId, clientId: "window-1" };
    await core.editHeldInNote({ ...edit, edit: { kind: "open" } });
    await core.editHeldInNote({
      ...edit,
      edit: { kind: "save", words: "When does the harbour office open?" },
    });
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });

    typed.open();
    await expect.poll(() => run.runs.length, SECONDS).toBe(2);
    expect(offerIn(run.runs[1] as RunRequest)).toBeNull();
    expect((await turnOf(core, mindId, turnId))?.purpose).toBeUndefined();
  }, 90_000);

  // protects=#4343: turning the program off while the Check is held, its editor open and no request running, ends the Check, as every dropped held request is told; fails_when=the button stays Queued… for a request that will never go
  it("ends a held Check when its program is turned off", async () => {
    const typed = gate();
    const run = typedThenCheck(typed.opened);
    const { core, mindId, ends, press } = await setup(run.adapter);
    const first = await core.askInNote({ mindId, words: "Summarise this note." });
    if (first.kind !== "started") throw new Error("The typed request did not start.");
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);
    const { conversationId, turnId, pairing } = startedIn(await press());
    await core.editHeldInNote({ conversationId, turnId, clientId: "w", edit: { kind: "open" } });
    typed.open();
    await expect
      .poll(async () => (await turnOf(core, mindId, first.turnId))?.outcome, SECONDS)
      .toBe("landed");
    expect(ends).toEqual([]);

    await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
  }, 90_000);

  // protects=#4343: a window that opens while the Check waits or runs reads it from the core, with its conversation and whether it waits, and Stop from that window stops it; fails_when=the list leaves out a conversation Check, or says queued once it runs
  it("lists a waiting and then a running Check for a window that opens", async () => {
    const typed = gate();
    const run = makeRunner(async (_agent, request) => {
      if (offerIn(request)) return untilStopped(request);
      await typed.opened;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, mindId, ends, press } = await setup(run.adapter);
    expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe("started");
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);
    const { conversationId } = startedIn(await press());
    expect((await core.listRunningChecks()).ownAi).toEqual([
      expect.objectContaining({ mindId, conversationId, queued: true }),
    ]);

    typed.open();
    await expect.poll(() => run.runs.length, SECONDS).toBe(2);
    await expect
      .poll(async () => (await core.listRunningChecks()).ownAi, SECONDS)
      .toEqual([expect.not.objectContaining({ queued: true })]);
    expect((await core.listRunningChecks()).ownAi[0]).toMatchObject({ mindId, conversationId });

    await core.stopItemCheck({ kind: "note", mindId });
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
  }, 90_000);

  // protects=#4343: one sentence's Check waits while the Note's Check runs in its conversation, as it waits for a background one; fails_when=a second Check of the same Note starts beside it
  it("holds a sentence's Check while the Note's Check runs in its conversation", async () => {
    const run = makeRunner(async (_agent, request) => untilStopped(request));
    const { core, mindId, blockIds, press } = await setup(run.adapter);
    startedIn(await press());
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);

    const blockId = blockIds[0] ?? "";
    const result = await core.checkSentences({
      requestId: crypto.randomUUID(),
      mindId,
      action: "check-against-documents",
      from: { blockId, offset: 0 },
      to: { blockId, offset: FERRY.length },
    });
    expect(result).toMatchObject({ kind: "cancelled" });
    expect(run.runs).toHaveLength(1);
    await core.stopItemCheck({ kind: "note", mindId });
  }, 90_000);
});

describe("which program takes the Note's Check (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4343: a background program that is missing falls through to an installed conversation program, as one sentence's Check does, and the missing problem shows only when nobody can take the Check; fails_when=the Check refuses with the missing program while another can take it
  it.each([false, true])(
    "goes to an installed conversation program when the background one is missing, conversation files %s",
    async (files) => {
      const programs = ["claude-code", "antigravity"];
      const run = makeRunner(checkEvery, { installed: (client) => client !== "claude-code" });
      const { ends, press, states } = await setup(run.adapter, { programs, files });
      const started = startedIn(await press());
      expect(started.pairing.client).toBe("antigravity");
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect(await states()).toEqual(["checked 2/2"]);

      const none = makeRunner(checkEvery, { installed: () => false });
      const missing = await setup(none.adapter, { programs, files });
      expect(await missing.press()).toMatchObject({
        kind: "own-ai",
        start: { kind: "problem", problem: "missing", pairing: { client: "claude-code" } },
      });
      expect(none.runs).toHaveLength(0);
    },
    90_000,
  );

  // protects=#4343: a file's Check names the conversation program that is installed, not the first listed; fails_when=the line names a program not on this computer over one that is
  it("names the installed conversation program for a file", async () => {
    const programs = AGENT_CLIENT_DEFINITIONS.filter(
      (each) => isNoteConversationClient(each.id) && !isSealedCheckClient(each.id) && each.name,
    )
      .slice(0, 2)
      .map((each) => each.id);
    const both = await setup(makeRunner(checkEvery).adapter, { programs });
    const fileOf = (core: typeof both.core, documentId: string) =>
      core.checkItem({ item: { kind: "file", documentId } });
    const listed = await fileOf(both.core, both.harbour.id);
    const firstName = listed.kind === "ask" ? listed.conversationOnly?.agent : undefined;
    const first = AGENT_CLIENT_DEFINITIONS.find((each) => each.name === firstName)?.id;
    const other = programs.find((each) => each !== first);
    if (!first || !other) throw new Error(`No two conversation programs: ${String(firstName)}`);

    const onlySecond = await setup(
      makeRunner(checkEvery, { installed: (client) => client === other }).adapter,
      { programs },
    );
    expect(await fileOf(onlySecond.core, onlySecond.harbour.id)).toMatchObject({
      kind: "ask",
      conversationOnly: { agent: AGENT_CLIENT_DEFINITIONS.find((each) => each.id === other)?.name },
    });
  }, 90_000);
});
