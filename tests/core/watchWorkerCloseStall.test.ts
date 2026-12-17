import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { stallWatchWorkerClose, watchWorkersClosing } from "../../src/core/documents/osWatch";
import { createTempDataFolder, startCore, watchFoldersForReal } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

watchFoldersForReal();

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

afterEach(() => stallWatchWorkerClose(null));

// A watch closed on macOS waits on `fseventsd`, as long as it is busy; the app's quit waits for the
// worker that holds it (#4407). A named pipe nobody writes to stands in for the busy daemon.
describe.skipIf(process.platform === "win32")("a folder-watch worker stuck closing (#4407)", () => {
  test("the core closes at once, says the worker is still closing, and the next start reads the change it held", async () => {
    const pipe = join(await createTempDataFolder(), "stall");
    execFileSync("mkfifo", [pipe]);
    stallWatchWorkerClose(pipe);
    const dataFolder = await createTempDataFolder();
    const folder = await createSourceFolder();
    await writeSourceFile(folder, "first.md", "The first note.\n");
    const core = startCore(dataFolder);
    await linkAndProcess(core, folder);
    expect(watchWorkersClosing()).toBeNull();

    // Reported to the worker, not yet read by the core: the change the quit leaves behind.
    await writeSourceFile(folder, "pending.md", "Written as the app quits.\n");
    const startedClosing = performance.now();
    core.close();
    expect(performance.now() - startedClosing).toBeLessThan(1_000);
    const closing = watchWorkersClosing();
    expect(closing).not.toBeNull();
    let exited = false;
    void closing?.then(() => {
      exited = true;
    });
    try {
      await sleep(500);
      expect(exited).toBe(false);
    } finally {
      writeFileSync(pipe, "x");
    }
    await closing;
    expect(watchWorkersClosing()).toBeNull();

    stallWatchWorkerClose(null);
    const again = startCore(dataFolder);
    const documents = await waitForDocuments(again, (each) =>
      expect(each.map((document) => document.path).sort()).toEqual([
        join(folder, "first.md"),
        join(folder, "pending.md"),
      ]),
    );
    expect(documents).toHaveLength(2);
  });
});
