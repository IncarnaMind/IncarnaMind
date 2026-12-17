/**
 * A Document's copy read a part at a time as it is written (#4392): written whole when its reading
 * ends, not written when the write is stopped between two parts, and not kept when its Document
 * went while it was read.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationFileSyncItem } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import type { UnitsReadPace } from "../../src/core/documents/unitsInPages";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function storeIn() {
  const root = await mkdtemp(join(tmpdir(), "incarnamind-paged-write-"));
  made.push(root);
  const folder = join(root, "conversation");
  await mkdir(folder);
  const store = createConversationFilesStore({
    folderOf: () => folder,
    conversationsRoot: () => root,
    stateFile: join(root, "state.json"),
  });
  return { store, library: join(folder, "library"), index: join(folder, CONVERSATION_INDEX_REL) };
}

/** A copy of ten parts, `each(part)` run before each part is read. */
function pagedCopy(
  relPath: string,
  contentKey: string,
  each: (part: number, pace: UnitsReadPace) => string | null,
): ConversationFileSyncItem & { parts: number } {
  const item = {
    parts: 0,
    relPath,
    contentKey,
    readContent: () => {
      throw new Error("A copy read in parts is never read whole.");
    },
    readContentInPages: async (pace: UnitsReadPace) => {
      let text = "";
      for (let part = 0; part < 10; part += 1) {
        await pace.yieldNow();
        if (pace.stopped?.()) return null;
        item.parts += 1;
        const read = each(part, pace);
        if (read === null) return null;
        text += read;
      }
      return text;
    },
  };
  return item;
}

const plainCopy = (relPath: string, text: string): ConversationFileSyncItem => ({
  relPath,
  contentKey: `${relPath}-v1`,
  readContent: () => text,
});

describe("a Document's copy read a part at a time (#4392)", () => {
  it("is written whole, and the index after it", async () => {
    const { store, library, index } = await storeIn();
    const copy = pagedCopy("Alpha/Report.txt", "report-v1", (part) => `第${part}页 😀\n`);
    expect(await store.sync("c1", [copy, plainCopy("Alpha/Notes.txt", "notes")], "index")).toEqual({
      libraryDir: "library",
    });
    expect(copy.parts).toBe(10);
    expect(await readFile(join(library, "Alpha", "Report.txt"), "utf8")).toBe(
      Array.from({ length: 10 }, (_, part) => `第${part}页 😀\n`).join(""),
    );
    expect(await readFile(index, "utf8")).toBe("index");
  });

  it("is not written when the write is stopped between two of its parts", async () => {
    const { store, library, index } = await storeIn();
    await store.sync("c1", [pagedCopy("Alpha/Report.txt", "report-v1", () => "One\n")], "index");
    await rm(index);
    let stopped = false;
    const copy = pagedCopy("Alpha/Report.txt", "report-v2", (part) => {
      // A removal or a Stop asked for while the third part is read.
      if (part === 2) stopped = true;
      return `Part ${part}\n`;
    });
    const synced = await store.sync("c1", [copy], "index", undefined, undefined, undefined, {
      stopped: () => stopped,
    });
    expect(synced).toBeUndefined();
    expect(copy.parts).toBe(3);
    // The copy from before stays as it was, for the write that runs after the removal.
    expect(await readFile(join(library, "Alpha", "Report.txt"), "utf8")).toBe("One\n".repeat(10));
    expect(existsSync(index)).toBe(false);
  });

  it("is not kept when its Document went while it was read, and the rest is written", async () => {
    const { store, library, index } = await storeIn();
    const before = pagedCopy("Alpha/Report.txt", "report-v1", () => "Version one\n");
    await store.sync("c1", [before], "index");
    expect(existsSync(join(library, "Alpha", "Report.txt"))).toBe(true);

    const gone = pagedCopy("Alpha/Report.txt", "report-v2", (part) =>
      part === 4 ? null : "Version two\n",
    );
    const synced = await store.sync(
      "c1",
      [gone, plainCopy("Alpha/Notes.txt", "notes")],
      "index again",
    );
    expect(synced).toEqual({ libraryDir: "library" });
    expect(gone.parts).toBe(5);
    expect(existsSync(join(library, "Alpha", "Report.txt"))).toBe(false);
    expect(await readFile(join(library, "Alpha", "Notes.txt"), "utf8")).toBe("notes");
    expect(await readFile(index, "utf8")).toBe("index again");

    // Written again by the next write that reads it whole.
    await writeFile(join(library, "Alpha", "Notes.txt"), "notes");
    const back = pagedCopy("Alpha/Report.txt", "report-v3", () => "Version three\n");
    await store.sync("c1", [back, plainCopy("Alpha/Notes.txt", "notes")], "index");
    expect(await readFile(join(library, "Alpha", "Report.txt"), "utf8")).toBe(
      "Version three\n".repeat(10),
    );
  });

  // protects=a copy read earlier in the same write batch whose Document leaves reach while a later copy is read in parts is not written, on a first layout as on a later one, and the index lists only what was written (#4392); fails_when=the earlier copy reaches the disk, or the index names it
  it("does not write a copy that left reach while a later one was read in parts", async () => {
    const { store, library, index } = await storeIn();
    const reachable = new Set(["Alpha/Notes.txt", "Alpha/Report.txt"]);
    const copy = pagedCopy("Alpha/Report.txt", "report-v1", (part) => {
      // The Notes' Document is moved out of reach while the third part of the Report is read.
      if (part === 2) reachable.delete("Alpha/Notes.txt");
      return `Part ${part}\n`;
    });
    const synced = await store.sync(
      "c1",
      [plainCopy("Alpha/Notes.txt", "notes"), copy],
      (sizes) => [...sizes.keys()].sort().join("\n"),
      undefined,
      undefined,
      undefined,
      { stopped: () => false, readable: () => (relPath) => reachable.has(relPath) },
    );
    expect(synced).toEqual({ libraryDir: "library" });
    expect(existsSync(join(library, "Alpha", "Notes.txt"))).toBe(false);
    expect(await readFile(join(library, "Alpha", "Report.txt"), "utf8")).toContain("Part 9");
    expect(await readFile(index, "utf8")).toBe("Alpha/Report.txt");
  });
});
