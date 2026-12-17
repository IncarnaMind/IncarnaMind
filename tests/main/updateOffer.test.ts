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
  const meetings = (...statuses: string[]) =>
    events.emit(
      "meetings.changed",
      statuses.map((status, index) => ({ id: `m${index}`, status })),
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
