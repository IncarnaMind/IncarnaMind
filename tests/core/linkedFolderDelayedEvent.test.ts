import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { ScheduledSweepTask, SweepMode } from "../../src/core/documents/sweepScheduler";

const controls = vi.hoisted(() => ({
  tasks: new Set<ScheduledSweepTask>(),
  deliver: null as ((filename: string | null) => void) | null,
}));

vi.mock("../../src/core/documents/osWatch", () => ({
  openOsWatch(_root: string, _recursive: boolean, onEvent: (filename: string | null) => void) {
    controls.deliver = onEvent;
    return () => {
      controls.deliver = null;
    };
  },
}));

vi.mock("../../src/core/documents/sweepScheduler", () => ({
  sharedSweepScheduler: {
    add: (task: ScheduledSweepTask) => controls.tasks.add(task),
    remove: (task: ScheduledSweepTask) => controls.tasks.delete(task),
    notifyActivity: () => undefined,
    requestCheckNow: () => undefined,
  },
}));

import { fsWatchFolder } from "../../src/core/documents/watcher";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  sha256,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

// protects=a delayed system event cannot hide an added Document from a light directory check (#4407); fails_when=the change reaches the Library only after the event or a full sweep
test("a light check finds a new Document before the system event is delivered", async () => {
  const root = await createSourceFolder();
  const core = startCore(await createTempDataFolder(), {
    linkedFolders: { watch: fsWatchFolder(30, 60_000) },
  });
  try {
    await linkAndProcess(core, root);
    const task = [...controls.tasks][0];
    if (!task || !controls.deliver) throw new Error("Expected active watcher");
    const run = (mode: SweepMode) => task.run(mode);
    await run("full");
    const added = await writeSourceFile(root, "Added.txt", "A new Document.\n");
    expect((await core.listDocuments()).some((doc) => doc.path === added)).toBe(false);
    await run("light");
    await waitForDocuments(core, (documents) => {
      expect(documents.find((doc) => doc.path === added)).toMatchObject({ status: "ready" });
    });
    controls.deliver("Added.txt");
    expect(
      (await core.listDocuments()).filter((doc) => doc.path === join(root, "Added.txt")),
    ).toHaveLength(1);
  } finally {
    core.close();
    controls.tasks.clear();
    controls.deliver = null;
  }
});

// protects=the observed stalled-copy behavior is measured until a reliable completion signal is available (#4407); fails_when=the partial or finished version is no longer recorded
test("records both the partial and finished versions of a stalled copy", async () => {
  const root = await createSourceFolder();
  const core = startCore(await createTempDataFolder(), {
    linkedFolders: { watch: fsWatchFolder(300, 60_000), retryMs: 60_000 },
  });
  const path = join(root, "Copy.txt");
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await linkAndProcess(core, root);
    const task = [...controls.tasks][0];
    if (!task || !controls.deliver) throw new Error("Expected active watcher");
    await task.run("full");
    handle = await open(path, "w");
    const partial = "First part.\n";
    const complete = `${partial}Second part.\n`;
    await handle.writeFile(partial);
    controls.deliver("Copy.txt");
    const partialDocs = await waitForDocuments(core, (documents) => {
      expect(documents.find((doc) => doc.path === path)).toMatchObject({
        status: "ready",
        contentHash: sha256(partial),
      });
    });
    const doc = partialDocs.find((each) => each.path === path);
    if (!doc) throw new Error("Expected partial Document");
    await handle.writeFile("Second part.\n");
    await handle.close();
    handle = undefined;
    controls.deliver("Copy.txt");
    await waitForDocuments(core, (documents) => {
      expect(documents.find((each) => each.id === doc.id)).toMatchObject({
        status: "ready",
        contentHash: sha256(complete),
      });
    });
    const versions = await core.listVersions({ kind: "document", id: doc.id });
    expect(versions.versions.map((version) => version.id)).toEqual(
      expect.arrayContaining([`hash:${sha256(partial)}`, `hash:${sha256(complete)}`]),
    );
  } finally {
    await handle?.close();
    core.close();
    controls.tasks.clear();
    controls.deliver = null;
  }
});

// protects=the unavailable root is retried without focus after its watch stops (#4407); fails_when=the Document stays unavailable after the shared retry
test("a returned root waits for the next retry after its watcher stops", async () => {
  const parent = await createSourceFolder();
  const root = join(parent, "Root");
  const away = join(parent, "Away");
  await mkdir(root);
  const path = await writeSourceFile(root, "Paper.txt", "Paper.\n");
  const core = startCore(await createTempDataFolder(), {
    linkedFolders: { watch: fsWatchFolder(30, 60_000), retryMs: 2_000 },
  });
  try {
    await linkAndProcess(core, root);
    const task = [...controls.tasks][0];
    if (!task) throw new Error("Expected active watcher");
    await task.run("full");
    await rename(root, away);
    await task.run("light");
    await waitForDocuments(core, (documents) => {
      expect(documents.find((doc) => doc.path === path)).toMatchObject({
        fileStatus: "unavailable",
      });
    });
    expect(controls.tasks.size).toBe(0);
    await rename(away, root);
    expect((await core.listDocuments()).find((doc) => doc.path === path)?.fileStatus).toBe(
      "unavailable",
    );
    await waitForDocuments(
      core,
      (documents) => {
        expect(documents.find((doc) => doc.path === path)).toMatchObject({
          fileStatus: "available",
        });
      },
      4_000,
    );
  } finally {
    core.close();
    controls.tasks.clear();
    controls.deliver = null;
  }
});
