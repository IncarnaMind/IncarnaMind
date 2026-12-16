/**
 * What a Note's Check in its conversation hands its program, and what it ends as, on a program
 * with no background Check (#4343): each Check gets the check data drawn for it, a Check taken back
 * stays reachable when storage fails, and a Check whose program marked nothing says so.
 */

import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { Embedder } from "../../src/core/adapters";
import { createFakeEmbedder } from "../../src/core/embedding/fake";
import { openDatabase } from "../../src/core/storage";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, resultText } from "../helpers/agents";
import {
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
} from "../helpers/checkInConversation";
import { turnOnEmbeddings } from "../helpers/embedding";
import { connectToMind } from "../helpers/mindClient";
import { editMind } from "../helpers/minds";

const SECONDS = { timeout: 30_000 };

/** The fake embedding model, whose searches wait while `hold` is shut. */
function heldEmbedder() {
  const fake = createFakeEmbedder();
  let shut: Promise<void> | null = null;
  let open: () => void = () => undefined;
  const counts = { waiting: 0, running: 0, done: 0 };
  const embedder: Embedder = {
    ...fake,
    async embed(text, ...rest) {
      counts.running += 1;
      try {
        if (shut) {
          counts.waiting += 1;
          await shut;
        }
        return await fake.embed(text, ...rest);
      } finally {
        counts.running -= 1;
        counts.done += 1;
      }
    },
  };
  return {
    embedder,
    counts,
    shut: () => {
      shut = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    /** Searches from now go at once; those already waiting go on `release`. */
    unshut: () => {
      const release = open;
      shut = null;
      return release;
    },
  };
}

describe("what a Note's Check in its conversation is handed (#4343)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4343: a Check taken back while its check data is still drawn never hands that data to the next Check, which gets the Note as it is now; fails_when=the late draw replaces the next Check's data and its program is asked about a sentence the Note no longer holds
  it.each([false, true])(
    "hands the next Check its own data when one taken back finishes drawing after it, conversation files %s",
    async (files) => {
      const typed = gate();
      const given: string[][] = [];
      let queue: ReturnType<typeof sentQueue> | undefined;
      const run = makeRunner(async (agent, request) => {
        queue = sentQueue(request);
        await typed.opened;
        const sent = await queue.next();
        const offer = offerInPrompt(sent.prompt);
        request.progress?.({ kind: "taken", id: sent.id });
        given.push(offer?.sentences.map((each) => each.text) ?? []);
        if (offer) await reportSupported(agent, offer, request);
        return { kind: "finished", reply: "The ferry sentence is backed." };
      });
      const held = heldEmbedder();
      const { core, mindId, ends, press, states } = await setup(run.adapter, {
        embedder: held.embedder,
        files,
      });
      await turnOnEmbeddings(core);
      await expect
        .poll(() => held.counts.done > 0 && held.counts.running === 0, SECONDS)
        .toBe(true);

      expect((await core.askInNote({ mindId, words: "Summarise this note." })).kind).toBe(
        "started",
      );
      await expect.poll(() => run.runs.length, SECONDS).toBe(1);
      const withdrawn = startedIn(await press());
      held.shut();
      await core.sendNowInNote(withdrawn.conversationId, withdrawn.turnId);
      await expect.poll(() => held.counts.waiting, SECONDS).toBeGreaterThan(0);
      await core.stopItemCheck({ kind: "note", mindId });
      await expect.poll(() => ends.length, SECONDS).toBe(1);
      expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });

      const client = await connectToMind(core, mindId);
      editMind(client, (blocks) => blocks.slice(0, 1));
      await client.settled();
      const release = held.unshut();
      const next = startedIn(await press());
      await core.sendNowInNote(next.conversationId, next.turnId);
      await expect.poll(() => queue?.queued.length, SECONDS).toBe(1);

      const doneBefore = held.counts.done;
      release();
      await expect
        .poll(() => held.counts.done > doneBefore && held.counts.running === 0, SECONDS)
        .toBe(true);
      typed.open();
      await expect.poll(() => ends.length, SECONDS).toBe(2);
      expect(given).toEqual([[FERRY]]);
      expect(ends[1]).toMatchObject({ mindId, outcome: "landed" });
      expect(await states()).toEqual(["checked 1/1"]);
    },
    90_000,
  );

  // protects=#4343: Stop on a Check sent into a running request whose deletion can't be written leaves the Check where it was and says so, and Stop again takes it back; fails_when=the request leaves the run's queue but stays waiting in storage, and Stop again stops the typed request instead
  it("keeps a Check sent into a run when its Stop can't be written, and takes it back on Stop again", async () => {
    const typed = gate();
    let queue: ReturnType<typeof sentQueue> | undefined;
    const run = makeRunner(async (_agent, request) => {
      queue = sentQueue(request);
      await typed.opened;
      return { kind: "finished", reply: "A summary." };
    });
    const { core, dataDir, mindId, ends, press } = await setup(run.adapter);
    const turnOf = async (id: string) =>
      (await core.noteTurnsForMind(mindId)).find((each) => each.id === id);
    const first = await core.askInNote({ mindId, words: "Summarise this note." });
    if (first.kind !== "started") throw new Error("The typed request did not start.");
    await expect.poll(() => run.runs.length, SECONDS).toBe(1);
    const { conversationId, turnId } = startedIn(await press());
    await core.sendNowInNote(conversationId, turnId);
    await expect.poll(() => queue?.queued.length, SECONDS).toBe(1);

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(`CREATE TRIGGER refuse_discard BEFORE UPDATE ON own_ai_turns WHEN OLD.id = '${turnId}'
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      await expect(core.stopItemCheck({ kind: "note", mindId })).rejects.toThrow(
        translate("en", "error.noteAsk.notDiscarded"),
      );
      expect(queue?.queued.map((each) => each.id)).toEqual([turnId]);
      expect(ends).toEqual([]);
      db.run("DROP TRIGGER refuse_discard");
    } finally {
      db.close();
    }

    await core.stopItemCheck({ kind: "note", mindId });
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(ends[0]).toMatchObject({ mindId, outcome: "stopped" });
    expect(queue?.queued).toEqual([]);
    expect(await turnOf(turnId)).toBeUndefined();
    typed.open();
    await expect.poll(async () => (await turnOf(first.turnId))?.outcome, SECONDS).toBe("landed");
  }, 90_000);

  // protects=#4343: a Check whose program answers without reporting marks none of the sentences it was given, so it doesn't show as done but says no marks came back; fails_when=the Check ends as landed while its sentences stay not checked
  it("says no marks came back when its program answers without reporting", async () => {
    const run = makeRunner(async () => ({ kind: "finished", reply: "Both sentences look fine." }));
    const { core, mindId, ends, press, states } = await setup(run.adapter);
    const { turnId } = startedIn(await press());
    await expect.poll(() => ends.length, SECONDS).toBe(1);
    expect(offerInPrompt(run.runs[0]?.prompt ?? "")?.sentences).toHaveLength(2);
    expect(ends[0]).toMatchObject({ mindId, outcome: "failed", problem: "no-marks" });
    const turn = (await core.noteTurnsForMind(mindId)).find((each) => each.id === turnId);
    expect(turn).toMatchObject({ outcome: "failed", problem: "no-marks" });
    expect(await states()).toEqual(["not-checked 0/0"]);
  }, 90_000);

  // protects=#4343: a Check of a Note with nothing left to check still ends well once its program finds so; fails_when=it says no marks came back for a Note that had none to give
  it.each([false, true])(
    "ends well when nothing is left to check, conversation files %s",
    async (files) => {
      let mindId = "";
      const run = makeRunner(async (agent, request) => {
        const offer = offerIn(request);
        if (offer) {
          await reportSupported(agent, offer, request);
          return { kind: "finished", reply: "Both sentences are backed." };
        }
        const left = await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } });
        return { kind: "finished", reply: resultText(left).slice(0, 80) };
      });
      const s = await setup(run.adapter, { files });
      mindId = s.mindId;
      startedIn(await s.press());
      await expect.poll(() => s.ends.length, SECONDS).toBe(1);
      expect(await s.states()).toEqual(["checked 2/2"]);

      startedIn(await s.press());
      await expect.poll(() => s.ends.length, SECONDS).toBe(2);
      expect(offerIn(run.runs[1] as RunRequest)).toBeNull();
      expect(s.ends[1]).toMatchObject({ mindId, outcome: "landed" });
      expect(await s.states()).toEqual(["checked 2/2"]);
    },
    90_000,
  );
});
