/**
 * A write a removal stops (#4392) ends at its next step, publishes no index, and keeps what it
 * wrote listed, so the layout that runs again after the removal writes only the rest. Once the
 * files start closing it writes nothing more, and what it wrote stays for the next layout (#1741).
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationFileSyncItem } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";

const manifestWrites = vi.hoisted(() => ({
  hold: null as null | { entered: () => void; released: Promise<void> },
}));

// Holds a manifest write as its file is about to be opened, as a slow disk would.
vi.mock("../../src/main/conversationFilesDirs", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/main/conversationFilesDirs")>();
  return {
    ...real,
    writeManifest: async (...args: Parameters<typeof real.writeManifest>) => {
      const hold = manifestWrites.hold;
      if (hold) {
        manifestWrites.hold = null;
        hold.entered();
        await hold.released;
      }
      return real.writeManifest(...args);
    },
  };
});

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const COUNT = 64;

/** Sixty-four copies, counting each text read: a copy's text is read only to write it. */
function copies(reads: { count: number }): ConversationFileSyncItem[] {
  return Array.from({ length: COUNT }, (_, at) => ({
    relPath: `Alpha/Report-${at}.txt`,
    contentKey: `report-${at}-v1`,
    readContent: () => {
      reads.count += 1;
      return `Report ${at} qx${at}q`;
    },
  }));
}

describe("a write a removal stops (#4392)", () => {
  it("keeps what it wrote, and the next write writes only the rest", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-stopped-write-"));
    made.push(root);
    const folder = join(root, "conversation");
    await mkdir(folder);
    const store = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
    });

    const first = { count: 0 };
    let asked = 0;
    // Told to stop a few steps into the writing, as a removal asked for meanwhile does.
    const stopped = () => {
      asked += 1;
      return first.count >= 16;
    };
    const synced = await store.sync("c1", copies(first), "index", undefined, undefined, undefined, {
      stopped,
    });
    expect(synced).toBeUndefined();
    expect(asked).toBeGreaterThan(0);
    const written = (await readdir(join(folder, "library", "Alpha"))).length;
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(COUNT);
    expect(existsSync(join(folder, CONVERSATION_INDEX_REL))).toBe(false);

    const second = { count: 0 };
    const done = await store.sync("c1", copies(second), "index");
    expect(done).toEqual({ libraryDir: "library" });
    expect(second.count).toBe(COUNT - written);
    expect(await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8")).toBe("index");
    const last = join(folder, "library", "Alpha", `Report-${COUNT - 1}.txt`);
    expect(await readFile(last, "utf8")).toBe(`Report ${COUNT - 1} qx${COUNT - 1}q`);
  });

  it("stopped as the files start closing, records nothing more and leaves what it wrote", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-stopped-write-"));
    made.push(root);
    const folder = join(root, "conversation");
    await mkdir(folder);
    const stateFile = join(root, "state.json");
    const store = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile,
    });

    const manifest = join(folder, MANIFEST_FILE);
    const records = () =>
      [manifest, stateFile].map((path) => (existsSync(path) ? readFileSync(path, "utf8") : null));
    let atClose: (string | null)[] | null = null;
    const reads = { count: 0 };
    const stopped = () => {
      if (reads.count < 16) return false;
      if (!atClose) {
        store.close?.();
        atClose = records();
      }
      return true;
    };
    const synced = await store.sync("c1", copies(reads), "index", undefined, undefined, undefined, {
      stopped,
    });
    await store.settled?.();

    expect(synced).toBeUndefined();
    expect(atClose).not.toBeNull();
    expect(records(), "the manifest and the record as they were at the close").toEqual(atClose);
    expect(existsSync(join(folder, CONVERSATION_INDEX_REL))).toBe(false);
    expect((await readdir(join(folder, "library", "Alpha"))).length).toBeGreaterThan(0);
  });

  it("its manifest already being written as the files close: the close waits for it, and nothing is recorded after", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-stopped-write-"));
    made.push(root);
    const folder = join(root, "conversation");
    await mkdir(folder);
    const stateFile = join(root, "state.json");
    const store = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile,
    });
    await store.sync("c1", copies({ count: 0 }).slice(0, 4), "index");

    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    manifestWrites.hold = { entered: entered.resolve, released: released.promise };
    const reads = { count: 0 };
    const synced = store.sync("c1", copies(reads), "index", undefined, undefined, undefined, {
      stopped: () => reads.count >= 16,
    });
    await entered.promise;
    const recordAtClose = readFileSync(stateFile, "utf8");
    store.close?.();
    let settled = false;
    const closing = Promise.resolve(store.settled?.()).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled, "the close waits for the write under way").toBe(false);

    released.resolve();
    expect(await synced).toBeUndefined();
    await closing;
    const listed = Object.keys(JSON.parse(readFileSync(join(folder, MANIFEST_FILE), "utf8")).files);
    expect(listed.length).toBeGreaterThan(4);
    expect(readFileSync(stateFile, "utf8"), "the record as it was at the close").toBe(
      recordAtClose,
    );
  });

  it("deletes a file it wrote that the program may no longer read, and leaves it out", async () => {
    const root = await mkdtemp(join(tmpdir(), "incarnamind-stopped-write-"));
    made.push(root);
    const folder = join(root, "conversation");
    await mkdir(folder);
    const store = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
    });
    const taken = "Alpha/Report-0.txt";
    const reads = { count: 0 };
    const synced = await store.sync("c1", copies(reads), "index", undefined, undefined, undefined, {
      stopped: () => reads.count >= 16,
      readable: () => (relPath) => relPath !== taken,
    });

    expect(synced).toBeUndefined();
    const onDisk = await readdir(join(folder, "library", "Alpha"));
    expect(onDisk).not.toContain("Report-0.txt");
    expect(onDisk).toContain("Report-1.txt");
    const listed = Object.keys(JSON.parse(readFileSync(join(folder, MANIFEST_FILE), "utf8")).files);
    expect(listed).not.toContain(taken);
    expect(listed).toContain("Alpha/Report-1.txt");
  });
});
