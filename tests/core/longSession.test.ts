import { getEventListeners } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { makeRunner, setupHarbour } from "../helpers/conversationCheck";

describe("an app left open for days", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a conversation that grows prepares no statement of its own for each length it has had, so the statements the app keeps stay the same few; fails_when=a query names each turn or conversation with its own placeholder, so every request adds statements that are kept until the app quits
  it("prepares no new statement for another request in a Note", async () => {
    const { core, mind, events, pairings } = await setupHarbour(
      makeRunner(async () => ({ kind: "finished", reply: "The harbour is busy." })),
    );
    const landed = () => events.filter((event) => event.state === "landed").length;
    const askOnce = async (at: number) => {
      await core.askInNote({ mindId: mind.id, words: `Question ${at}` });
      await expect.poll(landed, { timeout: 10_000 }).toBe(at);
      await core.noteTurnsForMind(mind.id);
      await core.noteConversations();
      await core.listAgentActivity(pairings["claude-code"]?.id ?? "");
    };
    for (let at = 1; at <= 4; at++) await askOnce(at);

    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    let at = 4;
    // The Note's own text is first read a moment after it changes, on a slow machine only here.
    await expect
      .poll(
        async () => {
          prepare.mockClear();
          for (const next of [at + 1, at + 2]) await askOnce(next);
          at += 2;
          return prepare.mock.calls.map(([sql]) => sql);
        },
        { timeout: 20_000 },
      )
      .toEqual([]);
    prepare.mockRestore();
  });

  // protects=a request that ended is let go: a listener left on a signal joined to the app's own keeps the whole request in memory until the app quits; fails_when=a part of the request, such as the limit on its start, listens for its stop and never takes that back
  it("leaves nothing listening for the stop of a request that ended", async () => {
    const joined = vi.spyOn(AbortSignal, "any");
    const { core, mind, events } = await setupHarbour(
      makeRunner(async () => ({ kind: "finished", reply: "The harbour is busy." })),
    );
    await core.askInNote({ mindId: mind.id, words: "Is it busy?" });
    await expect.poll(() => events.at(-1)?.state, { timeout: 10_000 }).toBe("landed");
    const signals = joined.mock.results.map((each) => each.value as AbortSignal);
    expect(signals.length).toBeGreaterThan(0);
    await expect
      .poll(() => signals.filter((each) => getEventListeners(each, "abort").length > 0).length)
      .toBe(0);
    joined.mockRestore();
  });
});
