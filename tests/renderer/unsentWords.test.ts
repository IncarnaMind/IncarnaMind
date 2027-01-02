/** What is typed in a Note's box, or Home's, and not sent yet, after the app starts again (#5047). */
import { beforeEach, describe, expect, test, vi } from "vitest";

const logged = vi.hoisted(() => [] as string[]);
const listed = vi.hoisted(() => ({ minds: ["here", "sent"], deleted: ["binned"] }));
const listeners = vi.hoisted(() => new Map<string, Set<() => void>>());

vi.mock("../../src/renderer/src/errorLog", () => ({
  logCaught: (reason: unknown) => logged.push(reason instanceof Error ? reason.message : ""),
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: (event: string, listener: () => void) => {
      let group = listeners.get(event);
      if (!group) {
        group = new Set();
        listeners.set(event, group);
      }
      group.add(listener);
      return () => {
        group.delete(listener);
      };
    },
    listMinds: async () => listed.minds.map((id) => ({ id })),
    listDeleted: async () => listed.deleted.map((id) => ({ kind: "mind", id })),
  },
}));

function emitCore(event: string): void {
  for (const listener of listeners.get(event) ?? []) listener();
}

const kept = new Map<string, string>();
let full = false;
let told: ((event: { key: string; storageArea: unknown }) => void) | null = null;
const store = new Proxy(
  {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException(`Couldn't store ${value}`, "QuotaExceededError");
      kept.set(key, value);
    },
    removeItem: (key: string) => kept.delete(key),
  },
  {
    ownKeys: () => [...kept.keys()],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  },
);

/** The app as it starts: every box empty, with what this computer kept. */
async function start() {
  vi.resetModules();
  const { installUnsentWords, dropUnsentOfGoneNotes } = await import(
    "../../src/renderer/src/unsentWords"
  );
  const { setNoteDraft, useNoteColumns } = await import("../../src/renderer/src/noteConversations");
  const { useHomeView } = await import("../../src/renderer/src/home");
  installUnsentWords();
  return {
    type: setNoteDraft,
    typeAtHome: useHomeView.setState,
    boxes: () => useNoteColumns.getState().draftByMind,
    home: () => {
      const { askWords, askScope } = useHomeView.getState();
      return { askWords, askScope };
    },
    dropGone: dropUnsentOfGoneNotes,
  };
}

const scope = { folderIds: [], tagIds: [], documentIds: ["lease"] };

describe("words typed and not sent", () => {
  beforeEach(() => {
    kept.clear();
    logged.length = 0;
    listeners.clear();
    full = false;
    listed.deleted = ["binned"];
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("addEventListener", (_: string, listen: typeof told) => {
      told = listen;
    });
  });

  // protects=what the User typed and didn't send is there after a restart, each in its own box, Home's with the files asked about; fails_when=quitting loses a request being written, or words come back once they were sent or taken out
  test("are in their boxes after a restart, until they are sent or taken out", async () => {
    const before = await start();
    before.type("here", "哪一条款写了违约金？");
    before.type("sent", "Shorten this");
    before.typeAtHome({ askWords: "When does it end?", askScope: scope });
    before.type("sent", "");

    const after = await start();
    expect(after.boxes()).toEqual({ here: "哪一条款写了违约金？" });
    expect(after.home()).toEqual({ askWords: "When does it end?", askScope: scope });
    after.typeAtHome({ askWords: "", askScope: null });
    after.type("here", "");
    expect([...kept]).toEqual([]);
  });

  // protects=the words go with their Note once it is deleted for good, and wait while it can still be restored; fails_when=text of a Note deleted for good stays on the computer
  test("wait with a Note in Recently deleted and go with one deleted for good", async () => {
    const before = await start();
    for (const id of ["here", "binned", "gone"]) before.type(id, `Words of ${id}`);

    const after = await start();
    await vi.waitFor(() =>
      expect(after.boxes()).toEqual({ here: "Words of here", binned: "Words of binned" }),
    );
    listed.deleted = [];
    await after.dropGone();
    expect(after.boxes()).toEqual({ here: "Words of here" });
    expect([...kept.keys()]).toEqual(["incarnamind.unsent.note.here"]);
  });

  // protects=when a Note expires while the app stays open, its unsent box words are dropped without opening Recently deleted, while a Note still in Recently deleted keeps its words; fails_when=expired Note text remains in localStorage until restart
  test("are dropped when a Note expires while the app is open, while Recently deleted Notes keep theirs", async () => {
    listed.deleted = ["expired", "still-deleted"];
    const app = await start();
    app.type("here", "Live words");
    app.type("expired", "Expired draft");
    app.type("still-deleted", "Waiting draft");

    listed.deleted = ["still-deleted"];
    emitCore("deleted.changed");

    await vi.waitFor(() =>
      expect(app.boxes()).toEqual({ here: "Live words", "still-deleted": "Waiting draft" }),
    );
    expect([...kept.keys()].sort()).toEqual([
      "incarnamind.unsent.note.here",
      "incarnamind.unsent.note.still-deleted",
    ]);
  });

  test("a box shown in two windows holds one text", async () => {
    const { type, boxes } = await start();
    type("here", "Shorten this");
    kept.delete("incarnamind.unsent.note.here");
    told?.({ key: "incarnamind.unsent.note.here", storageArea: localStorage });
    expect(boxes()).toEqual({});
  });

  // protects=letters typed in one window stay while a second one is open; fails_when=the second window writes back the words it hears of, which arrive after the first has typed on
  test("typed in one window are never written back by another", async () => {
    const { boxes, home } = await start();
    const written = vi.spyOn(store, "setItem");
    kept.set("incarnamind.unsent.note.here", JSON.stringify("Summarize"));
    told?.({ key: "incarnamind.unsent.note.here", storageArea: localStorage });
    kept.set("incarnamind.unsent.home", JSON.stringify({ words: "When", scope: null }));
    told?.({ key: "incarnamind.unsent.home", storageArea: localStorage });
    expect(boxes()).toEqual({ here: "Summarize" });
    expect(home().askWords).toBe("When");
    expect(written).not.toHaveBeenCalled();
    written.mockRestore();
  });

  // protects=the log never holds what the User typed (#1732); fails_when=a store that is full or doesn't read is logged with its text or its Note
  test("are never in the log", async () => {
    kept.set("incarnamind.unsent.note.here", "Which tide");
    const { type } = await start();
    full = true;
    type("here", "Which tide is highest?");
    type("here", "Which tide is highest today?");
    expect(logged).toEqual([
      "Couldn't read incarnamind.unsent.note.*: SyntaxError",
      "Couldn't keep incarnamind.unsent.note.*: QuotaExceededError",
    ]);
  });
});
