import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type CoreEventName,
  type CoreEvents,
  DEFAULT_ASSISTANT,
  type DeletedItem,
  type Document,
  type DocumentBatch,
  type DocumentGroupAssignment,
  type Folder,
  type LibrarySnapshot,
  type Mind,
  type MovedDocument,
  type WindowLayout,
} from "../../src/core/api";
import { InvalidInputError } from "../../src/core/errors";
import { speakerLabels } from "../../src/core/meetings/speakerPass";
import { saidInLine } from "../../src/renderer/src/lineNames";
import type { Translate } from "../../src/renderer/src/objects";
import { translate } from "../../src/shared/i18n";
import { partsOf, speakerOf } from "../../src/shared/speakers";
import { isFreed } from "../helpers/freed";
import { undoLines } from "../helpers/undoLines";

/*
 * The store follows the core's events (#156): per-Document ones are gathered
 * and applied together, Library assignments in place, without reading the
 * whole Library again. The store reads the bridge the preload exposes, so a
 * fake one stands in for it here.
 */

const listeners = new Map<string, ((payload: unknown) => void)[]>();
const methods = new Map<string, ReturnType<typeof vi.fn>>();
const bridge = new Proxy(
  {
    on(event: string, listener: (payload: unknown) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => undefined;
    },
  },
  {
    get(target, name: string) {
      if (name === "on") return target.on;
      let method = methods.get(name);
      if (!method) {
        method = vi.fn(async () => undefined);
        methods.set(name, method);
      }
      return method;
    },
  },
);

function emit<E extends CoreEventName>(event: E, payload: CoreEvents[E]) {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

/** The preload's file side: where a dropped file is, and what the system's open dialog gives. */
const filesBridge = {
  pathForFile: (file: File) => `/picked/${file.name}`,
  pickDocuments: vi.fn(async () => [] as string[]),
};

const method = (name: string) => {
  // Reading it through the bridge makes it if it isn't there yet.
  (bridge as unknown as Record<string, unknown>)[name];
  return methods.get(name) as ReturnType<typeof vi.fn>;
};

const doc = (id: string, version = 0) =>
  ({ id, name: `${id} v${version}`, tags: [], linkedFolderId: null }) as unknown as Document;

const assignment = (
  documentId: string,
  groupId: string | null = null,
): DocumentGroupAssignment => ({ documentId, groupId, source: "automatic" });

/** A Document a move moved, with the rows before and after as the core returns them. */
const movedDocument = (
  id: string,
  from: string | null,
  before: DocumentGroupAssignment | null,
  to: string | null,
): MovedDocument => {
  const state = (item: DocumentGroupAssignment | null) => {
    if (!item) return { assignment: null };
    const { documentId: _id, ...fields } = item;
    return { assignment: fields };
  };
  return {
    id,
    from,
    change: {
      documentId: id,
      before: state(before),
      after: state({
        documentId: id,
        groupId: to,
        source: "user",
      }),
    },
  };
};

const researchGroup = (keepInside = false) => ({
  id: "g",
  name: "Research",
  description: "",
  parentId: null,
  countsOwnFiles: false,
  boundFolderId: null,
  keepInside,
  createdAt: "",
  updatedAt: "",
});

const snapshot = (assignments: DocumentGroupAssignment[]): LibrarySnapshot => ({
  groups: [researchGroup()],
  deletedGroups: [],
  assignments,
});

let useAppStore: typeof import("../../src/renderer/src/store").useAppStore;
let words: Translate;
let said: ReturnType<typeof undoLines>["said"];
let named: ReturnType<typeof undoLines>["named"];

beforeAll(async () => {
  // One clock for the file: the store remembers when it last changed, from one test to the next.
  vi.useFakeTimers();
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: filesBridge,
  };
  ({ useAppStore } = await import("../../src/renderer/src/store"));
  ({ translateNow: words } = await import("../../src/renderer/src/i18n"));
  ({ said, named } = undoLines(words));
});

afterAll(() => {
  vi.useRealTimers();
});

/** Lets the promises already settled run on (a reply from the bridge, and what awaits it). */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  // A quiet spell, so each test starts with nothing waiting.
  vi.advanceTimersByTime(1000);
  for (const each of methods.values()) each.mockReset();
  filesBridge.pickDocuments.mockReset();
  method("restore").mockResolvedValue({ audioLost: [], audioExpired: [] });
  method("listCitedIn").mockResolvedValue([]);
  useAppStore.setState({
    documents: [doc("a"), doc("b"), doc("c")],
    library: snapshot([assignment("a"), assignment("b")]),
  });
});

describe("the store follows the core's per-Document events", () => {
  test("a burst changes the store once, each Document to its latest copy, the rest untouched", () => {
    const before = useAppStore.getState().documents;
    const updates = vi.fn();
    const stop = useAppStore.subscribe(updates);
    emit("document.status", doc("a", 1));
    emit("documents.tagged", [doc("a", 2), doc("b", 1)]);
    emit("document.status", doc("x", 1));
    emit("documents.moved", [doc("b", 2)]);
    // Nothing yet: the events wait for the next update.
    expect(useAppStore.getState().documents).toBe(before);
    vi.advanceTimersByTime(100);
    stop();
    expect(updates).toHaveBeenCalledTimes(1);
    const after = useAppStore.getState().documents;
    expect(after.map((each) => each.name)).toEqual(["x v1", "a v2", "b v2", "c v0"]);
    expect(after[3]).toBe(before[2]);
  });

  test("events coming fast are gathered: at most one store update per 100ms", () => {
    const updates = vi.fn();
    const stop = useAppStore.subscribe(updates);
    for (let i = 1; i <= 300; i++) {
      emit("documents.tagged", [doc(i % 2 ? "a" : "b", i)]);
      emit("library.assignments", [assignment(i % 2 ? "a" : "b", "g")]);
      vi.advanceTimersByTime(2);
    }
    vi.advanceTimersByTime(100);
    stop();
    // 600 events over 600ms: about one update each 100ms, not one each.
    expect(updates.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(updates.mock.calls.length).toBeLessThanOrEqual(9);
    const { documents } = useAppStore.getState();
    expect(documents.find((each) => each.id === "a")?.name).toBe("a v299");
    expect(documents.find((each) => each.id === "b")?.name).toBe("b v300");
  });

  test("removed Documents go, even with a change to them still waiting", () => {
    emit("documents.tagged", [doc("a", 1)]);
    emit("documents.removed", ["a", "c"]);
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().documents.map((each) => each.id)).toEqual(["b"]);
  });

  test("a change the User makes isn't undone by an older event still waiting", async () => {
    emit("document.status", doc("a", 1));
    method("renameDocument").mockResolvedValue({ ...doc("a", 2), name: "Renamed" });
    await useAppStore.getState().renameDocument("a", "Renamed");
    vi.advanceTimersByTime(1000);
    expect(useAppStore.getState().documents.find((each) => each.id === "a")?.name).toBe("Renamed");
  });
});

describe("the store follows the Library's assignments", () => {
  test("they change in place, without reading the whole Library again", () => {
    const before = useAppStore.getState().library;
    emit("library.assignments", [assignment("b", "g"), assignment("c")]);
    vi.advanceTimersByTime(100);
    const library = useAppStore.getState().library;
    expect(method("getLibrary")).not.toHaveBeenCalled();
    expect(library?.assignments.map((each) => [each.documentId, each.groupId])).toEqual([
      ["a", null],
      ["b", "g"],
      ["c", null],
    ]);
    expect(library?.assignments[0]).toBe(before?.assignments[0]);
    expect(library?.groups).toBe(before?.groups);
  });

  test("a change to the Folders reads the Library again, and older assignments don't land on it", async () => {
    // Waiting, not yet applied: the snapshot read after it has it already, and newer.
    emit("library.assignments", [assignment("a", "h")]);
    method("getLibrary").mockResolvedValue(snapshot([assignment("a", "g"), assignment("b")]));
    emit("library.changed", null);
    expect(method("getLibrary")).toHaveBeenCalledTimes(1);
    await settle();
    expect(useAppStore.getState().library?.assignments[0]?.groupId).toBe("g");
    vi.advanceTimersByTime(1000);
    expect(useAppStore.getState().library?.assignments[0]?.groupId).toBe("g");
    // Assignments after the snapshot change it as usual.
    emit("library.assignments", [assignment("b", "h")]);
    vi.advanceTimersByTime(1000);
    expect(useAppStore.getState().library?.assignments[1]?.groupId).toBe("h");
  });

  test("before the Library is loaded, its assignments wait for the snapshot loading reads", () => {
    useAppStore.setState({ library: null });
    emit("library.assignments", [assignment("a")]);
    emit("documents.tagged", [doc("a", 1)]);
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().library).toBeNull();
    expect(useAppStore.getState().documents[0]?.name).toBe("a v1");
  });
});

describe("undoing a move", () => {
  test("moves each Mind back, and puts each Document's assignment back with who chose it", async () => {
    const { useUndo } = await import("../../src/renderer/src/undo");
    const filed = assignment("a", "g");
    useAppStore.setState({
      minds: [
        {
          id: "m",
          title: "Plan",
          autoTitle: "",
          kind: "mind",
          folderId: null,
          createdAt: "",
          updatedAt: "",
        },
      ],
      library: snapshot([filed]),
    });
    const moved = movedDocument("a", "g", filed, "h");
    method("moveToFolder").mockResolvedValue({
      folderId: "h",
      minds: [{ id: "m", from: null }],
      documents: [moved],
      conversations: [],
    });

    await useAppStore.getState().moveToFolder({ mindIds: ["m"], documentIds: ["a"] }, "h");
    await useUndo.getState().undo();

    expect(method("moveToFolder")).toHaveBeenLastCalledWith({
      mindIds: ["m"],
      documentIds: [],
      conversationIds: [],
      folderId: null,
    });
    expect(method("restoreAssignment")).toHaveBeenCalledWith(
      "a",
      moved.change.before,
      moved.change.after,
    );
  });
});

describe("changes the User can take back", () => {
  const mind = {
    id: "m",
    title: "Plan",
    autoTitle: "",
    kind: "mind" as const,
    folderId: null,
    createdAt: "",
    updatedAt: "",
  };
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;
  let undoSettled: typeof import("../../src/renderer/src/undo").undoSettled;

  beforeAll(async () => {
    ({ useUndo, undoSettled } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ minds: [mind], settings: null });
  });

  const top = () => useUndo.getState().done.at(-1);

  test("a Folder wall is undone and redone with its other fields intact", async () => {
    const group = researchGroup(false);
    useAppStore.setState({ library: { ...snapshot([]), groups: [group] } });
    method("updateLibraryGroup").mockResolvedValue({ ...group, keepInside: true });
    await useAppStore.getState().editFolder("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: true,
    });
    expect(said(top())).toBe("“Research” now keeps its work inside it");
    expect(undoLines((key, params) => translate("zh-CN", key, params)).said(top())).toBe(
      "已开启“Research”只在本文件夹内工作",
    );

    useAppStore.setState({
      library: { ...snapshot([]), groups: [{ ...group, keepInside: true }] },
    });
    method("updateLibraryGroup").mockResolvedValue({ ...group, keepInside: false });
    await useAppStore.getState().editFolder("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: false,
    });
    expect(said(top())).toBe("“Research” no longer keeps its work inside it");
    expect(undoLines((key, params) => translate("zh-CN", key, params)).said(top())).toBe(
      "已关闭“Research”只在本文件夹内工作",
    );
    useAppStore.setState({ library: { ...snapshot([]), groups: [group] } });
    method("updateLibraryGroup").mockResolvedValue({ ...group, keepInside: true });
    await useAppStore.getState().editFolder("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: true,
    });
    expect(method("updateLibraryGroup")).toHaveBeenLastCalledWith("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: true,
    });
    await useUndo.getState().undo();
    expect(method("updateLibraryGroup")).toHaveBeenLastCalledWith("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: false,
    });
    await useUndo.getState().redo();
    expect(method("updateLibraryGroup")).toHaveBeenLastCalledWith("g", {
      name: group.name,
      description: group.description,
      countsOwnFiles: group.countsOwnFiles,
      keepInside: true,
    });
  });

  test("moving out of a walled Folder says what changed", async () => {
    const group = researchGroup(true);
    const filed = assignment("a", "g");
    useAppStore.setState({ library: { ...snapshot([filed]), groups: [group] } });
    method("moveToFolder").mockResolvedValue({
      folderId: null,
      minds: [],
      documents: [movedDocument("a", "g", filed, null)],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, null);
    expect(said(top())).toContain("No longer kept inside “Research”.");
  });

  // protects=turning off filing as one Folder for a Folder that keeps its work inside it says its files are no longer kept inside it, as a move out does, with Undo; one with no wall says only that filing stopped (#3613); fails_when=its files leave the wall with no word of it
  test("turning off filing as one Folder for a walled Folder says its files leave the wall", async () => {
    const group = { ...researchGroup(true), boundFolderId: "on-disk" };
    const filed = { ...assignment("a", "g"), source: "user" as const };
    useAppStore.setState({ library: { ...snapshot([filed]), groups: [group] } });
    method("unbindFolder").mockResolvedValue({
      groupId: "g",
      boundFolderId: "on-disk",
      removed: false,
      refiled: [],
    });
    method("getLibrary").mockResolvedValue({
      ...snapshot([assignment("a")]),
      groups: [group],
    });
    await useAppStore.getState().stopFilingAsFolder("g");
    expect(said(top())).toBe(
      "Stopped filing “Research” as one Folder. No longer kept inside “Research”.",
    );

    const open = { ...group, keepInside: false };
    useAppStore.setState({ library: { ...snapshot([filed]), groups: [open] } });
    method("getLibrary").mockResolvedValue({
      ...snapshot([assignment("a")]),
      groups: [open],
    });
    await useAppStore.getState().stopFilingAsFolder("g");
    expect(said(top())).toBe("Stopped filing “Research” as one Folder");
  });

  test("a Document moved behind the same wall says nothing", async () => {
    const group = researchGroup(true);
    const inner = { ...researchGroup(), id: "inner", name: "Inner", parentId: "g" };
    const filed = assignment("a", "g");
    useAppStore.setState({ library: { ...snapshot([filed]), groups: [group, inner] } });
    method("moveToFolder").mockResolvedValue({
      folderId: "inner",
      minds: [],
      documents: [movedDocument("a", "g", filed, "inner")],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, "inner");
    expect(said(top())).not.toContain("kept inside");
  });

  test("moving into a walled Folder says it is kept inside it now", async () => {
    const group = researchGroup(true);
    useAppStore.setState({ library: { ...snapshot([]), groups: [group] } });
    method("moveToFolder").mockResolvedValue({
      folderId: "g",
      minds: [],
      documents: [movedDocument("a", null, null, "g")],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, "g");
    expect(said(top())).toContain("Now kept inside “Research”.");
    expect(undoLines((key, params) => translate("zh-CN", key, params)).said(top())).toContain(
      "现在仅在“Research”内使用。",
    );
  });

  test("making a Folder with an item from a walled Folder says it moved out", async () => {
    const group = researchGroup(true);
    const filed = assignment("a", "g");
    useAppStore.setState({ library: { ...snapshot([filed]), groups: [group] } });
    method("createLibraryGroup").mockResolvedValue({ ...researchGroup(), id: "n", name: "New" });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", "g", filed, "n")],
      conversations: [],
    });
    await useAppStore.getState().createFolder({ documentIds: ["a"] }, "New");
    expect(said(top())).toContain("No longer kept inside “Research”.");
  });

  test("a rename says so, is undone by the old name and done again by the new", async () => {
    method("renameMind").mockResolvedValue({ ...mind, title: "Budget" });
    await useAppStore.getState().renameMind("m", "Budget");
    expect(said(top())).toBe("Renamed to “Budget”");
    expect(named(top())).toBe("Rename");
    await useUndo.getState().undo();
    expect(method("renameMind")).toHaveBeenLastCalledWith("m", "Plan");
    await useUndo.getState().redo();
    expect(method("renameMind")).toHaveBeenLastCalledWith("m", "Budget");
  });

  // protects=an Undo that reaches an older add of Documents says on the undo line which it took out, with Redo, in English and Chinese, and Redo brings back the very Documents it took (#2402); fails_when=the Documents leave with no line, the line has no Redo, or Redo adds them again as new ones; no_claim=how the core restores them.
  test.each([
    { language: "en", added: "Added 3 Documents", removed: "Removed 3 Documents", redo: "Redo" },
    { language: "zh-CN", added: "已添加 3 个文档", removed: "已移除 3 个文档", redo: "重做" },
  ] as const)(
    "an Undo that reaches an older add says which Documents it took out, and its Redo brings the same ones back ($language)",
    async ({ language, added, removed, redo }) => {
      useAppStore.setState({ settings: { language } as never });
      const brought = [doc("x"), doc("y"), doc("z")];
      method("addDocuments").mockResolvedValue({
        documents: brought,
        skipped: [],
        added: ["x", "y", "z"],
      });
      method("listDocuments").mockResolvedValue(brought);
      await useAppStore.getState().addPaths(["/s/x.txt", "/s/y.txt", "/s/z.txt"]);
      expect(said(top())).toBe(added);
      expect(ids()).toEqual(["z", "y", "x", "a", "b", "c"]);
      // A later change in the note, taken back: the next ⌘Z reaches the add.
      useUndo.getState().push({
        said: () => "Changed to what the Document says",
        undo: async () => undefined,
        redo: async () => undefined,
      });
      await useUndo.getState().undo();
      await useUndo.getState().undo();

      expect(method("deleteDocument").mock.calls).toEqual([["x"], ["y"], ["z"]]);
      expect(ids()).toEqual(["a", "b", "c"]);
      const told = useUndo.getState().line?.told;
      expect(told && saidInLine(words, told.says).message).toBe(removed);
      expect(told?.action?.label(words)).toBe(redo);

      told?.action?.run();
      await undoSettled();
      expect(method("restore")).toHaveBeenCalledWith([
        { kind: "document", id: "x" },
        { kind: "document", id: "y" },
        { kind: "document", id: "z" },
      ]);
      expect(said(useUndo.getState().line?.change)).toBe(added);
    },
  );

  // protects=an Undo of an add that finds one of its Documents deleted since says it took out the one it did, and its Redo line says the same count (#2402); fails_when=the line counts the Documents first added, or says it removed none; no_claim=which Documents count as the add's own.
  test("an Undo of an add that finds one of its Documents deleted since says the one it took, and Redo says the same", async () => {
    const brought = [doc("x"), doc("y")];
    method("addDocuments").mockResolvedValue({
      documents: brought,
      skipped: [],
      added: ["x", "y"],
    });
    await useAppStore.getState().addPaths(["/s/x.txt", "/s/y.txt"]);
    expect(said(top())).toBe("Added 2 Documents");
    method("listDocuments").mockResolvedValue([doc("y")]);
    await useUndo.getState().undo();
    expect(method("deleteDocument").mock.calls).toEqual([["y"]]);
    const told = useUndo.getState().line?.told;
    expect(told && saidInLine(words, told.says).message).toBe("Removed 1 Document");
    await useUndo.getState().redo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "document", id: "y" }]);
    expect(said(useUndo.getState().line?.change)).toBe("Added 1 Document");
  });

  // protects=an add whose Documents were all deleted before its Undo leaves nothing to redo, so ⇧⌘Z never says it added them (#2402); fails_when=Redo restores nothing yet says "Added 2 Documents · Undo", or the Edit menu offers to redo it; no_claim=which Documents count as the add's own.
  test("an add whose Documents were all deleted since: its Undo takes nothing, and leaves no Redo that says it added them", async () => {
    const brought = [doc("x"), doc("y")];
    method("addDocuments").mockResolvedValue({
      documents: brought,
      skipped: [],
      added: ["x", "y"],
    });
    await useAppStore.getState().addPaths(["/s/x.txt", "/s/y.txt"]);
    expect(said(top())).toBe("Added 2 Documents");
    method("listDocuments").mockResolvedValue([]);
    await useUndo.getState().undo();
    expect(method("deleteDocument")).not.toHaveBeenCalled();
    expect(useUndo.getState().line).toBeNull();
    expect(useUndo.getState().undone).toEqual([]);
    await useUndo.getState().redo();
    expect(method("restore")).not.toHaveBeenCalled();
    expect(useUndo.getState().line).toBeNull();
  });

  // protects=an Undo of Link a folder, whose Documents leave the Library with it, says so on the undo line with Redo, in English and Chinese (#2402); fails_when=the folder's Documents leave with no line; no_claim=how the core unlinks it.
  test.each([
    { language: "en", unlinked: "Unlinked “Deals”" },
    { language: "zh-CN", unlinked: "已移除关联文件夹“Deals”" },
  ] as const)(
    "an Undo of Link a folder says it unlinked it, and its Redo links it again ($language)",
    async ({ language, unlinked }) => {
      useAppStore.setState({ settings: { language } as never });
      const { folderLinked } = await import("../../src/renderer/src/changes");
      const log: string[] = [];
      useUndo.getState().push(
        folderLinked(
          () => "Deals",
          async () => {
            log.push("unlink");
          },
          async () => {
            log.push("link");
          },
          () => "deals",
        ),
      );
      await useUndo.getState().undo();
      const told = useUndo.getState().line?.told;
      expect(told && saidInLine(words, told.says).message).toBe(unlinked);
      told?.action?.run();
      await undoSettled();
      expect(log).toEqual(["unlink", "link"]);
    },
  );

  test("a delete asks nothing, says it went to Recently deleted, is undone by restoring it and done again", async () => {
    await useAppStore.getState().deleteDocuments(["a"]);
    expect(said(top())).toBe("Moved “a v0” to Recently deleted");
    expect(useAppStore.getState().documents.map((each) => each.id)).toEqual(["b", "c"]);
    await useUndo.getState().undo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "document", id: "a" }], {
      reopen: true,
    });
    await useUndo.getState().redo();
    expect(method("deleteDocuments")).toHaveBeenCalledTimes(2);
  });

  // protects=deleting several Documents is one call to the core and one change, said by their count (#1349); fails_when=the core is asked once per Document, which took 90 s for 1,700; no_claim=how long the core takes.
  test("several Documents deleted together are one call and one change, said by their count", async () => {
    await useAppStore.getState().deleteDocuments(["a", "b"]);
    expect(method("deleteDocuments")).toHaveBeenCalledTimes(1);
    expect(method("deleteDocuments")).toHaveBeenCalledWith(["a", "b"]);
    expect(said(top())).toBe("Moved 2 Documents to Recently deleted");
    expect(named(top())).toBe("Delete 2 Documents");
    expect(useAppStore.getState().documents.map((each) => each.id)).toEqual(["c"]);
    await useUndo.getState().undo();
    expect(method("restore")).toHaveBeenCalledWith(
      [
        { kind: "document", id: "a" },
        { kind: "document", id: "b" },
      ],
      { reopen: true },
    );
  });

  // protects=deleting a Document the User's Notes cite says how many, each Note once (#345); fails_when=the line says nothing of them, counts a Note twice, or counts a deleted or unlisted Note; no_claim=which Notes the core finds.
  test("a delete says how many Notes cite what went, each once, in English and Chinese", async () => {
    const chinese = undoLines((key, params) => translate("zh-CN", key, params)).said;
    const other = { ...mind, id: "m2" };
    const earlier = { ...mind, id: "m3", supersededBy: "m" };
    useAppStore.setState({ minds: [mind, other, earlier] });
    const notes = [
      { mindId: "m", cited: [{ documentId: "a", blockId: "p1" }] },
      {
        mindId: "m2",
        cited: [
          { documentId: "b", blockId: "p2" },
          { documentId: "a", blockId: "p3" },
        ],
      },
      { mindId: "m3", cited: [{ documentId: "a", blockId: "p4" }] },
      { mindId: "gone", cited: [{ documentId: "a", blockId: "p5" }] },
    ];
    emit("citations.changed", { notes });

    await useAppStore.getState().deleteDocuments(["a"]);
    expect(said(top())).toBe("Moved “a v0” to Recently deleted · cited in 2 notes");
    expect(chinese(top())).toBe("已将“a v0”移到回收站 · 2\u00a0篇笔记引用了它");
    useAppStore.setState({ documents: [doc("a"), doc("b"), doc("c")] });
    await useAppStore.getState().deleteDocuments(["a", "b"]);
    expect(said(top())).toBe("Moved 2 Documents to Recently deleted · cited in 2 notes");
    expect(chinese(top())).toBe("已将 2 个文档移到回收站 · 2\u00a0篇笔记引用了它们");
    await useAppStore.getState().deleteDocuments(["c"]);
    expect(said(top())).toBe("Moved “c v0” to Recently deleted");

    // Singular count (1 note citing 1 Document, and 1 note citing several), Linked folder file, and mixed selection.
    useAppStore.setState({
      documents: [{ ...doc("b"), linkedFolderId: "lf1" }, doc("c")],
      linkedFolders: [{ id: "lf1", path: "/tmp/Research" } as never],
    });
    await useAppStore.getState().deleteDocuments(["b"]);
    expect(said(top())).toBe(
      "Removed “b v0” from IncarnaMind · cited in 1 note. The file stays in “Research”.",
    );
    expect(chinese(top())).toBe(
      "已从 IncarnaMind 中移除“b v0” · 1\u00a0篇笔记引用了它，文件仍在“Research”中。",
    );

    useAppStore.setState({ documents: [doc("b"), doc("c")], linkedFolders: [] });
    await useAppStore.getState().deleteDocuments(["b", "c"]);
    expect(said(top())).toBe("Moved 2 Documents to Recently deleted · cited in 1 note");
    expect(chinese(top())).toBe("已将 2 个文档移到回收站 · 1\u00a0篇笔记引用了它们");

    useAppStore.setState({ documents: [doc("a"), doc("b")] });
    await useAppStore.getState().deleteSelection([
      { kind: "document", id: "a" },
      { kind: "folder", id: "g" },
    ]);
    expect(said(top())).toBe("Moved 2 items to Recently deleted · cited in 2 notes");
    expect(chinese(top())).toBe("已将 2 项移到回收站 · 2\u00a0篇笔记引用了它");

    // A citing Note deleted in the same mixed selection isn't counted as still citing the Document.
    useAppStore.setState({ documents: [doc("a"), doc("b")], minds: [mind, other, earlier] });
    await useAppStore.getState().deleteSelection([
      { kind: "document", id: "a" },
      { kind: "mind", id: "m" },
    ]);
    expect(said(top())).toBe("Moved 2 items to Recently deleted · cited in 1 note");
    expect(chinese(top())).toBe("已将 2 项移到回收站 · 1\u00a0篇笔记引用了它");

    useAppStore.setState({ documents: [doc("a"), doc("b")], minds: [mind, other, earlier] });
    await useAppStore.getState().deleteSelection([
      { kind: "document", id: "a" },
      { kind: "mind", id: "m" },
      { kind: "mind", id: "m2" },
    ]);
    expect(said(top())).toBe("Moved 3 items to Recently deleted");
    expect(chinese(top())).toBe("已将 3 项移到回收站");

    emit("citations.changed", { notes: notes.map(({ mindId }) => ({ mindId, cited: [] })) });
  });

  const slow = () => {
    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { done, finish };
  };
  const note = () => useUndo.getState().line?.note?.(words);
  const ids = () => useAppStore.getState().documents.map((each) => each.id);

  // protects=a delete still going after a second says so where its result will show, until it is done, and its Undo puts every row back at once, in its place, before the core answers (#1349); fails_when=nothing shows meanwhile, the note outlives the delete, or the rows wait for the core; no_claim=how long the core takes.
  test("a delete that takes longer than a second says so until it is done, and its Undo puts the rows back at once", async () => {
    const deleting = slow();
    method("deleteDocuments").mockReturnValue(deleting.done);
    const deleted = useAppStore.getState().deleteDocuments(["a", "b"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(note()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(note()).toBe("Moving 2 Documents to Recently deleted…");
    deleting.finish();
    await deleted;
    expect(said(useUndo.getState().line?.change)).toBe("Moved 2 Documents to Recently deleted");
    expect(ids()).toEqual(["c"]);

    const restoring = slow();
    method("restore").mockReturnValue(
      restoring.done.then(() => ({ audioLost: [], audioExpired: [] })),
    );
    const undone = useUndo.getState().undo();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["a", "b", "c"]);
    restoring.finish();
    await undone;
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  // protects=an Undo the core refuses takes the rows it put back out again, and says why; fails_when=the rows stay though the Documents are still deleted; no_claim=none beyond protects.
  test("an Undo the core refuses takes the rows out again", async () => {
    await useAppStore.getState().deleteDocuments(["a", "b"]);
    method("restore").mockRejectedValue(new Error("The folder was unlinked."));
    method("listDocuments").mockResolvedValue([doc("c")]);
    await useUndo.getState().undo();
    expect(ids()).toEqual(["c"]);
    expect(useUndo.getState().line?.problem?.step).toBe("undo");
  });

  // protects=a second ⌘⌫ on the same Documents while the first delete runs finds nothing left to delete, and says nothing wrong (#1349); fails_when=the core is asked twice and the second fails with "There is no such Document"; no_claim=none beyond protects.
  test("a second delete of the same Documents during the first does nothing", async () => {
    const deleting = slow();
    method("deleteDocuments").mockReturnValue(deleting.done);
    const first = useAppStore.getState().deleteDocuments(["a", "b"]);
    const second = useAppStore.getState().deleteDocuments(["a", "b"]);
    deleting.finish();
    await first;
    await second;
    expect(method("deleteDocuments")).toHaveBeenCalledTimes(1);
    expect(said(useUndo.getState().line?.change)).toBe("Moved 2 Documents to Recently deleted");
  });

  // protects=⌘Z pressed while a delete is still running takes back that delete once it lands, never an earlier change (#1349); fails_when=the earlier change is undone and the Documents stay deleted; no_claim=none beyond protects.
  test("⌘Z pressed while a delete is running takes back that delete, not an earlier change", async () => {
    method("renameMind").mockResolvedValue({ ...mind, title: "Budget" });
    await useAppStore.getState().renameMind("m", "Budget");
    const deleting = slow();
    method("deleteDocuments").mockReturnValue(deleting.done);
    const deleted = useAppStore.getState().deleteDocuments(["a", "b"]);
    await vi.advanceTimersByTimeAsync(1_000);
    const undone = useUndo.getState().undo();
    deleting.finish();
    await deleted;
    await undone;
    expect(method("restore")).toHaveBeenCalledWith(
      [
        { kind: "document", id: "a" },
        { kind: "document", id: "b" },
      ],
      { reopen: true },
    );
    expect(method("renameMind")).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(["a", "b", "c"]);
  });

  test("a move is done again where it went, and refused, with Restore, once the Folder it came from is gone", async () => {
    const filed = assignment("a", "g");
    useAppStore.setState({ library: snapshot([filed]) });
    const moved = movedDocument("a", "g", filed, null);
    method("moveToFolder").mockResolvedValue({
      folderId: null,
      minds: [],
      documents: [moved],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, null);
    expect(named(top())).toBe("Move “a v0”");
    // Research is deleted meanwhile.
    useAppStore.setState({ library: { ...snapshot([]), groups: [] } });
    await useUndo.getState().undo();
    const problem = useUndo.getState().line?.problem;
    expect(problem?.reason(words)).toBe("“Research” is deleted");
    expect(problem?.fix?.label(words)).toBe("Restore Research");
    expect(method("restoreAssignment")).not.toHaveBeenCalled();
    method("getLibrary").mockResolvedValue(snapshot([]));
    method("restoreAssignment").mockResolvedValue(filed);
    await problem?.fix?.run();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "folder", id: "g" }]);
    expect(method("restoreAssignment")).toHaveBeenCalledWith(
      "a",
      moved.change.before,
      moved.change.after,
    );
    await useUndo.getState().redo();
    expect(method("moveToFolder")).toHaveBeenCalledTimes(2);
  });

  test("the line and the Edit menu's name in Chinese, one and several", async () => {
    useAppStore.setState({ settings: { language: "zh-CN" } as never });
    method("moveToFolder").mockResolvedValue({
      folderId: "g",
      minds: [],
      documents: [movedDocument("a", null, null, "g"), movedDocument("b", null, null, "g")],
      conversations: [],
    });
    useAppStore.setState({ library: snapshot([]) });
    await useAppStore.getState().moveToFolder({ documentIds: ["a", "b"] }, "g");
    expect(said(top())).toBe("已将 2 个文档移动到“Research”");
    expect(named(top())).toBe("移动 2 个文档");
    await useAppStore.getState().deleteMind("m");
    expect(said(top())).toBe("已将“Plan”移到回收站");
    expect(named(top())).toBe("删除‘Plan’");
  });

  // protects=Undo of a Note's delete says so when its Meeting came back without its audio, and says nothing more when it came back whole, in English and Chinese (#1253); fails_when=lost audio goes unsaid, or a whole restore says audio was lost; no_claim=how the core finds the audio gone.
  test("Undo of a Note's delete says when its Meeting's audio couldn't come back, and only then", async () => {
    await useAppStore.getState().deleteMind("m");
    await useUndo.getState().undo();
    expect(method("restore")).toHaveBeenLastCalledWith([{ kind: "mind", id: "m" }], {
      reopen: true,
    });
    expect(useUndo.getState().line?.told?.says(words, (name) => name)).toBe(
      "Undid: Moved “Plan” to Recently deleted",
    );

    await useUndo.getState().redo();
    method("restore").mockResolvedValue({ audioLost: ["m"], audioExpired: [] });
    await useUndo.getState().undo();
    const note = useUndo.getState().line?.note;
    expect(note?.(words)).toBe(
      "Restored “Plan” without its audio: it was no longer on this computer.",
    );
    expect(note?.((key, params) => translate("zh-CN", key, params))).toBe(
      "已恢复“Plan”，但音频已不在这台电脑上，无法恢复。",
    );
  });

  // protects=Undo of several things deleted together still says when a Note's Meeting came back without its audio (#1253); fails_when=the grouped Undo drops the note; no_claim=how the core finds the audio gone.
  test("Undo of a selection deleted together says when a Meeting's audio couldn't come back", async () => {
    method("restore").mockImplementation(async (refs: { kind: string }[]) => ({
      audioLost: refs.some((ref) => ref.kind === "mind") ? ["m"] : [],
      audioExpired: [],
    }));
    await useAppStore.getState().deleteSelection([
      { kind: "mind", id: "m" },
      { kind: "document", id: "a" },
    ]);
    expect(said(top())).toBe("Moved 2 items to Recently deleted");
    await useUndo.getState().undo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "mind", id: "m" }], { reopen: true });
    expect(useUndo.getState().line?.note?.(words)).toBe(
      "Restored “Plan” without its audio: it was no longer on this computer.",
    );
  });

  // protects=a Meeting whose audio's day ended while its Note waited in Recently deleted comes back saying it came with its transcript and its audio was deleted 24 hours after the call, from Undo and from Restore, and the ordinary line when the audio is still there, in English and Chinese (#1253); fails_when=nothing is said, it is said as a failure, or it is said when the audio is there; no_claim=how the core times the audio's day.
  test("Undo and Restore say when a Meeting's audio was deleted 24 hours after it, with or without its transcript, and only then", async () => {
    const { restoreItems } = await import("../../src/renderer/src/recentlyDeleted");
    const zh = (key: Parameters<Translate>[0], params?: Parameters<Translate>[1]) =>
      translate("zh-CN", key, params);
    const expired = (memo: boolean, transcript: boolean) => ({
      audioLost: [],
      audioExpired: [{ mindId: "m", memo, transcript }],
    });
    method("restore").mockResolvedValue(expired(false, true));
    method("listDeleted").mockResolvedValue([]);

    await useAppStore.getState().deleteMind("m");
    await useUndo.getState().undo();
    const note = useUndo.getState().line?.note;
    expect(note?.(words)).toBe(
      "Restored “Plan” with its transcript. Its audio was deleted 24 hours after the call.",
    );
    expect(note?.(zh)).toBe("已恢复“Plan”及其转写稿。音频已在会议结束 24 小时后删除。");

    const item = {
      kind: "mind",
      id: "m",
      name: "Plan",
      deletedAt: "2026-10-06T09:00:00.000Z",
      documentKind: null,
      groupId: null,
      linkedFolderId: null,
    } as const;
    await restoreItems([item]);
    expect(said(top())).toBe(
      "Restored “Plan” with its transcript. Its audio was deleted 24 hours after the call.",
    );
    expect(undoLines(zh).said(top())).toBe(
      "已恢复“Plan”及其转写稿。音频已在会议结束 24 小时后删除。",
    );
    await restoreItems([item, { ...item, id: "n", name: "Budget" }]);
    expect(said(top())).toBe(
      "Restored 2 items. Some audio was deleted 24 hours after it was recorded.",
    );
    expect(undoLines(zh).said(top())).toBe("已恢复 2 项。部分音频已在录制 24 小时后删除。");

    // With no Transcript it says only the audio; a voice memo's was recorded, not a call.
    method("restore").mockResolvedValue(expired(false, false));
    await restoreItems([item]);
    expect(said(top())).toBe("Restored “Plan”. Its audio was deleted 24 hours after the call.");
    expect(undoLines(zh).said(top())).toBe("已恢复“Plan”。音频已在会议结束 24 小时后删除。");
    method("restore").mockResolvedValue(expired(true, true));
    await restoreItems([item]);
    expect(said(top())).toBe(
      "Restored “Plan” with its transcript; its audio was deleted 24 hours after recording.",
    );
    expect(undoLines(zh).said(top())).toBe("已恢复“Plan”及其转写稿。音频已在录制 24 小时后删除。");
    method("restore").mockResolvedValue(expired(true, false));
    await useAppStore.getState().deleteMind("m");
    await useUndo.getState().undo();
    expect(useUndo.getState().line?.note?.(words)).toBe(
      "Restored “Plan”. Its audio was deleted 24 hours after it was recorded.",
    );
    expect(useUndo.getState().line?.note?.(zh)).toBe("已恢复“Plan”。音频已在录制 24 小时后删除。");

    // With its audio still there, the line is the ordinary one.
    method("restore").mockResolvedValue({ audioLost: [], audioExpired: [] });
    await restoreItems([item]);
    expect(said(top())).toBe("Restored “Plan”");
    expect(undoLines(zh).said(top())).toBe("已恢复“Plan”");
    await useAppStore.getState().deleteMind("m");
    await useUndo.getState().undo();
    expect(useUndo.getState().line?.told?.says(words, (name) => name)).toBe(
      "Undid: Moved “Plan” to Recently deleted",
    );
  });

  test("a Note deleted permanently is no longer offered as an Undo", async () => {
    const { deleteItemsPermanently } = await import("../../src/renderer/src/recentlyDeleted");
    method("listDeleted").mockResolvedValue([]);
    const earlier = { said: () => "Earlier", undo: vi.fn(async () => {}) };
    useUndo.getState().push(earlier);
    await useAppStore.getState().deleteMind("m");
    expect(useUndo.getState().done).toHaveLength(2);
    await deleteItemsPermanently([
      {
        kind: "mind",
        id: "m",
        name: "Plan",
        deletedAt: "2026-10-06T09:00:00.000Z",
        documentKind: null,
        groupId: null,
        linkedFolderId: null,
      },
    ]);
    expect(useUndo.getState().done).toEqual([earlier]);
    await useUndo.getState().undo();
    expect(earlier.undo).toHaveBeenCalledOnce();
  });

  test("a different deleted Note still has its Undo after one is deleted permanently", async () => {
    const { deleteItemsPermanently } = await import("../../src/renderer/src/recentlyDeleted");
    method("listDeleted").mockResolvedValue([]);
    useAppStore.setState({ minds: [mind, { ...mind, id: "n", title: "Budget" }] });
    await useAppStore.getState().deleteMind("m");
    await useAppStore.getState().deleteMind("n");
    const other = top();
    await deleteItemsPermanently([
      {
        kind: "mind",
        id: "m",
        name: "Plan",
        deletedAt: "2026-10-06T09:00:00.000Z",
        documentKind: null,
        groupId: null,
        linkedFolderId: null,
      },
    ]);
    expect(useUndo.getState().done).toEqual([other]);
    await useUndo.getState().undo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "mind", id: "n" }], { reopen: true });
  });

  test("a refused permanent deletion keeps the Note's Undo", async () => {
    const { deleteItemsPermanently } = await import("../../src/renderer/src/recentlyDeleted");
    method("listDeleted").mockResolvedValue([]);
    method("deletePermanently").mockRejectedValue(new Error("Refused"));
    await useAppStore.getState().deleteMind("m");
    const deletion = top();
    await expect(
      deleteItemsPermanently([
        {
          kind: "mind",
          id: "m",
          name: "Plan",
          deletedAt: "2026-10-06T09:00:00.000Z",
          documentKind: null,
          groupId: null,
          linkedFolderId: null,
        },
      ]),
    ).rejects.toThrow("Refused");
    expect(useUndo.getState().done).toContain(deletion);
  });

  test("a batch is no longer offered when all its Documents are deleted permanently", async () => {
    const { deleteItemsPermanently } = await import("../../src/renderer/src/recentlyDeleted");
    method("listDeleted").mockResolvedValue([]);
    await useAppStore.getState().deleteDocuments(["a", "b"]);
    expect(useUndo.getState().done).toHaveLength(1);
    await deleteItemsPermanently(
      ["a", "b"].map((id) => ({
        kind: "document" as const,
        id,
        name: id,
        deletedAt: "2026-10-06T09:00:00.000Z",
        documentKind: "pdf" as const,
        groupId: null,
        linkedFolderId: null,
      })),
    );
    expect(useUndo.getState().done).toEqual([]);
  });

  // protects=Delete permanently that couldn't remove a file of a Meeting's still refreshes Recently deleted, and passes the plain-words problem on (#1253); fails_when=the list keeps showing what was deleted, or the problem is swallowed; no_claim=the problem's own wording, which the core test reads.
  test("Delete permanently that couldn't remove a recording still shows what is left, and says why", async () => {
    const { deleteItemsPermanently } = await import("../../src/renderer/src/recentlyDeleted");
    const problem = new Error(
      "Deleted permanently, but a meeting’s recording couldn’t be removed.",
    );
    method("deletePermanently").mockRejectedValue(problem);
    method("listDeleted").mockResolvedValue([]);
    const item = {
      kind: "mind",
      id: "m",
      name: "Plan",
      deletedAt: "2026-10-06T09:00:00.000Z",
      documentKind: null,
      groupId: null,
      linkedFolderId: null,
    } as const;
    await expect(deleteItemsPermanently([item])).rejects.toBe(problem);
    expect(method("listDeleted")).toHaveBeenCalled();
  });

  // protects=Restore from Recently deleted says so when a Note's Meeting came back without its audio, for one item or several, and only then, in English and Chinese (#1253); fails_when=lost audio goes unsaid, or a whole restore says audio was lost; no_claim=how the core finds the audio gone.
  test("Restore from Recently deleted says when a Meeting's audio couldn't come back, and only then", async () => {
    const { restoreItems } = await import("../../src/renderer/src/recentlyDeleted");
    const zh = undoLines((key, params) => translate("zh-CN", key, params));
    const item = (id: string, name: string): DeletedItem => ({
      kind: "mind",
      id,
      name,
      deletedAt: "2026-10-06T09:00:00.000Z",
      documentKind: null,
      groupId: null,
      linkedFolderId: null,
    });
    method("listDeleted").mockResolvedValue([]);

    await restoreItems([item("m", "Plan")]);
    expect(said(top())).toBe("Restored “Plan”");

    method("restore").mockResolvedValue({ audioLost: ["m"], audioExpired: [] });
    await restoreItems([item("m", "Plan")]);
    expect(said(top())).toBe(
      "Restored “Plan” without its audio: it was no longer on this computer.",
    );
    expect(zh.said(top())).toBe("已恢复“Plan”，但音频已不在这台电脑上，无法恢复。");
    await restoreItems([item("m", "Plan"), item("n", "Budget")]);
    expect(said(top())).toBe(
      "Restored 2 items without some meeting audio: it was no longer on this computer.",
    );
    expect(zh.said(top())).toBe("已恢复 2 项，但部分会议音频已不在这台电脑上，无法恢复。");
  });

  test("a Folder restored to the top level out of a wall says it is no longer limited", async () => {
    const { restoreItems } = await import("../../src/renderer/src/recentlyDeleted");
    const client = { ...researchGroup(true), id: "client", name: "Client A" };
    const chapter = {
      ...researchGroup(),
      id: "chapter",
      name: "Chapter 2",
      parentId: "client",
    };
    useAppStore.setState({
      library: { ...snapshot([]), groups: [], deletedGroups: [client, chapter] },
    });
    method("listDeleted").mockResolvedValue([]);
    const item = {
      kind: "folder",
      id: "chapter",
      name: "Chapter 2",
      deletedAt: "2026-10-06T09:00:00.000Z",
      documentKind: null,
      groupId: null,
      linkedFolderId: null,
    } as const;

    method("restore").mockResolvedValue({ audioLost: [], audioExpired: [] });
    await restoreItems([item]);
    expect(said(top())).toBe("Restored “Chapter 2”");

    method("restore").mockResolvedValue({
      audioLost: [],
      audioExpired: [],
      toTopLevel: ["chapter"],
    });
    await restoreItems([item]);
    expect(said(top())).toBe("Restored “Chapter 2”. No longer kept inside “Client A”.");
    expect(undoLines((key, params) => translate("zh-CN", key, params)).said(top())).toBe(
      "已恢复“Chapter 2”。不再仅在“Client A”内使用。",
    );
  });

  test("restoring a walled sub-Folder to the top level says nothing: it keeps its own wall", async () => {
    const { restoreItems } = await import("../../src/renderer/src/recentlyDeleted");
    const client = { ...researchGroup(true), id: "client", name: "Client A" };
    const chapter = {
      ...researchGroup(true),
      id: "chapter",
      name: "Chapter 2",
      parentId: "client",
    };
    useAppStore.setState({
      library: { ...snapshot([]), groups: [], deletedGroups: [client, chapter] },
    });
    method("listDeleted").mockResolvedValue([]);
    method("restore").mockResolvedValue({
      audioLost: [],
      audioExpired: [],
      toTopLevel: ["chapter"],
    });

    await restoreItems([
      {
        kind: "folder",
        id: "chapter",
        name: "Chapter 2",
        deletedAt: "2026-10-06T09:00:00.000Z",
        documentKind: null,
        groupId: null,
        linkedFolderId: null,
      },
    ]);
    expect(said(top())).toBe("Restored “Chapter 2”");
  });
});

describe("files added into a Folder (#212)", () => {
  const addedNothing = { documents: [], skipped: [], added: [] };

  // protects=a Finder drop on a Folder and Add Documents here… file the new Documents in it, while a drop on the window files none (#212); fails_when=the core is given no groupId, or the window's own add is given one; no_claim=how the core files them.
  test("a drop on a Folder and the Folder's own add give the core its groupId; the window's add gives none", async () => {
    method("addDocuments").mockResolvedValue(addedNothing);
    const budget = new File(["budget"], "Budget.txt");

    await useAppStore.getState().addDropped([budget], [], "f");
    expect(method("addDocuments").mock.calls).toEqual([[["/picked/Budget.txt"], { groupId: "f" }]]);

    method("addDocuments").mockClear();
    await useAppStore.getState().addDropped([budget], []);
    expect(method("addDocuments").mock.calls).toEqual([[["/picked/Budget.txt"], undefined]]);

    method("addDocuments").mockClear();
    filesBridge.pickDocuments.mockResolvedValue(["/picked/Picked.txt"]);
    await useAppStore.getState().pickDocumentsIntoFolder("f");
    expect(method("addDocuments").mock.calls).toEqual([[["/picked/Picked.txt"], { groupId: "f" }]]);
  });
});

describe("making a Mind", () => {
  const made = {
    id: "n",
    title: "",
    autoTitle: "",
    kind: "mind" as const,
    folderId: null,
    createdAt: "",
    updatedAt: "",
  };
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ minds: [], settings: null });
    method("createMind").mockResolvedValue(made);
  });

  const top = () => useUndo.getState().done.at(-1);

  test("a Mind made says nothing and leaves nothing for ⌘Z, however it is made: Delete takes it back", async () => {
    const titled = { ...made, title: "Tides" };
    const ways = [
      () => useAppStore.getState().createMind(),
      () => useAppStore.getState().createMind({ titled: true, folderId: "f" }),
      () => {
        method("createMind").mockResolvedValue(titled);
        return useAppStore.getState().createMind({ title: "Tides", startQuestion: true });
      },
    ];
    for (const makeOne of ways) {
      await makeOne();
      expect(top()).toBeUndefined();
      expect(useUndo.getState().line).toBeNull();
    }
    expect(method("createMind")).toHaveBeenCalledWith({ title: "Tides", headed: true });
    expect(method("deleteMind")).not.toHaveBeenCalled();
  });

  describe("its Folder, when none is given (#1362)", () => {
    const inFolder = { ...made, id: "m", folderId: "contracts" };
    const alone = (folderId: string) => ({ folderIds: [folderId], tagIds: [], documentIds: [] });
    const front = (mind: Mind | null) =>
      useAppStore.setState({
        minds: mind ? [mind] : [],
        layout: {
          groups: [
            {
              id: "group",
              tabs: mind
                ? [
                    {
                      id: "tab",
                      item: { kind: "mind", mindId: mind.id },
                      preview: false,
                      pinned: false,
                      place: null,
                      opened: 0,
                    },
                  ]
                : [],
              activeTabId: mind ? "tab" : null,
              width: 1,
            },
          ],
          focusedGroupId: "group",
          reopenable: 0,
          conversationId: null,
          assistant: DEFAULT_ASSISTANT,
        } satisfies WindowLayout,
      });
    const madeIn = () => method("createMind").mock.lastCall?.[0];

    afterEach(() => useAppStore.setState({ layout: null }));

    test("it is the Folder of the Mind in front, and no Folder when none is", async () => {
      front(inFolder);
      await useAppStore.getState().createMind({ titled: true });
      expect(madeIn()).toEqual({ headed: true, folderId: "contracts" });

      front(null);
      await useAppStore.getState().createMind({ titled: true });
      expect(madeIn()).toEqual({ headed: true });
    });

    test("it is the one Folder a scope names, over the Folder of the Mind in front", async () => {
      front(inFolder);
      await useAppStore.getState().createMind({ startQuestion: true, scope: alone("board") });
      expect(madeIn()).toEqual({ folderId: "board" });

      front(inFolder);
      await useAppStore
        .getState()
        .createMind({ startQuestion: true, scope: { ...alone("board"), tagIds: ["urgent"] } });
      expect(madeIn()).toEqual({ folderId: "contracts" });
    });

    test("a Folder given, or none (null), is kept, whichever Mind is in front", async () => {
      front(inFolder);
      await useAppStore.getState().createMind({ titled: true, folderId: "board" });
      expect(madeIn()).toEqual({ headed: true, folderId: "board" });

      await useAppStore.getState().createMind({ titled: true, folderId: null });
      expect(madeIn()).toEqual({ headed: true });
    });
  });

  test("a Mind made leaves the line of the change before it, and that change, as they were", async () => {
    const before = { said: () => "Moved “Quarterly” to Finance", undo: async () => undefined };
    useUndo.getState().push(before);
    await useAppStore.getState().createMind();
    expect(top()).toBe(before);
    expect(useUndo.getState().line?.change).toBe(before);
  });

  test("a Mind the core can't make is a problem, with no step to undo", async () => {
    method("createMind").mockRejectedValue(new Error("The disk is full."));
    expect(await useAppStore.getState().createMind()).toBeNull();
    expect(useUndo.getState().done).toEqual([]);
    const { useNotices } = await import("../../src/renderer/src/notices");
    for (const notice of useNotices.getState().errors)
      useNotices.getState().dismissError(notice.id);
  });

  test("a Mind whose tab the core refuses is not shown, and asks for no focus", async () => {
    method("changeLayout").mockRejectedValue(new Error("The layout was refused."));
    const before = useAppStore.getState().layout;
    expect(await useAppStore.getState().createMind({ titled: true })).toBeNull();
    expect(useAppStore.getState().bodyToFocus).toBeNull();
    expect(useAppStore.getState().layout).toBe(before);
    const { useNotices } = await import("../../src/renderer/src/notices");
    for (const notice of useNotices.getState().errors)
      useNotices.getState().dismissError(notice.id);
  });

  // protects=a slow PATH scan in listNoteAgents never keeps New note or Duplicate from opening (#1741); fails_when=showNewMind waits indefinitely for preloadAgentsToAsk before calling changeLayout
  test("opens a new Note even when listNoteAgents never resolves", async () => {
    method("listAgentsToAsk").mockResolvedValueOnce([]);
    method("listNoteAgents").mockReturnValueOnce(new Promise(() => undefined));
    const opening = useAppStore.getState().createMind({ titled: true });
    await vi.advanceTimersByTimeAsync(150);
    await settle();
    const opened = await Promise.race([opening, Promise.resolve("pending" as const)]);
    expect(opened).toBe(made.id);
    expect(method("changeLayout")).toHaveBeenCalledWith(
      "main",
      expect.objectContaining({
        type: "open",
        item: { kind: "mind", mindId: made.id },
      }),
    );
  });
});

describe("Get started's Add your Documents", () => {
  const inFolder = (
    id: string,
    linkedFolderId: string | null,
    status: Document["status"] = "ready",
  ) => ({ ...doc(id), linkedFolderId, status }) as Document;
  const example = (linkedFolderId: string) =>
    ({
      group: "credit",
      available: true,
      mindId: "m",
      linkedFolderId,
      answerId: "a",
      more: [],
    }) satisfies CoreEvents["examples.changed"];
  const ticked = () => useAppStore.getState().settings?.device.gettingStarted.indexed;

  beforeEach(() => {
    useAppStore.setState({
      examples: example("old"),
      otherExamples: [],
      settings: {
        device: {
          gettingStarted: {
            started: true,
            hidden: false,
            citationChecked: false,
            mistakeSeen: false,
            indexed: false,
            askedOwn: false,
            askedReady: false,
          },
        },
      } as unknown as NonNullable<ReturnType<typeof useAppStore.getState>["settings"]>,
    });
  });

  test("the example's Documents after it follows the language don't tick it, a Document the User adds does", () => {
    emit("examples.changed", example("new"));
    emit("document.status", inFolder("a", "new"));
    expect(ticked()).toBe(false);

    emit("document.status", inFolder("mine", "theirs"));
    expect(ticked()).toBe(true);
  });

  test("a Document the User adds ticks it once it has been read, not while it is read or when it can't be (#1457)", () => {
    for (const status of ["queued", "extracting", "failed", "no-text"] as const) {
      emit("document.status", inFolder("mine", null, status));
      expect(ticked()).toBe(false);
    }
    emit("document.status", inFolder("mine", null, "waiting-for-model"));
    expect(ticked()).toBe(true);
  });
});

describe("changing a Linked folder", () => {
  const linked = {
    id: "l",
    path: "/Users/me/Papers",
    folderId: "f",
    status: "watching" as const,
    layout: "tree" as const,
    progress: { files: 0, indexed: 0 },
    onlineOnly: { files: 0, bytes: 0, downloading: false },
    unsupportedFiles: 0,
    createdAt: "",
    updatedAt: "",
  };
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ linkedFolders: [linked], settings: null });
  });

  const top = () => useUndo.getState().done.at(-1);

  test("pausing is undone by resuming it and done again by pausing", async () => {
    method("setLinkedFolderPaused").mockResolvedValue({ ...linked, status: "paused" });
    const change = await useAppStore.getState().setLinkedFolderPaused("l", true);
    expect(change).toBe(top());
    expect(said(change)).toBe("Paused reading in “Papers”");
    expect(named(change)).toBe("Pause reading");
    expect(useAppStore.getState().linkedFolders[0]?.status).toBe("paused");
    method("setLinkedFolderPaused").mockResolvedValue(linked);
    await useUndo.getState().undo();
    expect(method("setLinkedFolderPaused")).toHaveBeenLastCalledWith("l", false);
    expect(useAppStore.getState().linkedFolders[0]?.status).toBe("watching");
    method("setLinkedFolderPaused").mockResolvedValue({ ...linked, status: "paused" });
    await useUndo.getState().redo();
    expect(method("setLinkedFolderPaused")).toHaveBeenLastCalledWith("l", true);
    expect(said(top())).toBe("Paused reading in “Papers”");
  });

  test("resuming says so, and pausing what is paused already offers nothing to undo", async () => {
    useAppStore.setState({ linkedFolders: [{ ...linked, status: "paused" }] });
    method("setLinkedFolderPaused").mockResolvedValue({ ...linked, status: "paused" });
    expect(await useAppStore.getState().setLinkedFolderPaused("l", true)).toBeUndefined();
    method("setLinkedFolderPaused").mockResolvedValue({ ...linked, status: "scanning" });
    const change = await useAppStore.getState().setLinkedFolderPaused("l", false);
    expect(said(change)).toBe("Resumed reading in “Papers”");
    expect(named(change)).toBe("Resume reading");
  });

  test("the lines in Chinese", async () => {
    useAppStore.setState({ settings: { language: "zh-CN" } as never });
    method("setLinkedFolderPaused").mockResolvedValue({ ...linked, status: "paused" });
    await useAppStore.getState().setLinkedFolderPaused("l", true);
    expect(said(top())).toBe("已暂停读取“Papers”");
    expect(named(top())).toBe("暂停读取");
  });
});

describe("making a Folder", () => {
  const made = {
    id: "n",
    name: "Untitled Folder",
    description: "",
    parentId: null,
    countsOwnFiles: false,
    boundFolderId: null,
    keepInside: false,
    createdAt: "",
    updatedAt: "",
  };
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;
  let useRequests: typeof import("../../src/renderer/src/requests").useRequests;
  let useNotices: typeof import("../../src/renderer/src/notices").useNotices;

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
    ({ useRequests } = await import("../../src/renderer/src/requests"));
    ({ useNotices } = await import("../../src/renderer/src/notices"));
  });

  /** The Library as the core has it once the new Folder is in it, named `name`. */
  const withNewFolder = (name = made.name, assignments: DocumentGroupAssignment[] = []) => {
    const library = snapshot(assignments);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [...library.groups, { ...made, name }],
    });
  };
  const top = () => useUndo.getState().done.at(-1);
  /** What the line says once the Undo of the Folder came back, if it kept it. */
  const noteNow = () => useUndo.getState().line?.note?.(words) ?? null;

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useRequests.setState({ nameFolder: null });
    useAppStore.setState({ settings: null, minds: [] });
    method("createLibraryGroup").mockResolvedValue(made);
    method("listMinds").mockResolvedValue([]);
    method("listConversations").mockResolvedValue([]);
    withNewFolder();
  });

  test("makes “Untitled Folder”, asks for its name in place, and one Undo removes it, one Redo brings it back", async () => {
    expect(await useAppStore.getState().createFolder()).toBe("n");
    expect(method("createLibraryGroup")).toHaveBeenCalledWith({
      name: "Untitled Folder",
      description: "",
    });
    expect(useRequests.getState().nameFolder).toBe("n");
    expect(said(top())).toBe("Made “Untitled Folder”");
    expect(named(top())).toBe("New Folder");
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).toHaveBeenCalledWith("n");
    await useUndo.getState().redo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "folder", id: "n" }]);
  });

  test("a second New Folder pressed while the first is on its way takes the next name", async () => {
    const held = { ...researchGroup(), id: "first", name: "Untitled Folder" };
    useAppStore.setState({ library: snapshot([]) });
    method("createLibraryGroup").mockImplementation(async (input: { name: string }) => {
      if (input.name !== held.name) return { ...made, name: input.name };
      method("getLibrary").mockResolvedValue({ ...snapshot([]), groups: [held] });
      throw new InvalidInputError({ key: "error.folder.nameTaken" });
    });
    expect(await useAppStore.getState().createFolder()).toBe("n");
    expect(said(top())).toBe("Made “Untitled Folder 2”");
    expect(method("createLibraryGroup")).toHaveBeenCalledTimes(2);
  });

  test("createFolder waits for a superseding library.changed refresh before moving so the new Folder and its Documents stay in the Library (#1741)", async () => {
    const preMove = { ...snapshot([]), groups: [...snapshot([]).groups, made] };
    let resolveFirst!: (value: typeof preMove) => void;
    let resolveSecond!: (value: typeof preMove) => void;
    let calls = 0;
    method("getLibrary").mockImplementation(
      () =>
        new Promise((resolve) => {
          calls += 1;
          if (calls === 1) resolveFirst = resolve;
          else resolveSecond = resolve;
        }),
    );
    useAppStore.setState({ documents: [doc("a"), doc("b")], library: snapshot([]) });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", null, null, "n"), movedDocument("b", null, null, "n")],
      conversations: [],
    });

    const creating = useAppStore.getState().createFolder({ documentIds: ["a", "b"] });
    await vi.waitFor(() => expect(calls).toBe(1));
    emit("library.changed", null);
    await vi.waitFor(() => expect(calls).toBe(2));
    resolveFirst(preMove);
    await Promise.resolve();
    await Promise.resolve();
    // Move waits until the superseding refresh lands, so the pre-move read cannot overwrite it later.
    expect(method("moveToFolder")).not.toHaveBeenCalled();

    resolveSecond(preMove);
    expect(await creating).toBe("n");

    const library = useAppStore.getState().library;
    expect(library?.groups.some((group) => group.id === "n")).toBe(true);
    expect(
      library?.assignments.filter((each) => each.groupId === "n").map((each) => each.documentId),
    ).toEqual(["a", "b"]);
  });

  test("an in-flight library refresh started before a move does not wipe the moved Documents' assignments (#1741)", async () => {
    const preMove = { ...snapshot([]), groups: [...snapshot([]).groups, made] };
    const postMove = {
      ...snapshot([assignment("a", "n"), assignment("b", "n")]),
      groups: [...snapshot([]).groups, made],
    };
    let resolveStale!: (value: typeof preMove) => void;
    let resolveAfter!: (value: typeof postMove) => void;
    let calls = 0;
    method("getLibrary").mockImplementation(
      () =>
        new Promise((resolve) => {
          calls += 1;
          if (calls === 1) resolveStale = resolve;
          else resolveAfter = resolve;
        }),
    );
    useAppStore.setState({ documents: [doc("a"), doc("b")], library: preMove });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", null, null, "n"), movedDocument("b", null, null, "n")],
      conversations: [],
    });

    const refresh = useAppStore.getState().refreshLibrary();
    const moving = useAppStore.getState().moveToFolder({ documentIds: ["a", "b"] }, "n");
    emit("library.assignments", [assignment("a", "n"), assignment("b", "n")]);
    resolveStale(preMove);
    await Promise.resolve();
    await Promise.resolve();

    const duringMove = useAppStore
      .getState()
      .library?.assignments.filter((each) => each.groupId === "n")
      .map((each) => each.documentId);
    expect(duringMove).toEqual(["a", "b"]);

    if (calls >= 2) resolveAfter(postMove);
    await Promise.all([moving, refresh]);
  });

  test("a move that drops an in-flight library.changed refresh re-reads so both the new Folder and the moved Document show (#1741)", async () => {
    const other = { ...made, id: "other", name: "Other" };
    const before = { ...snapshot([]), groups: [...snapshot([]).groups, made] };
    const withOther = { ...snapshot([]), groups: [...before.groups, other] };
    const withBoth = { ...snapshot([assignment("a", "n")]), groups: [...before.groups, other] };
    let resolveChanged!: (value: typeof withOther) => void;
    let calls = 0;
    method("getLibrary").mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveChanged = resolve;
        });
      }
      return Promise.resolve(withBoth);
    });
    useAppStore.setState({ documents: [doc("a")], library: before });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", null, null, "n")],
      conversations: [],
    });

    emit("library.changed", null);
    await vi.waitFor(() => expect(calls).toBe(1));

    const moving = useAppStore.getState().moveToFolder({ documentIds: ["a"] }, "n");
    resolveChanged(withOther);
    await moving;

    await vi.waitFor(() => {
      const library = useAppStore.getState().library;
      expect(library?.groups.some((group) => group.id === "other")).toBe(true);
      expect(
        library?.assignments.filter((each) => each.groupId === "n").map((each) => each.documentId),
      ).toEqual(["a"]);
    });
  });

  test("a failing library refresh after a committed move still returns the move and records Undo (#1741)", async () => {
    const before = { ...snapshot([]), groups: [...snapshot([]).groups, made] };
    let resolveChanged!: (value: typeof before) => void;
    let calls = 0;
    method("getLibrary").mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveChanged = resolve;
        });
      }
      return Promise.reject(new Error("Library read failed."));
    });
    useAppStore.setState({ documents: [doc("a")], library: before });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", null, null, "n")],
      conversations: [],
    });

    emit("library.changed", null);
    await vi.waitFor(() => expect(calls).toBe(1));

    const change = await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, "n");
    resolveChanged(before);

    expect(change).not.toBeNull();
    expect(top()).toBe(change);
    await vi.waitFor(() =>
      expect(
        useNotices.getState().errors.some((e) => e.message.includes("Library read failed")),
      ).toBe(true),
    );
    for (const notice of [...useNotices.getState().errors]) {
      useNotices.getState().dismissError(notice.id);
    }
  });

  test("a Folder the core can't make is a problem in place, with no step to undo", async () => {
    method("createLibraryGroup").mockRejectedValue(
      new Error("A Folder with this name already exists."),
    );
    expect(await useAppStore.getState().createFolder()).toBeNull();
    expect(useUndo.getState().done).toEqual([]);
    const [notice] = useNotices.getState().errors;
    expect(notice?.message).toContain("already exists");
    if (notice) useNotices.getState().dismissError(notice.id);
  });

  test("a name the Folders already have is numbered, and Chinese names are made in Chinese", async () => {
    useAppStore.setState({
      library: {
        ...snapshot([]),
        groups: [{ ...made, id: "x", name: "untitled folder" }],
      },
    });
    await useAppStore.getState().createFolder();
    expect(method("createLibraryGroup")).toHaveBeenLastCalledWith({
      name: "Untitled Folder 2",
      description: "",
    });
    useAppStore.setState({ settings: { language: "zh-CN" } as never, library: snapshot([]) });
    await useAppStore.getState().createFolder();
    expect(method("createLibraryGroup")).toHaveBeenLastCalledWith({
      name: "未命名文件夹",
      description: "",
    });
    expect(said(top())).toBe("已新建文件夹“未命名文件夹”");
  });

  test("its first name is part of making it: one step, named, which one Undo removes", async () => {
    await useAppStore.getState().createFolder();
    withNewFolder("Chapter 2");
    method("updateLibraryGroup").mockResolvedValue({ ...made, name: "Chapter 2" });
    await useAppStore.getState().nameNewFolder("n", "  Chapter 2 ");
    expect(method("updateLibraryGroup")).toHaveBeenCalledWith("n", {
      name: "Chapter 2",
      description: "",
    });
    expect(useUndo.getState().done).toHaveLength(1);
    expect(said(top())).toBe("Made “Chapter 2”");
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).toHaveBeenCalledWith("n");
    expect(method("updateLibraryGroup")).toHaveBeenCalledTimes(1);
  });

  test("a blank name, or one the Folder has, changes nothing; a later name is a step of its own", async () => {
    await useAppStore.getState().createFolder();
    await useAppStore.getState().nameNewFolder("n", "   ");
    await useAppStore.getState().nameNewFolder("n", "Untitled Folder");
    expect(method("updateLibraryGroup")).not.toHaveBeenCalled();
    expect(said(top())).toBe("Made “Untitled Folder”");
    // Another change came after it, so the name no longer belongs to making it.
    useUndo.getState().push({ said: () => "Something else", undo: async () => undefined });
    method("updateLibraryGroup").mockResolvedValue({ ...made, name: "Later" });
    await useAppStore.getState().nameNewFolder("n", "Later");
    expect(useUndo.getState().done.map(said)).toEqual([
      "Made “Untitled Folder”",
      "Something else",
      "Renamed to “Later”",
    ]);
  });

  test("with Documents and Minds: they move in at once, in one step, and Undo puts each back before the Folder goes", async () => {
    const filed = assignment("a", "g");
    useAppStore.setState({
      documents: [doc("a"), doc("b"), doc("c")],
      minds: [
        {
          id: "m",
          title: "Plan",
          autoTitle: "",
          kind: "mind",
          folderId: "g",
          createdAt: "",
          updatedAt: "",
        },
      ],
      library: snapshot([filed]),
    });
    const movedA = movedDocument("a", "g", filed, "n");
    const movedB = movedDocument("b", null, null, "n");
    const movedC = movedDocument("c", null, null, "n");
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [{ id: "m", from: "g" }],
      documents: [movedA, movedB, movedC],
      conversations: [],
    });
    withNewFolder("Untitled Folder", [filed]);
    // The Mind is back in its own Folder once Undo has put it there.
    method("listMinds").mockResolvedValue([
      {
        id: "m",
        title: "Plan",
        autoTitle: "",
        kind: "mind",
        folderId: "g",
        createdAt: "",
        updatedAt: "",
      },
    ]);

    await useAppStore.getState().createFolder({ mindIds: ["m"], documentIds: ["a", "b", "c"] });
    expect(method("moveToFolder")).toHaveBeenCalledWith({
      mindIds: ["m"],
      documentIds: ["a", "b", "c"],
      conversationIds: [],
      folderId: "n",
    });
    expect(said(top())).toBe("Made “Untitled Folder” with 4 items");

    await useUndo.getState().undo();
    expect(method("moveToFolder")).toHaveBeenLastCalledWith({
      mindIds: ["m"],
      documentIds: [],
      conversationIds: [],
      folderId: "g",
    });
    expect(method("restoreAssignment")).toHaveBeenCalledWith(
      "a",
      movedA.change.before,
      movedA.change.after,
    );
    expect(method("restoreAssignment")).toHaveBeenCalledWith(
      "b",
      movedB.change.before,
      movedB.change.after,
    );
    expect(method("restoreAssignment")).toHaveBeenCalledWith(
      "c",
      movedC.change.before,
      movedC.change.after,
    );
    expect(method("deleteLibraryGroup").mock.invocationCallOrder[0]).toBeGreaterThan(
      method("restoreAssignment").mock.invocationCallOrder[2] ?? 0,
    );

    await useUndo.getState().redo();
    expect(method("restore")).toHaveBeenCalledWith([{ kind: "folder", id: "n" }]);
    expect(method("moveToFolder")).toHaveBeenLastCalledWith({
      mindIds: ["m"],
      documentIds: ["a", "b", "c"],
      conversationIds: [],
      folderId: "n",
    });
  });

  test("a Document filed in the new Folder since keeps it, and the line says so in English and in Chinese", async () => {
    await useAppStore.getState().createFolder();
    // Another window filed it here after the Folder was made: Undo leaves that work where it is.
    withNewFolder(made.name, [assignment("later", "n")]);
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).not.toHaveBeenCalled();
    expect(noteNow()).toBe("Kept the Folder “Untitled Folder”: you’ve filed things in it since.");

    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ settings: { language: "zh-CN" } as never });
    await useAppStore.getState().createFolder();
    withNewFolder("未命名文件夹", [assignment("later", "n")]);
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).not.toHaveBeenCalled();
    expect(noteNow()).toBe("保留了文件夹“未命名文件夹”：之后你在里面放了其他内容。");
  });

  test("a Mind put in the new Folder since keeps it too", async () => {
    await useAppStore.getState().createFolder();
    method("listMinds").mockResolvedValue([
      {
        id: "later",
        title: "Plan",
        autoTitle: "",
        kind: "mind",
        folderId: "n",
        createdAt: "",
        updatedAt: "",
      },
    ]);
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).not.toHaveBeenCalled();
    expect(noteNow()).toBe("Kept the Folder “Untitled Folder”: you’ve filed things in it since.");
  });

  test("a conversation put in the new Folder since keeps it too", async () => {
    await useAppStore.getState().createFolder();
    method("listConversations").mockResolvedValue([
      {
        id: "later",
        title: "",
        autoTitle: "Why do parks cool at night",
        folderId: "n",
        askedFrom: [],
        createdAt: "",
        updatedAt: "",
      },
    ]);
    await useUndo.getState().undo();
    expect(method("deleteLibraryGroup")).not.toHaveBeenCalled();
    expect(noteNow()).toBe("Kept the Folder “Untitled Folder”: you’ve filed things in it since.");
  });

  test("the line says how many went in, in English and in Chinese", async () => {
    useAppStore.setState({ documents: [doc("a"), doc("b"), doc("c")] });
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: ["a", "b", "c"].map((id) => movedDocument(id, null, null, "n")),
      conversations: [],
    });
    await useAppStore.getState().createFolder({ documentIds: ["a", "b", "c"] });
    expect(said(top())).toBe("Made “Untitled Folder” with 3 Documents");
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ settings: { language: "zh-CN" } as never, library: snapshot([]) });
    await useAppStore.getState().createFolder({ documentIds: ["a"] });
    expect(said(top())).toBe("已新建文件夹“未命名文件夹”，放入“a v0”");
    useAppStore.setState({ library: snapshot([]) });
    await useAppStore.getState().createFolder({ documentIds: ["a", "b", "c"] });
    expect(said(top())).toBe("已新建文件夹“未命名文件夹”，放入 3 个文档");
  });
});

describe("moving Folders", () => {
  const folder = (id: string, name: string, parentId: string | null, keepInside = false) => ({
    id,
    name,
    description: "",
    parentId,
    countsOwnFiles: false,
    boundFolderId: null,
    keepInside,
    createdAt: "",
    updatedAt: "",
  });
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ settings: { language: "en" } as never });
  });

  test("a Folder moved out of a wall says so, and one Undo puts it back", async () => {
    const client = folder("client", "Client A", null, true);
    const drafts = folder("drafts", "Drafts", "client");
    const library = { ...snapshot([]), groups: [client, drafts] };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["drafts"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [client, { ...drafts, parentId: null }],
    });

    await useAppStore.getState().moveFolders(["drafts"], null);

    expect(method("moveLibraryGroups")).toHaveBeenCalledWith([{ id: "drafts", parentId: null }]);
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Drafts” out of “Client A”. No longer kept inside “Client A”.",
    );
    expect(
      undoLines((key, params) => translate("zh-CN", key, params)).said(
        useUndo.getState().done.at(-1),
      ),
    ).toBe("已将文件夹“Drafts”移出“Client A”。不再仅在“Client A”内使用。");
    await useUndo.getState().undo();
    expect(method("moveLibraryGroups")).toHaveBeenLastCalledWith([
      { id: "drafts", parentId: "client" },
    ]);
  });

  test("a Folder moved into a wall says so", async () => {
    const client = folder("client", "Client A", null, true);
    const drafts = folder("drafts", "Drafts", null);
    const library = { ...snapshot([]), groups: [client, drafts] };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["drafts"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [client, { ...drafts, parentId: "client" }],
    });

    await useAppStore.getState().moveFolders(["drafts"], "client");

    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Drafts” into “Client A”. Now kept inside “Client A”.",
    );
  });

  test("a move out of a wall names the wall, and a move between walls is one sentence", async () => {
    const clientA = folder("a", "Client A", null, true);
    const clientB = folder("b", "Client B", null, true);
    const drafts = folder("drafts", "Drafts", "a");
    const loose = folder("loose", "Loose", null);
    const library = { ...snapshot([]), groups: [clientA, clientB, drafts, loose] };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["loose"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [clientA, clientB, drafts, { ...loose, parentId: "b" }],
    });
    const zh = undoLines((key, params) => translate("zh-CN", key, params));

    await useAppStore.getState().moveFolders(["loose"], "b");
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Loose” into “Client B”. Now kept inside “Client B”.",
    );
    expect(zh.said(useUndo.getState().done.at(-1))).toBe(
      "已将文件夹“Loose”移入“Client B”。现在仅在“Client B”内使用。",
    );

    method("moveLibraryGroups").mockResolvedValue(["drafts"]);
    await useAppStore.getState().moveFolders(["drafts"], "b");
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Drafts” into “Client B”. Now kept inside “Client B”, no longer inside “Client A”.",
    );
    expect(zh.said(useUndo.getState().done.at(-1))).toBe(
      "已将文件夹“Drafts”移入“Client B”。现在仅在“Client B”内使用，不再在“Client A”内。",
    );
  });

  test("a move behind the same wall says nothing, and a wall inside a Folder is named by its path", async () => {
    const clientA = folder("a", "Client A", null, true);
    const privateFolder = folder("private", "Private", "a", true);
    const drafts = folder("drafts", "Drafts", "a");
    const archive = folder("archive", "Archive", "a");
    const library = {
      ...snapshot([]),
      groups: [clientA, privateFolder, drafts, archive],
    };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["drafts"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [clientA, privateFolder, drafts, archive],
    });

    await useAppStore.getState().moveFolders(["drafts"], "archive");
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Drafts” into “Client A › Archive”",
    );
    expect(
      undoLines((key, params) => translate("zh-CN", key, params)).said(
        useUndo.getState().done.at(-1),
      ),
    ).toBe("已将文件夹“Drafts”移入“Client A › Archive”");

    method("moveLibraryGroups").mockResolvedValue(["drafts"]);
    await useAppStore.getState().moveFolders(["drafts"], "private");
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved the Folder “Drafts” into “Client A › Private”. Now kept inside “Client A › Private”, no longer inside “Client A”.",
    );
  });

  test("a move of several Folders between walls says one sentence", async () => {
    const clientA = folder("a", "Client A", null, true);
    const clientB = folder("b", "Client B", null, true);
    const clientC = folder("c", "Client C", null, true);
    const drafts = folder("drafts", "Drafts", "a");
    const notes = folder("notes", "Notes", "b");
    const library = {
      ...snapshot([]),
      groups: [clientA, clientB, clientC, drafts, notes],
    };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["drafts", "notes"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [
        clientA,
        clientB,
        clientC,
        { ...drafts, parentId: "c" },
        { ...notes, parentId: "c" },
      ],
    });
    const zh = undoLines((key, params) => translate("zh-CN", key, params));

    await useAppStore.getState().moveFolders(["drafts", "notes"], "c");
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved 2 Folders into “Client C”. Now kept inside “Client C”, no longer inside “Client A” and 1 other Folder.",
    );
    expect(zh.said(useUndo.getState().done.at(-1))).toBe(
      "已将 2 个文件夹移入“Client C”。现在仅在“Client C”内使用，不再在“Client A”等 2 个文件夹内。",
    );
  });

  test("a move out of several walls names the first and counts the rest", async () => {
    const clientA = folder("a", "Client A", null, true);
    const clientB = folder("b", "Client B", null, true);
    const drafts = folder("drafts", "Drafts", "a");
    const notes = folder("notes", "Notes", "b");
    const library = { ...snapshot([]), groups: [clientA, clientB, drafts, notes] };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["drafts", "notes"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [clientA, clientB, { ...drafts, parentId: null }, { ...notes, parentId: null }],
    });
    const zh = undoLines((key, params) => translate("zh-CN", key, params));

    await useAppStore.getState().moveFolders(["drafts", "notes"], null);
    expect(said(useUndo.getState().done.at(-1))).toBe(
      "Moved 2 Folders to the top level. No longer kept inside “Client A” and 1 other Folder.",
    );
    expect(zh.said(useUndo.getState().done.at(-1))).toBe(
      "已将 2 个文件夹移到顶层。不再仅在“Client A”等 2 个文件夹内使用。",
    );
  });

  test("a sub-Folder selected with its parent goes with it: one call, one Undo", async () => {
    const thesis = folder("thesis", "Thesis", null);
    const chapter = folder("chapter", "Chapter 2", "thesis");
    const archive = folder("archive", "Archive", null);
    const library = { ...snapshot([]), groups: [thesis, chapter, archive] };
    useAppStore.setState({ library });
    method("moveLibraryGroups").mockResolvedValue(["thesis"]);
    method("getLibrary").mockResolvedValue({
      ...library,
      groups: [{ ...thesis, parentId: "archive" }, chapter, archive],
    });

    await useAppStore.getState().moveFolders(["thesis", "chapter"], "archive");

    expect(method("moveLibraryGroups")).toHaveBeenCalledTimes(1);
    expect(method("moveLibraryGroups")).toHaveBeenCalledWith([
      { id: "thesis", parentId: "archive" },
    ]);
    expect(useUndo.getState().done).toHaveLength(1);
    expect(said(useUndo.getState().done.at(-1))).toBe("Moved the Folder “Thesis” into “Archive”");
  });
});

describe("loading keeps a list the core pushed after reading it", () => {
  beforeEach(() => {
    method("listMinds").mockResolvedValue([]);
    method("getSettings").mockResolvedValue({
      device: { gettingStarted: { askedOwn: false }, work: [] },
    });
    method("firstRunSetup").mockResolvedValue({ show: false });
    method("getExamples").mockResolvedValue({
      group: "credit",
      available: false,
      mindId: null,
      linkedFolderId: null,
      answerId: null,
      more: [],
    });
  });
  const folder = (id: string) => ({ id, name: id }) as unknown as Folder;
  const folderIds = () => useAppStore.getState().folders.map((each) => each.id);
  const later = <T>() => {
    let reply: (value: T) => void = () => undefined;
    const promise = new Promise<T>((resolve) => {
      reply = resolve;
    });
    return { promise, reply: (value: T) => reply(value) };
  };

  test("a Folder pushed while loading still waits stays", async () => {
    const skills = later<never[]>();
    method("listSkills").mockReturnValue(skills.promise);
    method("listFolders").mockResolvedValue([folder("mine")]);

    const loading = useAppStore.getState().load();
    await settle();
    await settle();
    // The example Linked folder's first scan makes its Folder after the list was read.
    emit("folders.changed", [folder("mine"), folder("examples")]);
    skills.reply([]);
    await loading;

    expect(folderIds()).toEqual(["mine", "examples"]);
  });

  test("a list pushed before it was read gives way to the read, which is newer", async () => {
    const folders = later<Folder[]>();
    method("listSkills").mockResolvedValue([]);
    method("listFolders").mockReturnValue(folders.promise);

    const loading = useAppStore.getState().load();
    await settle();
    emit("folders.changed", [folder("mine")]);
    folders.reply([folder("mine"), folder("examples")]);
    await loading;

    expect(folderIds()).toEqual(["mine", "examples"]);
  });

  test("a Document read while loading still waits shows the status the core gave it since (#1741)", async () => {
    const skills = later<never[]>();
    method("listSkills").mockReturnValue(skills.promise);
    method("listFolders").mockResolvedValue([]);
    const reading = { ...doc("example"), status: "extracting" } as Document;
    method("listDocuments").mockResolvedValue([reading, doc("mine")]);

    const loading = useAppStore.getState().load();
    await settle();
    await settle();
    // The example's PDF, cut off by the last quit, is read to the end while loading waits.
    emit("document.status", { ...reading, status: "ready" });
    vi.advanceTimersByTime(100);
    skills.reply([]);
    await loading;
    vi.advanceTimersByTime(100);

    expect(useAppStore.getState().documents.map((each) => [each.id, each.status])).toEqual([
      ["example", "ready"],
      ["mine", undefined],
    ]);
  });

  test("a failing connected-agents read reports the problem once and still opens Home (#1741)", async () => {
    const { useNotices } = await import("../../src/renderer/src/notices");
    for (const notice of useNotices.getState().errors) {
      useNotices.getState().dismissError(notice.id);
    }
    if (typeof sessionStorage !== "undefined") sessionStorage.clear();
    const homeLayout = {
      groups: [
        {
          id: "g1",
          activeTabId: "t-home",
          tabs: [{ id: "t-home", item: { kind: "home" as const }, pinned: false }],
        },
      ],
      focusedGroupId: "g1",
    };
    useAppStore.setState({ layout: null, status: { kind: "loading" } });
    method("getSettings").mockResolvedValue({
      device: { openedBefore: true, gettingStarted: { askedOwn: false }, work: [] },
    });
    method("listSkills").mockResolvedValue([]);
    method("listFolders").mockResolvedValue([]);
    method("listDocuments").mockResolvedValue([]);
    method("getLayout").mockResolvedValue({ groups: [], focusedGroupId: null });
    method("changeLayout").mockResolvedValue(homeLayout);
    method("listAgentsToAsk").mockRejectedValue(new Error("Agent pairings could not be read."));

    try {
      await useAppStore.getState().load();

      expect(useAppStore.getState().status).toEqual({ kind: "ready" });
      expect(method("changeLayout")).toHaveBeenCalledWith(
        "main",
        expect.objectContaining({ type: "open", item: { kind: "home" } }),
      );
      expect(useAppStore.getState().layout?.groups[0]?.tabs[0]?.item).toEqual({ kind: "home" });
      expect(useNotices.getState().errors).toHaveLength(1);
    } finally {
      for (const notice of useNotices.getState().errors) {
        useNotices.getState().dismissError(notice.id);
      }
      useAppStore.setState({ layout: null });
    }
  });
});

describe("an undo line keeps only what it shows", () => {
  const plan: Mind = {
    id: "m",
    title: "Plan",
    autoTitle: "",
    kind: "mind",
    folderId: null,
    createdAt: "",
    updatedAt: "",
  };
  const made = {
    id: "n",
    name: "Untitled Folder",
    description: "",
    parentId: null,
    countsOwnFiles: false,
    boundFolderId: null,
    keepInside: false,
    createdAt: "",
    updatedAt: "",
  };
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ settings: null });
    method("createLibraryGroup").mockResolvedValue(made);
    method("getLibrary").mockResolvedValue(snapshot([]));
  });

  const top = () => useUndo.getState().done.at(-1);

  /** The lists the store holds, held nowhere else: each is freed once the store holds others. */
  const holdLists = () => {
    const library = snapshot([assignment("a")]);
    const documents = [doc("a"), doc("b")];
    const minds = [plan];
    useAppStore.setState({ library, documents, minds });
    return [library, library.groups, library.assignments, documents, minds].map(
      (list) => new WeakRef(list),
    );
  };

  const freedOnceReplaced = async (held: WeakRef<object>[]) => {
    useAppStore.setState({ library: snapshot([]), documents: [], minds: [] });
    expect(await Promise.all(held.map(isFreed))).toEqual(held.map(() => true));
  };

  test("moving a Document", async () => {
    const held = holdLists();
    method("moveToFolder").mockResolvedValue({
      folderId: "g",
      minds: [],
      documents: [movedDocument("a", null, null, "g")],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ documentIds: ["a"] }, "g");
    await freedOnceReplaced(held);
    expect(said(top())).toBe("Moved “a v0” to Research");
    expect(named(top())).toBe("Move “a v0”");
  });

  test("moving a Mind and a Document", async () => {
    const held = holdLists();
    method("moveToFolder").mockResolvedValue({
      folderId: "g",
      minds: [{ id: "m", from: null }],
      documents: [movedDocument("a", null, null, "g")],
      conversations: [],
    });
    await useAppStore.getState().moveToFolder({ mindIds: ["m"], documentIds: ["a"] }, "g");
    await freedOnceReplaced(held);
    expect(said(top())).toBe("Moved 2 items to Research");
  });

  test("making a Folder with a Document in it, and naming it", async () => {
    const held = holdLists();
    method("moveToFolder").mockResolvedValue({
      folderId: "n",
      minds: [],
      documents: [movedDocument("a", null, null, "n")],
      conversations: [],
    });
    const library = snapshot([]);
    method("getLibrary").mockResolvedValue({ ...library, groups: [...library.groups, made] });
    method("updateLibraryGroup").mockResolvedValue({ ...made, name: "Chapter 2" });
    await useAppStore.getState().createFolder({ documentIds: ["a"] });
    expect(said(top())).toBe("Made “Untitled Folder” with “a v0”");
    await useAppStore.getState().nameNewFolder("n", "Chapter 2");
    await freedOnceReplaced(held);
    expect(said(top())).toBe("Made “Chapter 2” with “a v0”");
  });

  test("counting Documents as evidence", async () => {
    const { countAsEvidence } = await import("../../src/renderer/src/evidence");
    const count = async () => {
      const documents = [doc("a"), doc("b")];
      return { change: await countAsEvidence(documents, true), held: new WeakRef(documents) };
    };
    const { change, held } = await count();
    expect(await isFreed(held)).toBe(true);
    expect(said(change)).toBe("2 Documents count as evidence now");
    await change.undo();
    expect(method("setCountedAsEvidence")).toHaveBeenLastCalledWith("b", false);
  });

  test("importing references", async () => {
    const { useReferenceImport } = await import("../../src/renderer/src/referenceImport");
    const read = async () => {
      const entries = [{ title: "Tides" }, { title: "Harbours" }];
      method("importReferences").mockResolvedValue({
        outcome: "imported",
        importId: "i",
        format: "bibtex",
        total: 2,
        matched: 0,
        unmatched: 2,
        changed: 2,
        merged: 0,
        problems: [],
        entries,
        files: 0,
      });
      method("listUnmatchedReferences").mockResolvedValue([]);
      const change = await useReferenceImport.getState().importPath("/refs/tides.bib");
      method("importReferences").mockReset();
      useReferenceImport.setState({ result: null });
      return { change, held: new WeakRef(entries) };
    };
    const { change, held } = await read();
    expect(await isFreed(held)).toBe(true);
    expect(said(change)).toBe("Imported references from “tides.bib”");
    await change?.undo();
    expect(method("undoReferenceImport")).toHaveBeenCalledWith("i");
  });
});

describe("Get started's Ask a question", () => {
  const finished = (answerId: string, status: "done" | "stopped") =>
    emit("answer.finished", { answerId, status } as CoreEvents["answer.finished"]);
  const asked = () => useAppStore.getState().settings?.device.gettingStarted.askedOwn;

  beforeEach(() => {
    useAppStore.setState({
      examples: {
        group: "credit",
        available: true,
        mindId: "m",
        linkedFolderId: "f",
        answerId: "example",
        more: [],
      } satisfies CoreEvents["examples.changed"],
      otherExamples: [],
      settings: {
        device: {
          gettingStarted: {
            started: true,
            hidden: false,
            citationChecked: false,
            mistakeSeen: false,
            indexed: false,
            askedOwn: false,
            askedReady: false,
          },
        },
      } as unknown as NonNullable<ReturnType<typeof useAppStore.getState>["settings"]>,
    });
  });

  test("it ticks once an Answer to the User's own Question arrives, not when it fails, is stopped or is the example's", () => {
    emit("answer.failed", { answerId: "own" } as CoreEvents["answer.failed"]);
    finished("own", "stopped");
    finished("example", "done");
    expect(asked()).toBe(false);

    finished("own", "done");
    expect(asked()).toBe(true);
  });

  test("a later failed Answer doesn't take the tick back", () => {
    finished("own", "done");
    emit("answer.failed", { answerId: "again" } as CoreEvents["answer.failed"]);
    expect(asked()).toBe(true);
  });

  test("the first own Answer is recorded even when this device has no first-run checklist", () => {
    const state = useAppStore.getState();
    const settings = state.settings;
    if (!settings) throw new Error("Settings have not loaded.");
    useAppStore.setState({
      settings: {
        ...settings,
        device: {
          ...settings.device,
          gettingStarted: { ...settings.device.gettingStarted, started: false },
        },
      },
    });
    finished("example", "done");
    expect(asked()).toBe(false);
    finished("own", "done");
    expect(asked()).toBe(true);
  });

  // protects=asking the User's own AI by the link ends the first open, a request the Note's conversation sends again included, as each keeps a request the core tells of (#3791); fails_when=a request kept for the User's AI leaves the first open showing
  test("a request kept for the User's own AI ticks it, as one sent again by the link is", () => {
    emit("agents.request", {
      id: "request",
      pairingId: "pairing",
      mindId: "note",
      sentences: [],
      createdAt: "2026-11-26T00:00:00.000Z",
      readAt: null,
    });
    expect(asked()).toBe(true);
  });
});

describe("a batch of Documents being added (#1329)", () => {
  const batch = (over: Partial<DocumentBatch>): DocumentBatch => ({
    id: "b",
    groupId: null,
    linkedFolderId: null,
    documentIds: [],
    adding: true,
    read: 0,
    ...over,
  });

  test("the sidebar's tree holds the rows it had until the batch lands", () => {
    emit("documents.batch", batch({ id: "b1", documentIds: ["new-1"] }));
    expect(useAppStore.getState().heldDocuments).toEqual(["a", "b", "c"]);
    // One arriving meanwhile is in the store, and still held out of the tree's list.
    emit("document.status", doc("new-1", 1));
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().heldDocuments).toEqual(["a", "b", "c"]);
    emit("documents.batch", batch({ id: "b1", documentIds: ["new-1"], adding: false }));
    expect(useAppStore.getState().heldDocuments).toBeNull();
  });

  test("its last statuses are in the store when it lands, so no row arrives after the rest", () => {
    emit("documents.batch", batch({ id: "b1", documentIds: ["new-1"] }));
    emit("document.status", doc("new-1", 1));
    expect(useAppStore.getState().documents.some((each) => each.id === "new-1")).toBe(false);
    emit("documents.batch", batch({ id: "b1", documentIds: ["new-1"], adding: false }));
    expect(useAppStore.getState().documents[0]?.name).toBe("new-1 v1");
  });

  test("a second batch does not take a new hold, so the first's rows stay held", () => {
    emit("documents.batch", batch({ id: "b1", documentIds: ["one"] }));
    // A Document arriving between the batches is in the store; a new hold would take it in.
    emit("document.status", doc("one", 1));
    vi.advanceTimersByTime(100);
    emit("documents.batch", batch({ id: "b2", documentIds: ["two"] }));
    expect(useAppStore.getState().heldDocuments).toEqual(["a", "b", "c"]);
    emit("documents.batch", batch({ id: "b2", documentIds: ["two"], adding: false }));
    emit("documents.batch", batch({ id: "b1", documentIds: ["one"], adding: false }));
    expect(useAppStore.getState().heldDocuments).toBeNull();
  });

  test("a batch after the last one landed holds what the tree has by then", () => {
    emit("documents.batch", batch({ id: "b1", documentIds: ["one"] }));
    emit("documents.batch", batch({ id: "b1", documentIds: ["one"], adding: false }));
    expect(useAppStore.getState().heldDocuments).toBeNull();
    emit("document.status", doc("one", 1));
    vi.advanceTimersByTime(100);
    emit("documents.batch", batch({ id: "b2", documentIds: ["two"] }));
    expect(useAppStore.getState().heldDocuments).toEqual(["one", "a", "b", "c"]);
    emit("documents.batch", batch({ id: "b2", documentIds: ["two"], adding: false }));
    expect(useAppStore.getState().heldDocuments).toBeNull();
  });

  test("a Linked folder's first scan never holds the tree, even while it adds", () => {
    emit(
      "documents.batch",
      batch({ id: "scan", linkedFolderId: "folder", documentIds: ["found"] }),
    );
    expect(useAppStore.getState().heldDocuments).toBeNull();
    emit("document.status", doc("found", 1));
    vi.advanceTimersByTime(100);
    expect(useAppStore.getState().heldDocuments).toBeNull();
    emit(
      "documents.batch",
      batch({ id: "scan", linkedFolderId: "folder", documentIds: ["found"], adding: false }),
    );
    expect(useAppStore.getState().heldDocuments).toBeNull();
  });
});

describe("the Folder the Library shows (#2529)", () => {
  test("is the one it opened on, and goes when the whole Library or another section opens", async () => {
    method("changeLayout").mockResolvedValue({ groups: [], focusedGroupId: null });
    method("getLibrary").mockResolvedValue(snapshot([]));
    await useAppStore.getState().refreshLibrary();

    useAppStore.getState().openLibrary("g");
    expect(useAppStore.getState().libraryFolderId).toBe("g");

    useAppStore.getState().openLibrary("all");
    expect(useAppStore.getState().libraryFolderId).toBeNull();

    useAppStore.getState().openLibrary("g");
    expect(useAppStore.getState().libraryFolderId).toBe("g");

    method("getLibrary").mockResolvedValue({ ...snapshot([]), groups: [] });
    await useAppStore.getState().refreshLibrary();
    expect(useAppStore.getState().libraryFolderId).toBeNull();
  });
});

describe("who's who in a Transcript (#138)", () => {
  let useUndo: typeof import("../../src/renderer/src/undo").useUndo;
  const transcript = { ...doc("t"), kind: "transcript", speakers: null } as Document;
  const dana = { labels: { "Speaker 1": "Dana" }, lines: {} };
  const shownNow = () =>
    useAppStore.getState().documents.find((each) => each.id === "t")?.speakers ?? null;
  const top = () => useUndo.getState().done.at(-1);

  beforeAll(async () => {
    ({ useUndo } = await import("../../src/renderer/src/undo"));
  });

  beforeEach(() => {
    useUndo.setState({ done: [], undone: [], line: null });
    useAppStore.setState({ documents: [transcript] });
  });

  // protects=a name shows the moment it is chosen, before the core answers, and is one step of Undo whose line says who in English and Chinese, which Undo and Redo set back and again through the core; fails_when=the name waits for the core, Undo leaves it, or the line names someone else; no_claim=the menu's own keys, which the window spec covers.
  test("a name shows at once, and one Undo sets it back, Redo again", async () => {
    let answer: (document: Document) => void = () => undefined;
    method("setTranscriptSpeakers").mockImplementation(
      () =>
        new Promise<Document>((resolve) => {
          answer = resolve;
        }),
    );
    const choosing = useAppStore
      .getState()
      .setTranscriptSpeakers("t", dana, (t, cut) =>
        t("transcript.speaker.allSet", { name: cut("Dana") }),
      );
    expect(shownNow()).toEqual(dana);
    answer({ ...transcript, speakers: dana });
    await choosing;
    expect(said(top())).toBe("Dana speaks every line by this speaker");
    expect(undoLines((key, params) => translate("zh-CN", key, params)).said(top())).toBe(
      "这位发言人的每一行都已改为 Dana 说的",
    );
    expect(named(top())).toBe("Change who speaks");

    method("setTranscriptSpeakers").mockResolvedValue(transcript);
    await useUndo.getState().undo();
    expect(method("setTranscriptSpeakers")).toHaveBeenLastCalledWith({
      documentId: "t",
      speakers: { labels: {}, lines: {} },
    });
    expect(shownNow()).toBeNull();
    method("setTranscriptSpeakers").mockResolvedValue({ ...transcript, speakers: dana });
    await useUndo.getState().redo();
    expect(method("setTranscriptSpeakers")).toHaveBeenLastCalledWith({
      documentId: "t",
      speakers: dana,
    });
    expect(shownNow()).toEqual(dana);
  });

  // protects=a name the notes couldn't take is kept for the Transcript to say, by a choice, an Undo or Try again alike, and goes once they take it; the Document itself never holds it (#5036); fails_when=the Transcript says nothing, or goes on saying it once the notes have the name
  test("a name the notes couldn't take is said until they take it", async () => {
    const { saveSpeakers, useNotesUnnamed } = await import(
      "../../src/renderer/src/speakersInNotes"
    );
    const answer = (notesUnnamed?: true) =>
      method("setTranscriptSpeakers").mockResolvedValue({
        ...transcript,
        speakers: dana,
        ...(notesUnnamed && { notesUnnamed }),
      });
    answer(true);
    await useAppStore
      .getState()
      .setTranscriptSpeakers("t", dana, (t) => t("transcript.speaker.change"));
    expect(useNotesUnnamed.getState()).toEqual({ t: true });
    expect(useAppStore.getState().documents[0]).toEqual({ ...transcript, speakers: dana });
    answer();
    await saveSpeakers({ documentId: "t", speakers: dana });
    expect(useNotesUnnamed.getState()).toEqual({});
  });

  // protects=a split and who speaks its rest are one step: one Undo sets the line back whole, Redo makes both again, and the Edit menu names it "Split the line"; a choice once something else was done is a step of its own; fails_when=the rest's Speaker is a second step, Undo leaves the split, Redo loses the Speaker, or a late choice amends an older step; no_claim=the menu that asks, which the window spec covers.
  test("a split and who speaks the rest are one Undo step", async () => {
    const split = {
      labels: {},
      lines: { "4100 Speaker 1": "Speaker 1" },
      splits: { "2000 Speaker 1": { text: "We sign. No.", parts: [{ at: 9, ms: 4100 }] } },
    };
    const told = {
      ...split,
      labels: { "Speaker 3": "Sam" },
      lines: { "4100 Speaker 1": "Speaker 3" },
    };
    // As the core keeps it: who's who with nothing in it is none.
    method("setTranscriptSpeakers").mockImplementation(async (input) => {
      const { speakers } = input as { speakers: NonNullable<Document["speakers"]> };
      return { ...transcript, speakers: Object.keys(speakers.lines).length > 0 ? speakers : null };
    });
    const step = await useAppStore.getState().setTranscriptSpeakers(
      "t",
      split,
      (t) => t("transcript.split.done"),
      (t) => t("undo.name.splitLine"),
    );
    expect(step).not.toBeNull();
    await step?.amend(told);
    expect(shownNow()).toEqual(told);
    expect(useUndo.getState().done).toHaveLength(1);
    expect(said(top())).toBe("Split the line");
    expect(named(top())).toBe("Split the line");
    await useUndo.getState().undo();
    expect(method("setTranscriptSpeakers")).toHaveBeenLastCalledWith({
      documentId: "t",
      speakers: { labels: {}, lines: {} },
    });
    expect(shownNow()).toBeNull();
    await useUndo.getState().redo();
    expect(shownNow()).toEqual(told);

    // Once another change is the last step, a choice for an older split is a step of its own.
    const again = await useAppStore.getState().setTranscriptSpeakers(
      "t",
      split,
      (t) => t("transcript.split.done"),
      (t) => t("undo.name.splitLine"),
    );
    await useAppStore
      .getState()
      .setTranscriptSpeakers("t", dana, (t) => t("transcript.speaker.change"));
    await again?.amend(told);
    expect(useUndo.getState().done).toHaveLength(4);
    expect(shownNow()).toEqual(told);
  });

  test("one Undo brings back an unsplit line with its original speaker after a punctuation-snapped split", async () => {
    const cue = {
      startMs: 0,
      endMs: 8000,
      text: "We can book the conference room near the station. Everyone gets there on time.",
      speaker: "Speaker ?",
    };
    const fileLine = { ...cue, label: "Speaker ?" };
    const snapped = speakerLabels(
      [cue],
      [
        { startMs: 0, endMs: 5000, voice: 0 },
        { startMs: 5000, endMs: 8000, voice: 1 },
      ],
      false,
    );
    if (!snapped) throw new Error("Expected punctuation-snapped split");
    method("setTranscriptSpeakers").mockImplementation(async (input) => {
      const { speakers } = input as { speakers: NonNullable<Document["speakers"]> };
      const hasEntries =
        Object.keys(speakers.labels).length > 0 ||
        Object.keys(speakers.lines).length > 0 ||
        Object.keys(speakers.splits ?? {}).length > 0;
      return { ...transcript, speakers: hasEntries ? speakers : null };
    });

    await useAppStore.getState().setTranscriptSpeakers(
      "t",
      snapped,
      (t) => t("transcript.split.done"),
      (t) => t("undo.name.splitLine"),
    );
    expect(
      partsOf(shownNow(), fileLine).map((part) => [
        part.text,
        speakerOf(shownNow(), part.startMs, part.label),
      ]),
    ).toEqual([
      ["We can book the conference room near the station.", "Speaker 1"],
      ["Everyone gets there on time.", "Speaker 2"],
    ]);

    await useUndo.getState().undo();
    expect(partsOf(shownNow(), fileLine)).toHaveLength(1);
    expect(partsOf(shownNow(), fileLine)[0]?.text).toBe(cue.text);
    expect(speakerOf(shownNow(), cue.startMs, cue.speaker)).toBe("Speaker ?");
  });

  // protects=a name the core refuses goes from the screen again, says why, and leaves no step to undo; fails_when=the refused name stays shown, or Undo offers to take back what never happened; no_claim=the wording of the core's refusal.
  test("a name the core refuses goes again, with the reason, and no step to undo", async () => {
    method("setTranscriptSpeakers").mockRejectedValue(new Error("The disk is full."));
    await useAppStore
      .getState()
      .setTranscriptSpeakers("t", dana, (t) => t("transcript.speaker.change"));
    expect(shownNow()).toBeNull();
    expect(useUndo.getState().done).toEqual([]);
    const { useNotices } = await import("../../src/renderer/src/notices");
    expect(useNotices.getState().errors.length).toBeGreaterThan(0);
    for (const notice of useNotices.getState().errors)
      useNotices.getState().dismissError(notice.id);
  });
});
