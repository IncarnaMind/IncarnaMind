import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { type LibraryWindow, openLibraryWindows } from "../helpers/libraryWindows";

const both = await openLibraryWindows(2);
const { quiet, shown, held } = both;
const [here, other] = both.windows as [LibraryWindow, LibraryWindow];
let core: Core;

/** Every window shows what the core holds, once nothing waits. */
async function agrees() {
  await quiet();
  const library = await held();
  expect(shown(here)).toEqual(library);
  expect(shown(other)).toEqual(library);
  return library;
}

const app = (window = here) => window.store.getState();
const undo = (window = here) => window.undo.getState().undo();
const redo = (window = here) => window.undo.getState().redo();
const note = async (title: string, folderId: string | null = null) =>
  (await core.createMind({ title, folderId })).id;
const folder = async (name: string, parentId: string | null = null) =>
  (await core.createLibraryGroup({ name, description: "", parentId })).id;
/** Until the window's calls have gone out, to wait where they are held. */
const sent = () => new Promise((resolve) => setTimeout(resolve, 5));

async function start(documents = 0) {
  const names = Array.from({ length: documents }, (_, at) => `Doc${at}.md`);
  const from = await createTempDataFolder();
  for (const name of names) await writeFile(join(from, name), `# ${name}\n\nText of ${name}`);
  core = startCore(await createTempDataFolder());
  if (documents > 0) await core.addDocuments(names.map((name) => join(from, name)));
  await both.show(core);
  return (await core.listDocuments()).map((each) => each.id);
}

afterEach(async () => {
  for (const window of both.windows) {
    window.letGo();
    window.refuseNothing();
  }
  await quiet();
});

/** Presses Undo while the core holds the call; `refused`: the core then refuses the change itself. */
async function undoWhileWaiting(
  method: string,
  change: () => Promise<unknown>,
  refused: boolean,
): Promise<void> {
  const before = await agrees();
  const answer = here.hold(method);
  const changing = change();
  await sent();
  expect(shown(here)).not.toEqual(before);
  const undoing = undo();
  await sent();
  expect(shown(here)).toEqual(before);
  if (refused) here.refuse(method);
  answer();
  await Promise.all([changing, undoing]);
  expect(await agrees()).toEqual(before);
  expect(here.undo.getState().line?.problem).toBeUndefined();
}

describe.each([false, true])("Undo pressed while a change waits (refused: %s)", (refused) => {
  let documentIds: string[];
  let noteId: string;
  let otherNoteId: string;
  let archive: string;
  let inner: string;
  beforeEach(async () => {
    documentIds = await start(2);
    archive = await folder("Archive");
    inner = await folder("Inner", archive);
    noteId = await note("Harbour");
    otherNoteId = await note("Berths", inner);
    await core.moveToFolder({ documentIds: documentIds.slice(0, 1), folderId: inner });
    await both.read();
  });

  it("renames a Note, a Document and a Folder back", async () => {
    await undoWhileWaiting("renameMind", () => app().renameMind(noteId, "Port"), refused);
    await undoWhileWaiting(
      "renameDocument",
      () => app().renameDocument(documentIds[0] ?? "", "Port log"),
      refused,
    );
    await undoWhileWaiting("updateLibraryGroup", () => app().renameFolder(archive, "Old"), refused);
  });

  it("moves a Note, a Document, several at once and a Folder back", async () => {
    const move = (mindIds: string[], ids: string[], to: string | null) => () =>
      app().moveToFolder({ mindIds, documentIds: ids }, to);
    await undoWhileWaiting("moveToFolder", move([noteId], [], archive), refused);
    await undoWhileWaiting("moveToFolder", move([], documentIds.slice(0, 1), archive), refused);
    await undoWhileWaiting(
      "moveToFolder",
      move([noteId, otherNoteId], documentIds, archive),
      refused,
    );
    await undoWhileWaiting("moveLibraryGroups", () => app().moveFolders([inner], null), refused);
  });

  it("brings a deleted Note, Documents and a Folder back", async () => {
    await undoWhileWaiting("deleteMind", () => app().deleteMind(otherNoteId), refused);
    await undoWhileWaiting("deleteDocuments", () => app().deleteDocuments(documentIds), refused);
    await undoWhileWaiting("deleteLibraryGroup", () => app().deleteFolder(archive), refused);
  });

  it("deletes a restored Note, Document and Folder again", async () => {
    await core.deleteMind(noteId);
    await core.deleteDocuments(documentIds.slice(0, 1));
    await core.deleteLibraryGroup(archive);
    await both.read();
    for (const kind of ["mind", "document", "folder"]) {
      const items = here.deleted.useDeleted.getState().items ?? [];
      const item = items.filter((each) => each.kind === kind).slice(0, 1);
      const before = await agrees();
      const answer = here.hold("restore");
      const restoring = here.deleted.restoreItems(item);
      await sent();
      const undoing = undo();
      await sent();
      if (refused) here.refuse("restore");
      answer();
      await Promise.all([restoring, undoing]);
      expect(await agrees()).toEqual(before);
    }
  });
});

describe("a change the core refuses", () => {
  it("leaves the name the core holds after two refused renames, and Undo goes back to it", async () => {
    const [documentId = ""] = await start(1);
    await folder("Taken");
    await folder("Taken too");
    const noteId = await note("A");
    const folderId = await folder("F");
    await both.read();
    const before = await agrees();
    here.refuse("renameMind", 2);
    here.refuse("renameDocument", 2);
    const answers = ["renameMind", "renameDocument", "updateLibraryGroup"].map(here.hold);
    const renames = [
      app().renameMind(noteId, "B"),
      app().renameMind(noteId, "C"),
      app().renameDocument(documentId, "B"),
      app().renameDocument(documentId, "C"),
      app().renameFolder(folderId, "Taken"),
      app().renameFolder(folderId, "Taken too"),
    ];
    await sent();
    for (const answer of answers) answer();
    await Promise.all(renames);
    expect(await agrees()).toEqual(before);

    const answer = here.hold("updateLibraryGroup");
    const two = [app().renameFolder(folderId, "Taken"), app().renameFolder(folderId, "G")];
    await sent();
    answer();
    await Promise.all(two);
    expect((await agrees()).folders).toEqual(["G", "Taken", "Taken too"]);
    await undo();
    expect(await agrees()).toEqual(before);
  });

  it("keeps the second of two moves, and Undo goes back to before the first", async () => {
    await start();
    const [first, second] = [await folder("First"), await folder("Second")];
    const [noteId, inner] = [await note("A"), await folder("Inner")];
    await both.read();
    const before = await agrees();
    here.refuse("moveToFolder");
    here.refuse("moveLibraryGroups");
    const answers = ["moveToFolder", "moveLibraryGroups"].map(here.hold);
    const moves = [
      app().moveToFolder({ mindIds: [noteId] }, first),
      app().moveToFolder({ mindIds: [noteId] }, second),
      app().moveFolders([inner], first),
      app().moveFolders([inner], second),
    ];
    await sent();
    for (const answer of answers) answer();
    await Promise.all(moves);
    const after = await agrees();
    expect(after.notes).toEqual(["A in Second"]);
    expect(after.folders).toContain("Inner in Second");
    await undo();
    await undo();
    expect(await agrees()).toEqual(before);
  });

  it("brings back nothing another window deleted meanwhile", async () => {
    const [documentId = ""] = await start(2);
    const noteId = await note("A");
    await both.read();
    const answers = ["deleteMind", "deleteDocuments"].map(here.hold);
    const deletes = [app().deleteMind(noteId), app().deleteDocuments([documentId])];
    await sent();
    await app(other).deleteMind(noteId);
    await app(other).deleteDocuments([documentId]);
    for (const answer of answers) answer();
    await Promise.all(deletes);
    expect((await agrees()).notes).toEqual([]);
  });

  it("keeps the name another window gave meanwhile", async () => {
    await start();
    const noteId = await note("A");
    await both.read();
    here.refuse("renameMind");
    const answer = here.hold("renameMind");
    const renaming = app().renameMind(noteId, "B");
    await sent();
    await app(other).renameMind(noteId, "Z");
    answer();
    await renaming;
    expect((await agrees()).notes).toEqual(["Z"]);
    expect(here.problems.getState().problems).toHaveLength(1);
  });

  it("reads the Library again once, after the refusal only", async () => {
    await start();
    const noteId = await note("A");
    await both.read();
    const reads = () => here.calls("listDocuments") + here.calls("listMinds");
    const before = reads();
    await app().renameMind(noteId, "B");
    await undo();
    await redo();
    await quiet();
    expect(reads()).toBe(before);
    here.refuse("renameMind");
    await app().renameMind(noteId, "C");
    expect((await agrees()).notes).toEqual(["B"]);
    expect(reads()).toBe(before + 2);
  });

  it("puts the window right when an Undo and a Redo are refused", async () => {
    await start();
    const noteId = await note("A");
    const folderId = await folder("F");
    await both.read();
    await app().moveToFolder({ mindIds: [noteId] }, folderId);
    here.refuse("moveToFolder");
    await undo();
    expect((await agrees()).notes).toEqual(["A in F"]);
    await app().renameMind(noteId, "B");
    await undo();
    here.refuse("renameMind");
    await redo();
    expect((await agrees()).notes).toEqual(["A in F"]);
  });
});

it("does a move again after an Undo pressed while it waited", async () => {
  await start();
  const folderId = await folder("F");
  const noteId = await note("A");
  await both.read();
  const answer = here.hold("moveToFolder");
  const moving = app().moveToFolder({ mindIds: [noteId] }, folderId);
  await sent();
  const undoing = undo();
  await sent();
  answer();
  await Promise.all([moving, undoing]);
  expect((await agrees()).notes).toEqual(["A"]);
  await redo();
  expect((await agrees()).notes).toEqual(["A in F"]);
});

it("brings a Note back under its own name when it was deleted while a refused rename waited", async () => {
  await start();
  const noteId = await note("A");
  await both.read();
  here.refuse("renameMind");
  const answer = here.hold("renameMind");
  const renaming = app().renameMind(noteId, "B");
  await sent();
  const deleting = app().deleteMind(noteId);
  await sent();
  answer();
  await Promise.all([renaming, deleting]);
  expect((await agrees()).notes).toEqual([]);
  await undo();
  expect((await agrees()).notes).toEqual(["A"]);
});

it("shows a name with spaces and line breaks as the core keeps it", async () => {
  const [documentId = ""] = await start(1);
  const noteId = await note("A");
  const folderId = await folder("F");
  await both.read();
  const name = "  Two \n  words  ";
  await app().renameMind(noteId, name);
  await app().renameDocument(documentId, name);
  await app().renameFolder(folderId, name);
  await agrees();
});

it("takes the Folders inside a deleted Folder with it at once, and brings them back", async () => {
  const [documentId = ""] = await start(1);
  const outer = await folder("Outer");
  const inner = await folder("Inner", outer);
  const noteId = await note("A");
  await core.moveToFolder({ mindIds: [noteId], documentIds: [documentId], folderId: inner });
  await both.read();
  const before = await agrees();
  const answer = here.hold("deleteLibraryGroup");
  const deleting = app().deleteFolder(outer);
  await sent();
  expect(shown(here)).toMatchObject({ folders: [], notes: ["A"], documents: ["Doc0"] });
  answer();
  await deleting;
  expect((await agrees()).folders).toEqual([]);
  await undo();
  expect(await agrees()).toEqual(before);
  await redo();
  expect((await agrees()).folders).toEqual([]);
  await undo();
  here.refuse("deleteLibraryGroup");
  await app().deleteFolder(outer);
  expect(await agrees()).toEqual(before);
});

it("leaves a Document where another window moved it since, when the first move is undone", async () => {
  const [documentId = ""] = await start(1);
  const [first, second] = [await folder("First"), await folder("Second")];
  await both.read();
  await app().moveToFolder({ documentIds: [documentId] }, first);
  await quiet();
  await app(other).moveToFolder({ documentIds: [documentId] }, second);
  await quiet();
  await undo();
  expect((await agrees()).documents).toEqual(["Doc0 in Second"]);
});

it("keeps a pending Note move in its latest Folder when an earlier mixed move replays on Library refresh", async () => {
  const [documentId = ""] = await start(1);
  const [folderA, folderB] = [await folder("Folder A"), await folder("Folder B")];
  const noteId = await note("N");
  await both.read();
  const answer = here.hold("moveToFolder");
  const firstMove = app().moveToFolder({ mindIds: [noteId], documentIds: [documentId] }, folderA);
  await sent();
  const secondMove = app().moveToFolder({ mindIds: [noteId] }, folderB);
  await sent();
  await app().refreshLibrary();
  expect(shown(here)).toMatchObject({
    notes: ["N in Folder B"],
    documents: ["Doc0 in Folder A"],
  });
  answer();
  await Promise.all([firstMove, secondMove]);
  await quiet();
  expect(await agrees()).toMatchObject({
    notes: ["N in Folder B"],
    documents: ["Doc0 in Folder A"],
  });
});

it("takes a new Folder away when Undo is pressed while its name waits", async () => {
  await start();
  await both.read();
  for (const refused of [false, true]) {
    const id = await app().createFolder({});
    const answer = here.hold("updateLibraryGroup");
    const naming = app().nameNewFolder(id ?? "", "Berths");
    await sent();
    const undoing = undo();
    await sent();
    if (refused) here.refuse("updateLibraryGroup");
    answer();
    await Promise.all([naming, undoing]);
    expect((await agrees()).folders).toEqual([]);
    expect(here.undo.getState().done).toEqual([]);
  }
});

const REFUSABLE = [
  "renameMind",
  "renameDocument",
  "updateLibraryGroup",
  "moveToFolder",
  "moveLibraryGroups",
  "deleteMind",
  "deleteDocuments",
  "deleteLibraryGroup",
  "restore",
  "deleteAgain",
  "restoreAssignment",
];
const SEEDS = Array.from({ length: 6 }, (_, at) => (at + 1) * 7919);
const STEPS = 7;

const random = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

/** One everyday step in a window, chosen by `next`. */
function step(window: LibraryWindow, next: () => number, name: string) {
  const pick = <T>(all: readonly T[]) => all[Math.floor(next() * all.length)];
  const state = app(window);
  const [mind, document] = [pick(state.minds), pick(state.documents)];
  const group = pick(state.library?.groups ?? []);
  const to = next() < 0.3 ? null : (pick(state.library?.groups ?? [])?.id ?? null);
  const gone = pick(window.deleted.useDeleted.getState().items ?? []);
  const steps: [string, (() => Promise<unknown>) | undefined][] = [
    [`rename Note ${mind?.title}`, mind && (() => state.renameMind(mind.id, name))],
    [`rename ${document?.name}`, document && (() => state.renameDocument(document.id, name))],
    [`rename Folder ${group?.name}`, group && (() => state.renameFolder(group.id, name))],
    [`move Note ${mind?.title}`, mind && (() => state.moveToFolder({ mindIds: [mind.id] }, to))],
    [
      `move ${document?.name}`,
      document && (() => state.moveToFolder({ documentIds: [document.id] }, to)),
    ],
    [`move Folder ${group?.name}`, group && (() => state.moveFolders([group.id], to))],
    [`delete Note ${mind?.title}`, mind && (() => state.deleteMind(mind.id))],
    [`delete ${document?.name}`, document && (() => state.deleteDocuments([document.id]))],
    [`delete Folder ${group?.name}`, group && (() => state.deleteFolder(group.id))],
    [`restore ${gone?.name}`, gone && (() => window.deleted.restoreItems([gone]))],
    ["undo", () => undo(window)],
    ["undo", () => undo(window)],
    ["redo", () => redo(window)],
  ];
  const [said, run] = pick(steps) ?? ["nothing", undefined];
  return { said: `${window === here ? "here" : "other"}: ${said} (${name})`, run };
}

describe.each([1, 2])("everyday changes at random, made in %i window(s)", (acting) => {
  it.each([
    ["each answered before the next", { quick: false, refusals: false }],
    ["each answered before the next, some refused", { quick: false, refusals: true }],
    ["made before the last is answered", { quick: true, refusals: false }],
    ["made before the last is answered, some refused", { quick: true, refusals: true }],
  ])(
    "%s, end with every window as the core has it",
    async (_name, { quick, refusals }) => {
      const wrong: string[] = [];
      for (const seed of SEEDS) {
        await start(2);
        const outer = await folder("F0");
        await folder("F1", outer);
        await note("N0");
        await note("N1", await folder("F2"));
        await both.read();
        const next = random(seed);
        const said: string[] = [];
        const made: Promise<unknown>[] = [];
        for (let at = 0; at < STEPS; at += 1) {
          const window = acting === 2 && next() < 0.5 ? other : here;
          window.refuseNothing();
          if (refusals && next() < 1 / 4) {
            for (const method of REFUSABLE) window.refuse(method);
            said.push("refused:");
          }
          const { said: what, run } = step(window, next, `x${at}`);
          if (!run) continue;
          said.push(what);
          const change = run();
          made.push(change);
          if (!quick) {
            await change;
            await sent();
          } else if (next() < 0.4) await sent();
        }
        await Promise.all(made);
        await quiet();
        for (const window of both.windows) window.refuseNothing();
        await quiet();
        const library = await held();
        for (const [at, window] of both.windows.entries()) {
          const seen = shown(window);
          if (JSON.stringify(seen) !== JSON.stringify(library))
            wrong.push(
              `seed ${seed}, window ${at}\n${said.join("\n")}\nshows ${JSON.stringify(seen)}\nholds ${JSON.stringify(library)}`,
            );
        }
        await core.close();
      }
      expect(wrong.join("\n\n")).toBe("");
    },
    120_000,
  );
});
