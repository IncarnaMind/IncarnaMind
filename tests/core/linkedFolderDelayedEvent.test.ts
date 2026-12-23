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
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

// protects=a delayed system event cannot hide an added Document from a light directory check (#4407); fails_when=the change reaches the Library only after the event or a full sweep
test("a light check finds a new Document before the system event is delivered", async () => {
  const root = await createSourceFolder();
  const core = startCore(await createTempDataFolder(), {
    linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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
