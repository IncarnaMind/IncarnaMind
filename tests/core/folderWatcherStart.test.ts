import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type FolderWatcher,
  fsWatchFolder,
  type WatchFolder,
} from "../../src/core/documents/watcher";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

const TIDES = "Spring tides happen at new moon and at full moon.\n";

afterEach(() => {
  vi.useRealTimers();
});

describe("A folder watch looks at its whole folder once it has started (#4352)", () => {
  test("it reports the folder changed once, though nothing was heard", async () => {
    const folder = await createSourceFolder();
    const reported: string[][] = [];

    const watcher = fsWatchFolder(30, { lookMs: 50 })(folder, {
      onChange: (paths) => reported.push(paths),
      onError: () => undefined,
    });

    await vi.waitFor(() => expect(reported).toEqual([[folder]]));
    watcher.close();
  });

  test("a watch closed before then reports nothing", async () => {
    vi.useFakeTimers();
    const folder = await createSourceFolder();
    const reported: string[][] = [];

    const watcher = fsWatchFolder(30, { lookMs: 1000 })(folder, {
      onChange: (paths) => reported.push(paths),
      onError: () => undefined,
    });
    watcher.close();
    await vi.advanceTimersByTimeAsync(5000);

    expect(reported).toEqual([]);
  });

  // protects=a file edited while a Linked folder's watch was starting, a change the operating system never reports, is indexed as a new version once the watch has started; fails_when=the edit stays unseen until the next start
  test("a Linked folder's file edited while its watch was starting is read again", async () => {
    const library = await createSourceFolder();
    const tides = await writeSourceFile(library, "tides.md", TIDES);
    // The operating system starts watching only when the test says: what changes before is
    // never reported, as when macOS drops the change made as a watch begins.
    const starts: (() => void)[] = [];
    const watch: WatchFolder = (root, listener, options) => {
      let real: FolderWatcher | undefined;
      let closed = false;
      starts.push(() => {
        if (!closed) real = fsWatchFolder(30, { lookMs: 50 })(root, listener, options);
      });
      return {
        close() {
          closed = true;
          real?.close();
        },
      };
    };
    const core = startCore(await createTempDataFolder(), { linkedFolders: { watch } });
    const linked = await linkAndProcess(core, library);
    const before = documentAt(linked, tides);

    const edited = `${TIDES}Perigean spring tides are the highest.\n`;
    await writeSourceFile(library, "tides.md", edited);
    for (const start of starts) start();

    await waitForDocuments(core, (documents) => {
      expect(documentAt(documents, tides)).toMatchObject({
        id: before.id,
        status: "ready",
        contentHash: sha256(edited),
      });
    });
  });
});
