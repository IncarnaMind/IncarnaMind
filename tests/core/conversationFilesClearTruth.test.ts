import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ConversationFilesAdapter,
  UnverifiedConversationFolderError,
} from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";

// What each way of clearing a conversation's copies does with each kind of folder, and what it
// tells the User is left (#4392). Clear one and Clear all are asked for by the User and say what
// is left; the idle sweep and the removal at start run in the background and never throw to them.

const KEY = "conv-truth";
const REPORT = "Report body\n";
const USER_TEXT = "The User's own notes\n";
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Column = "Clear one" | "Clear all" | "idle sweep" | "removal at start";
const COLUMNS: readonly Column[] = ["Clear one", "Clear all", "idle sweep", "removal at start"];
const asked = (column: Column) => column === "Clear one" || column === "Clear all";

async function place(prefix: string) {
  const base = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(base);
  const root = join(base, "conversations");
  const stateFile = join(base, "state.json");
  await mkdir(root, { recursive: true });
  const open = (at = root): ConversationFilesAdapter =>
    createConversationFilesStore({
      folderOf: (key) => join(at, key),
      conversationsRoot: () => at,
      stateFile,
    });
  return { base, root, stateFile, open };
}

async function layOut(store: ConversationFilesAdapter) {
  await store.sync(
    KEY,
    [{ relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT }],
    `${CONVERSATION_INDEX_HEADER}\n- ${CONVERSATION_LIBRARY_DIR}/Docs/Report.txt\n`,
    undefined,
    1_000,
  );
}

/** Runs one clear the way `column` does and returns what it told, or null. */
async function run(
  column: Column,
  open: () => ConversationFilesAdapter,
  store: ConversationFilesAdapter,
): Promise<unknown> {
  const told = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error: unknown) => error,
    );
  if (column === "Clear one") return told(store.clear(KEY));
  if (column === "Clear all") return told(store.clearAll());
  if (column === "idle sweep") {
    await store.evict?.({ nowMs: 10_000_000, idleMs: 1 });
    return null;
  }
  // After a restart only recorded conversations are cleared, each through clear (#4467); the core
  // logs what that clear answers and tells the User nothing (removeTypedOnlyAtStart).
  const restarted = open();
  if (((await restarted.recorded?.()) ?? []).includes(KEY)) await told(restarted.clear(KEY));
  return null;
}

describe("Clear truth: each clear says what is left and where (#4392)", () => {
  it("a folder in the app's record goes whole, a file added to its library with it, on every path", async () => {
    // The index's header tells the User the folder is replaced as a whole, and what is added
    // there is mostly the program's own copy of a Document's text.
    for (const column of COLUMNS) {
      for (const added of [false, true]) {
        const { root, open } = await place("im-truth-recorded-");
        const store = open();
        await layOut(store);
        const library = join(root, KEY, CONVERSATION_LIBRARY_DIR);
        if (added) await writeFile(join(library, "my-notes.txt"), USER_TEXT, "utf8");
        expect(await run(column, open, store)).toBeNull();
        expect(existsSync(library)).toBe(false);
        expect(existsSync(join(root, KEY, MANIFEST_FILE))).toBe(false);
      }
    }
  });

  for (const column of COLUMNS) {
    it(`restored with a User file added: ${column} leaves it, removes our copies, and has nothing to say`, async () => {
      const { root, stateFile, open } = await place("im-truth-restored-");
      await layOut(open());
      // Restored from a backup into a new data folder: the copies are on disk, unrecorded.
      await rm(stateFile, { force: true });
      const store = open();
      const folder = join(root, KEY);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      const userFile = join(library, "my-notes.txt");
      await writeFile(userFile, USER_TEXT, "utf8");

      for (let press = 1; press <= 3; press += 1) {
        expect(await run(column, open, store), `press ${press}`).toBeNull();
      }
      expect(await readFile(userFile, "utf8")).toBe(USER_TEXT);
      // At start only recorded conversations are cleared, so an unrecorded copy waits for the others.
      const cleared = column !== "removal at start";
      expect(existsSync(join(library, "Docs/Report.txt"))).toBe(!cleared);
      expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(!cleared);
      expect(existsSync(join(folder, MANIFEST_FILE))).toBe(!cleared);
    });

    it(`not shown to be ours: ${column} touches nothing, and each press says where`, async () => {
      const { root, open } = await place("im-truth-not-ours-");
      const store = open();
      const folder = join(root, KEY);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await mkdir(library, { recursive: true });
      const index = `${CONVERSATION_INDEX_HEADER}\n- ${CONVERSATION_LIBRARY_DIR}/mine.txt\n`;
      await writeFile(join(library, CONVERSATION_INDEX_FILE), index, "utf8");
      await writeFile(join(library, "mine.txt"), USER_TEXT, "utf8");

      for (let press = 1; press <= 3; press += 1) {
        const told = await run(column, open, store);
        if (asked(column)) {
          expect(told, `press ${press}`).toBeInstanceOf(UnverifiedConversationFolderError);
          expect(told).toMatchObject({ folderPath: folder });
        } else {
          expect(told).toBeNull();
        }
      }
      expect(await readFile(join(library, "mine.txt"), "utf8")).toBe(USER_TEXT);
      expect(await readFile(join(library, CONVERSATION_INDEX_FILE), "utf8")).toBe(index);
    });

    it(`shown ours by its manifest alone, a copy left: ${column} says where on each press`, async () => {
      const { root, stateFile, open } = await place("im-truth-manifest-only-");
      await layOut(open());
      await rm(stateFile, { force: true });
      const folder = join(root, KEY);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await rm(join(library, CONVERSATION_INDEX_FILE));
      await writeFile(join(library, "my-notes.txt"), USER_TEXT, "utf8");
      const store = open();

      for (let press = 1; press <= 3; press += 1) {
        const told = await run(column, open, store);
        if (asked(column)) {
          expect(told, `press ${press}`).toBeInstanceOf(UnverifiedConversationFolderError);
          expect(told).toMatchObject({ folderPath: folder });
        } else {
          expect(told).toBeNull();
        }
      }
      expect(await readFile(join(library, "Docs/Report.txt"), "utf8")).toBe(REPORT);
      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(USER_TEXT);
    });

    it(`a recorded library beside one shown ours by its manifest only: ${column} removes the first and says where on each press`, async () => {
      const { root, stateFile, open } = await place("im-truth-mixed-restore-");
      await layOut(open());
      const olderState = await readFile(stateFile, "utf8");
      const folder = join(root, KEY);
      // Laid out again with the record and manifest gone: the store leaves library/ alone and
      // lays out a second library with a manifest of its own.
      await rm(stateFile, { force: true });
      await rm(join(folder, MANIFEST_FILE));
      await layOut(open());
      const second = join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR);
      expect(existsSync(join(second, "Docs/Report.txt"))).toBe(true);
      await rm(join(second, CONVERSATION_INDEX_FILE));
      await writeFile(join(second, "my-notes.txt"), USER_TEXT, "utf8");
      // An older backup of the app's data brings back the record of library/.
      await writeFile(stateFile, olderState, "utf8");
      const store = open();

      for (let press = 1; press <= 3; press += 1) {
        const told = await run(column, open, store);
        if (asked(column)) {
          expect(told, `press ${press}`).toBeInstanceOf(UnverifiedConversationFolderError);
          expect(told).toMatchObject({ folderPath: folder });
        } else {
          expect(told).toBeNull();
        }
      }
      expect(existsSync(join(folder, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(await readFile(join(second, "Docs/Report.txt"), "utf8")).toBe(REPORT);
      expect(await readFile(join(second, "my-notes.txt"), "utf8")).toBe(USER_TEXT);
      expect(existsSync(join(folder, MANIFEST_FILE))).toBe(true);

      // The User removes that library by hand: the next asked clear takes its manifest, says ok.
      if (!asked(column)) return;
      await rm(second, { recursive: true });
      expect(await run(column, open, store)).toBeNull();
      expect(existsSync(join(folder, MANIFEST_FILE))).toBe(false);
    });

    it(`only our index left, no copy: ${column} says where on each press`, async () => {
      // The index lists the titles of the User's Documents, so it is not gone either.
      const { root, open } = await place("im-truth-index-only-");
      const store = open();
      const folder = join(root, KEY);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await mkdir(library, { recursive: true });
      const index = `${CONVERSATION_INDEX_HEADER}\n- ${CONVERSATION_LIBRARY_DIR}/Docs/Report.txt\n`;
      await writeFile(join(library, CONVERSATION_INDEX_FILE), index, "utf8");

      for (let press = 1; press <= 3; press += 1) {
        const told = await run(column, open, store);
        if (asked(column)) {
          expect(told, `press ${press}`).toBeInstanceOf(UnverifiedConversationFolderError);
          expect(told).toMatchObject({ folderPath: folder });
        } else {
          expect(told).toBeNull();
        }
      }
      expect(await readFile(join(library, CONVERSATION_INDEX_FILE), "utf8")).toBe(index);
    });

    it(`neither manifest nor our index header: ${column} touches nothing and names nothing`, async () => {
      const { root, open } = await place("im-truth-unknown-");
      const store = open();
      const library = join(root, KEY, CONVERSATION_LIBRARY_DIR);
      await mkdir(library, { recursive: true });
      await writeFile(join(library, CONVERSATION_INDEX_FILE), "My own index\n", "utf8");
      await writeFile(join(library, "mine.txt"), USER_TEXT, "utf8");

      for (let press = 1; press <= 3; press += 1) {
        expect(await run(column, open, store), `press ${press}`).toBeNull();
      }
      expect(await readFile(join(library, "mine.txt"), "utf8")).toBe(USER_TEXT);
    });
  }
});
