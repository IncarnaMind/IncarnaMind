import { afterEach, describe, expect, test, vi } from "vitest";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { fillDisk } from "../helpers/fullDisk";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("on a full disk", () => {
  // protects=files being read when the disk fills say so and are all read once there is space; fails_when=a file stays on "Extracting text…" for ever, or Retry leaves it unread.
  test("a file being read says the disk is full, and is read when there is space", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.listDocuments();
    const free = fillDisk(dataDir, ["passages"]);
    const sources = await createSourceFolder();
    const paths = [
      await writeSourceFile(sources, "Lease.md", "# Lease\n\nRent is due monthly.\n"),
      await writeSourceFile(sources, "Deed.md", "# Deed\n\nThe house was sold.\n"),
    ];
    await core.addDocuments(paths);
    const said = await waitForDocuments(core, (all) => {
      expect(all.map(({ status }) => status)).toEqual(["failed", "failed"]);
    });
    for (const { failure } of said) expect(failure?.message).toMatch(/disk is full/);
    free();
    for (const { id } of said) await core.retryDocument(id);
    await waitForDocuments(core, (all) => {
      expect(all.map(({ status }) => status)).toEqual(["ready", "ready"]);
    });
  }, 30_000);

  // protects=a page opens on a full disk though the window's tabs can't be kept, and they are kept with the next change or at the quit (#5195); fails_when=going to a page throws because its tab can't be written.
  test("a page still opens, and its tab is kept with the next change, or as the app quits", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const sources = await createSourceFolder();
    const [lease] = await addAndProcess(core, [
      await writeSourceFile(sources, "Lease.md", "# Lease\n\nRent is due monthly.\n"),
    ]);
    const item = { kind: "document" as const, documentId: lease?.id ?? "" };
    const shown = (layout: { groups: { tabs: { item: unknown }[] }[] }) =>
      layout.groups.flatMap((group) => group.tabs.map((tab) => tab.item));
    const free = fillDisk(dataDir);
    expect(shown(await core.changeLayout("main", { type: "open", item }))).toContainEqual(item);
    free();
    await core.changeLayout("main", { type: "open", item: { kind: "library" } });
    const freed = fillDisk(dataDir);
    await core.changeLayout("main", { type: "open", item: { kind: "home" } });
    freed();
    await core.close();
    const again = startCore(dataDir);
    const tabs = shown(await again.getLayout("main"));
    expect(tabs).toContainEqual(item);
    expect(tabs).toContainEqual({ kind: "home" });
  }, 30_000);
});
