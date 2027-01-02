import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import type { UpdateOffer } from "../../src/shared/bridge";

const ipc = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock("electron", () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) => ipc.set(channel, listener),
  },
  powerMonitor: { on: vi.fn() },
}));
vi.mock("../../src/main/platform", () => ({ systemBrowser: { open: vi.fn() } }));

const { createUpdateOffers, serveUpdateOffers } = await import("../../src/main/updateOffer");
const { FILES_CHANNELS } = await import("../../src/shared/bridge");

const READY: UpdateOffer = { kind: "ready", version: "1.2.0" };

function offers() {
  const events = new EventEmitter();
  const core: Pick<Core, "on"> = {
    on: (event, listener) => {
      events.on(event, listener);
      return () => events.off(event, listener);
    },
  };
  const sent: (UpdateOffer | null)[] = [];
  const card = createUpdateOffers(core, (offer) => sent.push(offer));
  const meetings = (
    ...statuses: (
      | string
      | { status: string; fill?: { state: string }; transcript?: { state: string } }
    )[]
  ) =>
    events.emit(
      "meetings.changed",
      statuses.map((item, index) =>
        typeof item === "string" ? { id: `m${index}`, status: item } : { id: `m${index}`, ...item },
      ),
    );
  const turn = (turnId: string, state: string) => events.emit("agents.noteTurn", { turnId, state });
  return { events, card, sent, meetings, turn };
}

test("the card shows what the updater offers, once, and goes when it is taken back", () => {
  const { card, sent } = offers();
  card.set(READY);
  card.set({ ...READY });
  expect(sent).toEqual([READY]);
  card.set(null);
  expect(sent).toEqual([READY, null]);
});

test("while a Meeting records the card waits, and shows once it stops or pauses", () => {
  const { card, sent, meetings } = offers();
  meetings("recording", "stopped");
  card.set(READY);
  expect(card.shown()).toBeNull();
  expect(sent).toEqual([]);
  meetings("paused", "stopped");
  expect(sent).toEqual([READY]);
  meetings("recording");
  expect(sent).toEqual([READY, null]);
  meetings("stopped");
  expect(sent).toEqual([READY, null, READY]);
});

test("while an Answer is written the card waits for every one to end", () => {
  const { card, sent, events } = offers();
  events.emit("answer.started", { answerId: "a1" });
  events.emit("answer.started", { answerId: "a2" });
  card.set(READY);
  events.emit("answer.finished", { answerId: "a1", status: "done" });
  expect(sent).toEqual([]);
  events.emit("answer.failed", { answerId: "a2" });
  expect(sent).toEqual([READY]);
});

test("a request running in a Note's conversation holds the card back until it ends", () => {
  const { card, sent, turn } = offers();
  card.set({ kind: "download", version: "1.2.0" });
  expect(sent).toEqual([{ kind: "download", version: "1.2.0" }]);
  turn("t1", "working");
  turn("t1", "working");
  expect(sent.at(-1)).toBeNull();
  turn("t2", "working");
  turn("t1", "landed");
  expect(card.shown()).toBeNull();
  turn("t2", "stopped");
  expect(sent).toEqual([
    { kind: "download", version: "1.2.0" },
    null,
    { kind: "download", version: "1.2.0" },
  ]);
});

test("while a Meeting's notes are being written the card waits, and comes back when done", () => {
  const { card, sent, meetings } = offers();
  card.set(READY);
  expect(sent).toEqual([READY]);
  // Waiting on a finishing or failed transcript does not hide the card: a restart keeps the
  // recording and finishes the transcript on the next start (e2e/meetingWrongTurns.spec.ts).
  meetings({ status: "stopped", fill: { state: "waiting" }, transcript: { state: "finishing" } });
  meetings({ status: "stopped", fill: { state: "waiting" }, transcript: { state: "failed" } });
  expect(sent).toEqual([READY]);
  meetings({ status: "stopped", fill: { state: "filling" }, transcript: { state: "saved" } });
  expect(sent).toEqual([READY, null]);
  meetings({ status: "stopped", fill: { state: "filled" }, transcript: { state: "saved" } });
  expect(sent).toEqual([READY, null, READY]);
});

test("while a built-in Check or an own-AI Check runs the card waits, and comes back when every one ends", () => {
  const { card, sent, events } = offers();
  card.set(READY);
  expect(sent).toEqual([READY]);
  events.emit("check.running", {
    mindId: "m1",
    requestId: "r1",
    action: "whole-mind",
    running: true,
  });
  expect(sent).toEqual([READY, null]);
  events.emit("agents.ownCheckStarted", {
    mindId: "m2",
    pairing: { id: "p1" },
    at: "2027-01-01T00:00:00.000Z",
  });
  events.emit("check.running", {
    mindId: "m1",
    requestId: "r1",
    action: "whole-mind",
    running: false,
  });
  expect(card.shown()).toBeNull();
  events.emit("agents.ownCheck", {
    mindId: "m2",
    pairingId: "p1",
    outcome: "landed",
    problem: null,
  });
  expect(sent).toEqual([READY, null, READY]);
});

test("an own-AI Check replaced by another program on the same Note releases the card when the replacement ends", () => {
  const { card, sent, events } = offers();
  card.set(READY);
  events.emit("agents.ownCheckStarted", {
    mindId: "m1",
    pairing: { id: "program-a" },
    at: "2027-01-01T00:00:00.000Z",
  });
  events.emit("agents.ownCheckStarted", {
    mindId: "m1",
    pairing: { id: "program-b" },
    at: "2027-01-01T00:00:01.000Z",
  });
  expect(card.shown()).toBeNull();
  events.emit("agents.ownCheck", {
    mindId: "m1",
    pairingId: "program-b",
    outcome: "landed",
    problem: null,
  });
  expect(sent).toEqual([READY, null, READY]);
});

test("Restart pressed on a card whose version is no longer the one ready restarts nothing and shows the new one", () => {
  const events = new EventEmitter();
  const core: Pick<Core, "on"> = {
    on: (event, listener) => {
      events.on(event, listener);
      return () => events.off(event, listener);
    },
  };
  const served = serveUpdateOffers({
    core,
    appWindows: () => [],
    trusted: () => true,
    log: { exception: vi.fn() },
  });
  const restart = vi.fn(async (_version: string) => undefined);
  served.follow({ due: vi.fn(), restart });
  served.set({ kind: "ready", version: "1.3.0" });
  const shown: unknown[] = [];
  const event = { sender: { send: (_channel: string, offer: unknown) => shown.push(offer) } };
  const press = ipc.get(FILES_CHANNELS.updateRestart);
  press?.(event, "1.2.0");
  expect(restart).not.toHaveBeenCalled();
  expect(shown).toEqual([{ kind: "ready", version: "1.3.0" }]);
  press?.(event, "1.3.0");
  expect(restart).toHaveBeenCalledExactlyOnceWith("1.3.0");
});
