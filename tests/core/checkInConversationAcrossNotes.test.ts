/**
 * The conversation is the User's across Notes (ADR-0034): a Check or a request asked from Note A
 * while a request of Note B runs in it waits there behind B's, and stays Note A's whichever way it
 * goes, in turn, by Send now or not at all (#4343).
 */

import { beforeAll, describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import {
  FERRY,
  gate,
  makeRunner,
  offerIn,
  type RunRequest,
  reportSupported,
  sentQueue,
  setup,
  startedIn,
} from "../helpers/checkInConversation";

const SECONDS = { timeout: 30_000 };

/** A program whose typed requests, and each Note's Check, wait for their gate when one is set. */
function gatedRunner() {
  const waits = { typed: Promise.resolve(), check: new Map<string, Promise<void>>() };
  const queues = new Map<RunRequest, ReturnType<typeof sentQueue>>();
  const run = makeRunner(async (agent, request) => {
    queues.set(request, sentQueue(request));
    const offer = offerIn(request);
    if (offer) {
      await (waits.check.get(offer.mindId) ?? Promise.resolve());
      await reportSupported(agent, offer, request);
      return { kind: "finished", reply: "Both sentences are backed." };
    }
    await waits.typed;
    return { kind: "finished", reply: "A summary." };
  });
  return { ...run, waits, queues };
}

/** Kestrel (A) and Tide (B), each asked in one conversation, which both Notes now continue. */
async function twoNotesOneConversation(files = false) {
  const run = gatedRunner();
  const ctx = await setup(run.adapter, { files });
  const { core } = ctx;
  const tide = await ctx.addNote("Tide notes");
  const turnOf = async (mindId: string, turnId: string) =>
    (await core.noteTurnsForMind(mindId)).find((each) => each.id === turnId);
  const landed = async (mindId: string, turnId: string) =>
    expect.poll(async () => (await turnOf(mindId, turnId))?.outcome, SECONDS).toBe("landed");
  const first = await core.askInNote({ mindId: ctx.mindId, words: "Summarise this note." });
  if (first.kind !== "started") throw new Error("Kestrel's request did not start.");
  await landed(ctx.mindId, first.turnId);
  const { conversationId } = first;
  const second = await core.askInNote({
    mindId: tide.mindId,
    words: "Summarise this note.",
    conversationId,
  });
  if (second.kind !== "started") throw new Error("Tide's request did not start.");
  await landed(tide.mindId, second.turnId);
  const uses = async (mindId: string) => (await core.listAiUse(mindId)).length;
  return { ...ctx, run, A: ctx.mindId, B: tide.mindId, conversationId, turnOf, landed, uses };
}

type Shared = Awaited<ReturnType<typeof twoNotesOneConversation>>;

/** What a run's program has been handed of the requests sent into it. */
const queueOf = (s: Shared, request: RunRequest | undefined) => async () => {
  await expect.poll(() => request && s.run.queues.has(request), SECONDS).toBe(true);
  const queue = request && s.run.queues.get(request);
  if (!queue) throw new Error("The run took no requests sent into it.");
  return queue;
};

/** Tide's typed request, running until `going` opens. */
async function tideTyped(s: Shared) {
  const going = gate();
  s.run.waits.typed = going.opened;
  const runs = s.run.runs.length;
  const start = await s.core.askInNote({
    mindId: s.B,
    words: "What leaves from Pier 2?",
    conversationId: s.conversationId,
  });
  if (start.kind !== "started") throw new Error("Tide's typed request did not start.");
  await expect.poll(() => s.run.runs.length, SECONDS).toBe(runs + 1);
  return { going, turnId: start.turnId, queue: queueOf(s, s.run.runs[runs]) };
}

/** Tide's Check, running until `going` opens. */
async function tideCheck(s: Shared) {
  const going = gate();
  s.run.waits.check.set(s.B, going.opened);
  const runs = s.run.runs.length;
  const started = startedIn(await s.pressOn(s.B));
  expect(started.conversationId).toBe(s.conversationId);
  await expect.poll(() => s.run.runs.length, SECONDS).toBe(runs + 1);
  return { going, turnId: started.turnId, queue: queueOf(s, s.run.runs[runs]) };
}

/** Kestrel's Check, pressed while Tide's request runs: it waits in the conversation, Kestrel's. */
async function kestrelCheckWaits(s: Shared) {
  const runs = s.run.runs.length;
  const started = startedIn(await s.press());
  expect(started.conversationId).toBe(s.conversationId);
  expect(s.told.at(-1)).toMatchObject({
    mindId: s.A,
    conversationId: s.conversationId,
    queued: true,
  });
  expect(s.ends).toEqual([]);
  expect(await s.turnOf(s.A, started.turnId)).toMatchObject({
    mindId: s.A,
    mindTitle: "Kestrel notes",
    outcome: "held",
    purpose: { kind: "check" },
  });
  expect(await s.turnOf(s.B, started.turnId)).toBeUndefined();
  expect(s.run.runs).toHaveLength(runs);
  return started.turnId;
}

/** Kestrel's Check ran in a request of its own, given Kestrel's sentences, its marks on Kestrel. */
async function kestrelChecked(s: Shared, usesBefore: number) {
  await expect.poll(() => s.ends.filter((end) => end.mindId === s.A).length, SECONDS).toBe(1);
  expect(s.ends.find((end) => end.mindId === s.A)).toMatchObject({ outcome: "landed" });
  expect(s.run.runs.filter((request) => offerIn(request)?.mindId === s.A)).toHaveLength(1);
  expect(await s.statesOf(s.A)).toEqual(["checked 2/2"]);
  expect(await s.uses(s.A)).toBeGreaterThan(usesBefore);
}

describe("a Check or request from one Note while another Note's runs in their conversation (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4343: Kestrel's Check pressed while Tide's typed request runs waits behind it and then checks Kestrel, Tide keeping its own; fails_when=the Check fails at once as busy, or runs against Tide
  it.each([false, true])(
    "checks Kestrel after Tide's typed request, left to run in turn, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideTyped(s);
      const tideStates = await s.statesOf(s.B);
      const usesBefore = await s.uses(s.A);
      await kestrelCheckWaits(s);

      tide.going.open();
      await s.landed(s.B, tide.turnId);
      const tideUses = await s.uses(s.B);
      await kestrelChecked(s, usesBefore);
      expect(await s.statesOf(s.B)).toEqual(tideStates);
      expect(await s.uses(s.B)).toBe(tideUses);
    },
    90_000,
  );

  // protects=#4343: Send now on Kestrel's waiting Check is never handed into Tide's request, whose grant is Tide's: it goes as soon as Tide's ends, in a request of Kestrel's own; fails_when=Tide's program is handed it and its marks land on Tide
  it.each([false, true])(
    "sends Kestrel's Check on Send now in a request of its own after Tide's, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideTyped(s);
      const usesBefore = await s.uses(s.A);
      const turnId = await kestrelCheckWaits(s);

      const handed = await tide.queue();
      await s.core.sendNowInNote(s.conversationId, turnId);
      expect(handed.queued).toEqual([]);
      expect((await s.turnOf(s.A, turnId))?.outcome).toBe("waiting");

      tide.going.open();
      await s.landed(s.B, tide.turnId);
      // Still not handed once Tide's request has ended, layout or not (#4392).
      expect(handed.queued).toEqual([]);
      const tideUses = await s.uses(s.B);
      await kestrelChecked(s, usesBefore);
      expect(await s.uses(s.B)).toBe(tideUses);
    },
    90_000,
  );

  // protects=#4343: Stop on Kestrel's waiting Check takes it back and Tide's request goes on untouched; fails_when=Stop stops Tide's request, or Kestrel's Check runs after
  it("takes Kestrel's waiting Check back on Stop, leaving Tide's request", async () => {
    const s = await twoNotesOneConversation();
    const tide = await tideTyped(s);
    const turnId = await kestrelCheckWaits(s);

    await s.core.stopItemCheck({ kind: "note", mindId: s.A });
    await expect.poll(() => s.ends.length, SECONDS).toBe(1);
    expect(s.ends[0]).toMatchObject({ mindId: s.A, outcome: "stopped" });
    expect(await s.turnOf(s.A, turnId)).toBeUndefined();

    const runs = s.run.runs.length;
    tide.going.open();
    await s.landed(s.B, tide.turnId);
    expect(s.run.runs).toHaveLength(runs);
    expect((await s.statesOf(s.A))[0]).not.toMatch(/^check(ed|ing)/);
  }, 90_000);

  // protects=#4343: Kestrel's Check pressed while Tide's Check runs waits behind it; each Note gets its own marks; fails_when=Kestrel's Check fails as busy or its marks land on Tide
  it.each([false, true])(
    "checks Kestrel after Tide's Check, left to run in turn, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideCheck(s);
      const usesBefore = await s.uses(s.A);
      await kestrelCheckWaits(s);

      tide.going.open();
      await expect.poll(() => s.ends.filter((end) => end.mindId === s.B).length, SECONDS).toBe(1);
      expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
      const tideUses = await s.uses(s.B);
      await kestrelChecked(s, usesBefore);
      expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
      expect(await s.uses(s.B)).toBe(tideUses);
    },
    90_000,
  );

  // protects=#4343: Send now on Kestrel's Check behind Tide's Check sends it after Tide's in its own request; fails_when=it is handed into Tide's Check
  it("sends Kestrel's Check on Send now after Tide's Check, in its own request", async () => {
    const s = await twoNotesOneConversation();
    const tide = await tideCheck(s);
    const usesBefore = await s.uses(s.A);
    const turnId = await kestrelCheckWaits(s);

    const handed = await tide.queue();
    await s.core.sendNowInNote(s.conversationId, turnId);
    expect(handed.queued).toEqual([]);

    tide.going.open();
    await kestrelChecked(s, usesBefore);
    expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
  }, 90_000);

  // protects=#4343: Stop on Kestrel's Check waiting behind Tide's Check leaves Tide's Check running to its marks; fails_when=Stop stops Tide's Check
  it.each([false, true])(
    "takes Kestrel's Check back on Stop, leaving Tide's Check, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideCheck(s);
      await kestrelCheckWaits(s);

      await s.core.stopItemCheck({ kind: "note", mindId: s.A });
      await expect.poll(() => s.ends.length, SECONDS).toBe(1);
      expect(s.ends[0]).toMatchObject({ mindId: s.A, outcome: "stopped" });

      tide.going.open();
      await expect.poll(() => s.ends.length, SECONDS).toBe(2);
      expect(s.ends[1]).toMatchObject({ mindId: s.B, outcome: "landed" });
      expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
      expect((await s.statesOf(s.A))[0]).not.toMatch(/^check(ed|ing)/);
    },
    90_000,
  );
});

describe("a Note taken away while its Check waits behind another Note's request (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  const deleted = {
    away: (s: Shared) => s.core.deleteMind(s.A),
    back: async (s: Shared) => {
      await s.core.restore([{ kind: "mind", id: s.A }]);
    },
  };
  const outOfReach = {
    away: async (s: Shared) => {
      const walled = await s.core.createLibraryGroup({
        name: "Private",
        description: "",
        keepInside: true,
      });
      await s.core.moveToFolder({ mindIds: [s.A], folderId: walled.id });
    },
    back: async (s: Shared) => {
      await s.core.moveToFolder({ mindIds: [s.A], folderId: s.bay.id });
    },
  };

  /** Kestrel's Check ended as never sent, no request ran on Kestrel, and nothing shows it running. */
  async function kestrelCheckDropped(s: Shared, turnId: string) {
    await expect.poll(() => s.ends.filter((end) => end.mindId === s.A).length, SECONDS).toBe(1);
    expect(s.ends.find((end) => end.mindId === s.A)).toMatchObject({ outcome: "stopped" });
    expect((await s.core.listRunningChecks()).ownAi).toEqual([]);
    expect(s.run.runs.filter((request) => offerIn(request)?.mindId === s.A)).toEqual([]);
    return async () => expect((await s.turnOf(s.A, turnId))?.outcome).toBe("unsent");
  }

  /** Back in reach, Kestrel's Check and one sentence's Check each run and land. */
  async function kestrelChecksAgain(s: Shared) {
    startedIn(await s.press());
    await expect.poll(() => s.ends.filter((end) => end.mindId === s.A).length, SECONDS).toBe(2);
    expect(s.ends.filter((end) => end.mindId === s.A).at(-1)).toMatchObject({ outcome: "landed" });
    expect(await s.statesOf(s.A)).toEqual(["checked 2/2"]);
    const blockId = s.blockIds[0] ?? "";
    const sentence = await s.core.checkSentences({
      requestId: crypto.randomUUID(),
      mindId: s.A,
      action: "check-against-documents",
      from: { blockId, offset: 0 },
      to: { blockId, offset: FERRY.length },
    });
    expect(sentence).toMatchObject({ kind: "checked", checked: 1 });
  }

  for (const [how, move] of [
    ["deleted", deleted],
    ["moved out of reach", outOfReach],
  ] as const) {
    // protects=#4343: a Check waiting behind another Note's request ends as never sent when its Note is deleted or moved out of the program's reach, so the Note shows Check again and its next Checks run; fails_when=it stays Queued for ever, Check again returns the dead request, or one sentence's Check is cancelled as running
    it.each([false, true])(
      `ends Kestrel's waiting Check when Kestrel is ${how}, and checks it again once back, conversation files %s`,
      async (files) => {
        const s = await twoNotesOneConversation(files);
        const tide = await tideTyped(s);
        const turnId = await kestrelCheckWaits(s);

        await move.away(s);
        tide.going.open();
        await s.landed(s.B, tide.turnId);
        const unsent = await kestrelCheckDropped(s, turnId);

        await move.back(s);
        await unsent();
        await kestrelChecksAgain(s);
      },
      90_000,
    );
  }

  // protects=#4343: only the waiting messages of the Note taken away are kept unsent; Tide's own follow-up waiting after Kestrel's Check still runs; fails_when=Tide's follow-up is kept unsent with Kestrel's Check
  it("still sends Tide's waiting follow-up when Kestrel's waiting Check is dropped", async () => {
    const s = await twoNotesOneConversation();
    const tide = await tideTyped(s);
    const turnId = await kestrelCheckWaits(s);
    const followUp = await s.core.askInNote({
      mindId: s.B,
      words: "When does the office open?",
      conversationId: s.conversationId,
      intoRunning: true,
    });
    if (followUp.kind !== "sent")
      throw new Error(`Tide's follow-up did not wait: ${followUp.kind}`);

    await deleted.away(s);
    tide.going.open();
    await s.landed(s.B, followUp.turnId);
    const unsent = await kestrelCheckDropped(s, turnId);
    await deleted.back(s);
    await unsent();
  }, 90_000);

  // protects=#4343: Kestrel's Check sent on Send now into Tide's request, and Kestrel then taken away, is kept never sent when Tide's ends, not begun on Kestrel to fail; fails_when=a request begins on the deleted Note and ends failed
  it("keeps Kestrel's sent Check never sent when Kestrel is deleted before Tide's ends", async () => {
    const s = await twoNotesOneConversation();
    const tide = await tideTyped(s);
    const turnId = await kestrelCheckWaits(s);
    await tide.queue();
    await s.core.sendNowInNote(s.conversationId, turnId);

    await deleted.away(s);
    tide.going.open();
    await s.landed(s.B, tide.turnId);
    const unsent = await kestrelCheckDropped(s, turnId);
    await deleted.back(s);
    await unsent();
  }, 90_000);
});

describe("a request typed in one Note while another Note's Check runs (#3731, #4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  /**
   * Typed into the conversation while Tide's Check runs, it is a follow-up about Tide, as the
   * input says while a request runs ("Working in Tide notes"): it waits behind the Check, Tide's.
   */
  async function followUpWaits(s: Shared) {
    const start = await s.core.askInNote({
      mindId: s.A,
      words: "When does the office open?",
      conversationId: s.conversationId,
      intoRunning: true,
    });
    if (start.kind !== "sent") throw new Error(`The follow-up did not wait: ${start.kind}`);
    expect(await s.turnOf(s.B, start.turnId)).toMatchObject({
      mindId: s.B,
      mindTitle: "Tide notes",
      outcome: "held",
    });
    expect(await s.turnOf(s.A, start.turnId)).toBeUndefined();
    return start.turnId;
  }

  const aboutTide = (s: Shared, request: RunRequest | undefined) => {
    const text = request?.prompt ?? "";
    expect(text).toContain("When does the office open?");
    expect(text).toContain(s.B);
    expect(text).not.toContain(s.A);
  };

  // protects=#3731: a request typed while Tide's Check runs goes after it as a follow-up about Tide, and Kestrel is left as it was; fails_when=it is refused, or writes about Kestrel
  it.each([false, true])(
    "asks the follow-up about Tide after Tide's Check, left to run in turn, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideCheck(s);
      const kestrelStates = await s.statesOf(s.A);
      const turnId = await followUpWaits(s);

      tide.going.open();
      await s.landed(s.B, turnId);
      aboutTide(s, s.run.runs.at(-1));
      expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
      expect(await s.statesOf(s.A)).toEqual(kestrelStates);
    },
    90_000,
  );

  // protects=#3731: Send now hands the follow-up into Tide's running request, as a follow-up of the same Note is; fails_when=it waits for the Check to end
  it.each([false, true])(
    "hands the follow-up into Tide's Check on Send now, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideCheck(s);
      const turnId = await followUpWaits(s);

      const handed = await tide.queue();
      await s.core.sendNowInNote(s.conversationId, turnId);
      // On the files path the hand-in follows the files' layout (#4392).
      await expect.poll(() => handed.queued.map((each) => each.id), SECONDS).toEqual([turnId]);

      tide.going.open();
      await expect.poll(() => s.ends.length, SECONDS).toBe(1);
      expect(s.ends[0]).toMatchObject({ mindId: s.B, outcome: "landed" });
      expect(await s.statesOf(s.B)).toEqual(["checked 2/2"]);
      // The stand-in leaves the handed follow-up untaken, so core carries it in a new run; wait
      // for it to land before teardown closes the database and deletes the data folder (#1741).
      await s.landed(s.B, turnId);
    },
    90_000,
  );

  // protects=#3731: discarding the waiting follow-up leaves Tide's Check running to its marks; fails_when=Tide's Check is stopped
  it.each([false, true])(
    "discards the waiting follow-up, leaving Tide's Check, conversation files %s",
    async (files) => {
      const s = await twoNotesOneConversation(files);
      const tide = await tideCheck(s);
      const turnId = await followUpWaits(s);

      expect(await s.core.discardInNote(s.conversationId, turnId)).toBe(true);
      const runs = s.run.runs.length;
      tide.going.open();
      await expect.poll(() => s.ends.length, SECONDS).toBe(1);
      expect(s.ends[0]).toMatchObject({ mindId: s.B, outcome: "landed" });
      expect(s.run.runs).toHaveLength(runs);
      expect(await s.turnOf(s.B, turnId)).toBeUndefined();
    },
    90_000,
  );
});
