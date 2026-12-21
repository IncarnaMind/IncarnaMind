/**
 * A file the person put in a conversation's folder is never removed, and a copy of ours never stays
 * after it should be gone (#4392): through a layout over a restored library (#4553), an eviction a
 * quit stops, and the record a quit writes for the next start (#4510).
 */
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createFilesClosing } from "../../src/core/agents/conversationFilesWork";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesUnsafeSkip";

const KEY = "conv-theirs";
const REPORT = "Report body\n";
const THEIRS = "The person's own notes\n";
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function place() {
  const base = await mkdtemp(join(tmpdir(), "im-theirs-"));
  tempDirs.push(base);
  const root = join(base, "conversations");
  const stateFile = join(base, "state.json");
  const open = (): ConversationFilesAdapter =>
    createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
  return { root, stateFile, open, folder: join(root, KEY) };
}

async function layOut(store: ConversationFilesAdapter, requestedDir?: string, at = 1_000) {
  await store.sync(
    KEY,
    [{ relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT }],
    `${CONVERSATION_INDEX_HEADER}\n- Docs/Report.txt\n`,
    requestedDir,
    at,
  );
}

describe("the person's files in a conversation's folder (#4392)", () => {
  for (const index of ["kept", "gone", "edited"] as const) {
    it(`a layout over a restored library keeps the file the person added to it, its index ${index}, and a Clear after it tells the truth`, async () => {
      const { stateFile, open, folder } = await place();
      await layOut(open());
      // Restored into a new data folder: no record, only the manifest names the library.
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      const indexPath = join(library, CONVERSATION_INDEX_FILE);
      if (index === "gone") await rm(indexPath);
      if (index === "edited") await writeFile(indexPath, "- my-notes.txt\n", { flag: "a" });
      await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");

      const store = open();
      const target = await store.resolveTarget?.(KEY);
      expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
      await layOut(store, target?.libraryDir, 2_000);

      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
      const laidOut = join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR, "Docs/Report.txt");
      expect(await readFile(laidOut, "utf8")).toBe(REPORT);
      // A copy goes by its manifest and its content, whatever became of the index.
      expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
      expect(existsSync(indexPath)).toBe(index === "edited");

      // The edited index is the person's now, yet still shows our header, so the folder is named.
      const cleared = store.clear(KEY);
      if (index === "edited") await expect(cleared).rejects.toMatchObject({ folderPath: folder });
      else await cleared;
      expect(existsSync(laidOut)).toBe(false);
      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    });
  }

  it("a layout over a restored library the person added to takes our index even when they changed a copy", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await writeFile(join(library, "Docs/Report.txt"), THEIRS, "utf8");
    await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");

    await layOut(open(), undefined, 2_000);
    expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    expect(await readFile(join(library, "Docs/Report.txt"), "utf8")).toBe(THEIRS);
    expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
    const laidOut = join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR, "Docs/Report.txt");
    expect(await readFile(laidOut, "utf8")).toBe(REPORT);
  });

  it.skipIf(process.platform === "win32")(
    "a layout over a restored library stopped by a copy it can't remove yet fails, and the next one removes the rest",
    async () => {
      const { stateFile, open, folder } = await place();
      await open().sync(
        KEY,
        [
          { relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT },
          { relPath: "Notes/Plan.txt", contentKey: "plan", readContent: () => REPORT },
        ],
        `${CONVERSATION_INDEX_HEADER}\n- Docs/Report.txt\n- Notes/Plan.txt\n`,
      );
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");
      await chmod(join(library, "Notes"), 0o555);
      const first = await layOut(open(), undefined, 2_000).then(
        () => "laid out",
        () => "failed",
      );
      await chmod(join(library, "Notes"), 0o755);
      expect(first).toBe("failed");
      expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(true);
      expect(JSON.parse(await readFile(join(folder, MANIFEST_FILE), "utf8")).libraryDir).toBe(
        CONVERSATION_LIBRARY_DIR,
      );

      await layOut(open(), undefined, 3_000);
      expect(existsSync(join(library, "Notes/Plan.txt"))).toBe(false);
      expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
      const laidOut = join(folder, CONVERSATION_LIBRARY_FALLBACK_DIR, "Docs/Report.txt");
      expect(await readFile(laidOut, "utf8")).toBe(REPORT);
    },
  );

  it("a Clear of a restored library leaves a link named like a copy, and a folder that became a link", async () => {
    const { root, stateFile, open, folder } = await place();
    const store = open();
    await store.sync(
      KEY,
      [
        { relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT },
        { relPath: "Notes/Plan.txt", contentKey: "plan", readContent: () => REPORT },
      ],
      `${CONVERSATION_INDEX_HEADER}\n- Docs/Report.txt\n- Notes/Plan.txt\n`,
    );
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    const outside = join(root, "..", "outside");
    await mkdir(join(outside, "Notes"), { recursive: true });
    await writeFile(join(outside, "Report.txt"), REPORT, "utf8");
    await writeFile(join(outside, "Notes", "Plan.txt"), REPORT, "utf8");
    await rm(join(library, "Docs/Report.txt"));
    await symlink(join(outside, "Report.txt"), join(library, "Docs/Report.txt"));
    await rm(join(library, "Notes"), { recursive: true });
    await symlink(join(outside, "Notes"), join(library, "Notes"));
    await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");

    await open().clear(KEY);
    expect(await readFile(join(outside, "Report.txt"), "utf8")).toBe(REPORT);
    expect(await readFile(join(outside, "Notes", "Plan.txt"), "utf8")).toBe(REPORT);
    expect(await readFile(join(library, "Docs/Report.txt"), "utf8")).toBe(REPORT);
    expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
  });

  for (const first of ["layout", "clear"] as const) {
    it(`a restored library that is a link to a folder elsewhere is left alone by a ${first}`, async () => {
      const { root, stateFile, open, folder } = await place();
      await layOut(open());
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      const moved = join(root, "..", "moved-library");
      await rename(library, moved);
      await symlink(moved, library);
      // With the index gone behind the link, the copies are still readable through it.
      if (first === "clear") await rm(join(moved, CONVERSATION_INDEX_FILE));

      if (first === "layout") {
        await layOut(open());
        await open().clear(KEY);
        expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
      } else {
        await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
      }
      expect(await readFile(join(moved, "Docs/Report.txt"), "utf8")).toBe(REPORT);
      expect(existsSync(join(moved, CONVERSATION_INDEX_FILE))).toBe(first === "layout");
    });
  }

  it("a file of the person's where the restored library was stays through a layout and a Clear", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await rm(library, { recursive: true });
    await writeFile(library, THEIRS, "utf8");

    await layOut(open(), undefined, 2_000);
    await open().clear(KEY);
    expect(await readFile(library, "utf8")).toBe(THEIRS);
  });

  it("a Clear of a restored library takes our copies and leaves the person's own folders as they are", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await mkdir(join(library, "Empty"));
    await mkdir(join(library, "Mine"));
    const namedLikeOurs = join(library, "Mine", ".plan.txt.1.2.incarnamind-part");
    await writeFile(namedLikeOurs, THEIRS, "utf8");

    await open().clear(KEY);
    expect(existsSync(join(library, "Docs"))).toBe(false);
    expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
    expect(existsSync(join(library, "Empty"))).toBe(true);
    expect(await readFile(namedLikeOurs, "utf8")).toBe(THEIRS);
  });

  it("a Clear of a restored library leaves a file named like a copy being written for one it doesn't list", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    const theirs = join(library, ".my-notes.txt.1.2.incarnamind-part");
    const ours = join(library, "Docs", ".Report.txt.1.2.incarnamind-part");
    await writeFile(theirs, THEIRS, "utf8");
    await writeFile(ours, REPORT, "utf8");

    await open().clear(KEY);
    expect(await readFile(theirs, "utf8")).toBe(THEIRS);
    expect(existsSync(ours)).toBe(false);
    expect(existsSync(join(library, "Docs"))).toBe(false);
  });

  it("a Clear of a restored library whose manifest names no index takes the copies and names the index it can't show is ours", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");
    const manifestPath = join(folder, MANIFEST_FILE);
    const { index: _index, ...noIndex } = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(manifestPath, JSON.stringify(noIndex), "utf8");

    await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
    expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
    expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(true);
    expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    expect(existsSync(manifestPath)).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "a Clear stopped by a copy it can't remove yet keeps the index, so the next Clear removes the rest",
    async () => {
      const { stateFile, open, folder } = await place();
      await open().sync(
        KEY,
        [
          { relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT },
          { relPath: "Notes/Plan.txt", contentKey: "plan", readContent: () => REPORT },
        ],
        `${CONVERSATION_INDEX_HEADER}\n- Docs/Report.txt\n- Notes/Plan.txt\n`,
      );
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");
      // A folder whose files can't be removed yet, as a file another program holds open is.
      await chmod(join(library, "Notes"), 0o555);
      const first = await open()
        .clear(KEY)
        .then(
          () => null,
          (error: unknown) => error,
        );
      await chmod(join(library, "Notes"), 0o755);
      // Told in plain words with the folder to look in, never as a raw error code.
      expect(first).toMatchObject({ folderPath: folder });
      expect(String(first)).not.toMatch(/EACCES|EPERM/);
      expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(true);
      expect(existsSync(join(library, "Notes/Plan.txt"))).toBe(true);
      // The manifest names what is left, the copy already gone no longer.
      const left = JSON.parse(await readFile(join(folder, MANIFEST_FILE), "utf8"));
      expect(Object.keys(left.files)).toEqual(["Notes/Plan.txt"]);
      expect(left.index).toBeDefined();

      await open().clear(KEY);
      expect(existsSync(join(library, "Notes/Plan.txt"))).toBe(false);
      expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    },
  );

  it("an eviction a quit stops after its record was deleted keeps the record, so the copies go later", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    // The last try the record allows, and nothing but the record shows the copies are ours.
    const saved = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, Record<string, unknown>>;
    };
    const entry = saved.conversations[KEY];
    if (!entry) throw new Error("No record was written");
    entry.unsafeSkipCount = MAX_UNSAFE_RECORD_SKIPS - 1;
    await writeFile(stateFile, JSON.stringify(saved), "utf8");
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await rm(join(library, CONVERSATION_INDEX_FILE));

    const recordGone = () => !readFileSync(stateFile, "utf8").includes(`"${KEY}"`);
    await open().evict?.({ nowMs: 10_000_000, idleMs: 1, isProtected: recordGone });
    expect(existsSync(join(library, "Docs/Report.txt"))).toBe(true);

    await open().evict?.({ nowMs: 10_000_000, idleMs: 1 });
    expect(existsSync(library)).toBe(false);
  });

  it("the record a quit writes for a conversation with none never takes the person's file", async () => {
    const { stateFile, open, folder } = await place();
    await layOut(open());
    await rm(stateFile);
    const library = join(folder, CONVERSATION_LIBRARY_DIR);
    await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");

    // Known to the store, its layout still running when the quit's limit ends.
    const store = open();
    await store.resolveTarget?.(KEY);
    const closing = createFilesClosing(store);
    void closing.flows.track(new Promise(() => undefined), KEY);
    closing.closingFiles();
    await closing.markUnfinished();

    await open().evict?.({ nowMs: 10_000_000, idleMs: 1 });
    expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
  });

  for (const matched of [true, false] as const) {
    it(`resolving a conversation's target waits for an unrecorded sweep of its ${matched ? "own" : "folder"} to finish`, async () => {
      const { root, stateFile } = await place();
      const folderName = matched ? KEY : "saved folder";
      const folder = join(root, folderName);
      const makeStore = (folderOf: (key: string) => Promise<string | null> | string | null) =>
        createConversationFilesStore({
          folderOf,
          conversationsRoot: () => root,
          stateFile,
        });
      await layOut(makeStore((key) => (key === KEY ? folder : join(root, key))));
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await writeFile(join(library, "my-notes.txt"), THEIRS, "utf8");

      let inSweep: () => void = () => undefined;
      const enteredSweep = new Promise<void>((done) => {
        inSweep = done;
      });
      let releaseSweep: () => void = () => undefined;
      const holdSweep = new Promise<void>((done) => {
        releaseSweep = done;
      });
      const store = makeStore(async (key) => {
        if (key === "other-active") {
          inSweep();
          await holdSweep;
          return join(root, key);
        }
        return key === KEY ? folder : join(root, key);
      });

      let sweepFinished = false;
      const evicting = store
        .evict?.({
          nowMs: 10_000_000,
          idleMs: 1,
          protectKeys: new Set(["other-active"]),
        })
        .then((count) => {
          sweepFinished = true;
          return count;
        });
      await enteredSweep;

      let resolvedBeforeSweep = false;
      const targeting = store.resolveTarget?.(KEY).then((target) => {
        if (!sweepFinished) resolvedBeforeSweep = true;
        return target;
      });
      // Give an unqueued lookup time to run ahead of the held sweep.
      await new Promise((done) => setTimeout(done, 30));
      releaseSweep();

      const [, target] = await Promise.all([evicting, targeting]);
      expect(resolvedBeforeSweep).toBe(false);
      expect(target?.libraryDir).toBe(CONVERSATION_LIBRARY_FALLBACK_DIR);
      expect(existsSync(join(folder, MANIFEST_FILE))).toBe(false);
      expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
      expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe(THEIRS);
    });
  }
});
