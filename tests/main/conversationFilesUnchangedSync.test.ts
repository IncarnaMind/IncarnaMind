/**
 * An unchanged request at scale (#4392): checking a conversation's files costs one lstat per file
 * we laid out, not three file-system calls in turn for each.
 */

import * as fs from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createTempDataFolder } from "../helpers/core";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: vi.fn(actual.lstat), realpath: vi.fn(actual.realpath) };
});

const FILES = 300;

describe("an unchanged conversation's files (#4392)", () => {
  it("checks each laid-out file once and still removes what the program added", async () => {
    const root = await createTempDataFolder();
    const folder = join(root, "conv-1");
    await mkdir(folder, { recursive: true });
    const store = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
    });
    const items = Array.from({ length: FILES }, (_, i) => ({
      relPath: `Folder ${i % 3}/Doc ${i}.txt`,
      contentKey: `k${i}`,
      readContent: () => `Document ${i}\n`,
    }));
    await store.sync("conv-1", items, "index\n");

    const lstat = vi.mocked(fs.lstat);
    const realpath = vi.mocked(fs.realpath);
    lstat.mockClear();
    realpath.mockClear();
    await store.sync("conv-1", items, "index\n");
    expect(lstat.mock.calls.length).toBeLessThanOrEqual(FILES + 30);
    expect(realpath.mock.calls.length).toBeLessThanOrEqual(30);

    await writeFile(join(folder, "library", "Folder 1", "notes from the program.txt"), "mine");
    await store.sync("conv-1", items, "index\n");
    await expect(
      fs.readFile(join(folder, "library", "Folder 1", "notes from the program.txt"), "utf8"),
    ).rejects.toThrow();
  });
});
