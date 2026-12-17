/**
 * A Document's copy read a part at a time as it is written (#4392): written whole when its reading
 * ends, not written when the write is stopped between two parts, and not kept when its Document
 * went while it was read.
 */
import { constants, existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationFileSyncItem } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import type { UnitsReadPace } from "../../src/core/documents/unitsInPages";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { WRITE_PIECE_CHARS } from "../../src/main/conversationFilesWritePieces";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function storeIn() {
  const root = await mkdtemp(join(tmpdir(), "incarnamind-paged-write-"));
  made.push(root);
  const folder = join(root, "conversation");
  await mkdir(folder);
  const open = () =>
    createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => root,
      stateFile: join(root, "state.json"),
    });
  return {
    store: open(),
    /** The store as the next start opens it, its record of the folders lost. */
    withRecordLost: async () => {
      await rm(join(root, "state.json"), { force: true });
      return open();
    },
    folder,
    library: join(folder, "library"),
    index: join(folder, CONVERSATION_INDEX_REL),
  };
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

/** A copy of more than two pieces, all one letter. */
const large = (relPath: string, letter: string): ConversationFileSyncItem => ({
  relPath,
  contentKey: `${relPath}-${letter}`,
  readContent: () => letter.repeat(Math.floor(WRITE_PIECE_CHARS * 2.5)),
});

/** Reads `path` at every turn until stopped: every text found there, short; `onTurn` sees each. */
function watchCopy(
  path: string,
  dir: string,
  onTurn?: (text: string, names: readonly string[]) => void,
) {
  const seen = new Set<string>();
  let watching = true;
  const looking = (async () => {
    while (watching) {
      const text = await readFile(path, "utf8").catch(() => "(none)");
      seen.add(text.length > 20 ? `${text[0]}×${text.length}` : text);
      onTurn?.(text, await readdir(dir).catch(() => []));
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
  return {
    stop: async () => {
      watching = false;
      await looking;
      return [...seen];
    },
  };
}

describe("a large copy written a piece at a time (#4392)", () => {
  const whole = (letter: string) => `${letter}×${Math.floor(WRITE_PIECE_CHARS * 2.5)}`;
  const sizesOf = (sizes: ReadonlyMap<string, number>) => [...sizes.keys()].sort().join("\n");

  // protects=a program reading a large copy while a new version of it is written reads the copy before or the new one whole, never part of either (#4392); fails_when=a read finds the copy empty or cut short
  it("is read whole, before and after, while a new version is written", async () => {
    const { store, library } = await storeIn();
    const path = join(library, "Alpha", "Report.txt");
    await store.sync("c1", [large("Alpha/Report.txt", "a")], sizesOf);
    const watch = watchCopy(path, join(library, "Alpha"));
    await store.sync("c1", [large("Alpha/Report.txt", "b")], sizesOf);
    const seen = await watch.stop();
    expect(
      seen.every((each) => each === whole("a") || each === whole("b")),
      seen.join(", "),
    ).toBe(true);
    expect(await readFile(path, "utf8")).toHaveLength(Math.floor(WRITE_PIECE_CHARS * 2.5));
  });

  // protects=a large copy whose new version is stopped part way through its write leaves the copy before whole and no file of the write behind (#4392); fails_when=the copy before is gone or cut short, or a partly written file is left
  it("leaves the copy before whole when stopped part way", async () => {
    const { store, library } = await storeIn();
    const dir = join(library, "Alpha");
    const path = join(dir, "Report.txt");
    await store.sync("c1", [large("Alpha/Report.txt", "a")], sizesOf);
    const full = Math.floor(WRITE_PIECE_CHARS * 2.5);
    let stopped = false;
    let watching = true;
    // Stopped once the new version is being written, wherever it is written.
    const watch = (async () => {
      while (watching && !stopped) {
        const names = await readdir(dir).catch(() => []);
        const size = await stat(path).then(
          (each) => each.size,
          () => -1,
        );
        if (names.length > 1 || size !== full) stopped = true;
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    const synced = await store.sync(
      "c1",
      [large("Alpha/Report.txt", "b")],
      sizesOf,
      undefined,
      undefined,
      undefined,
      { stopped: () => stopped },
    );
    watching = false;
    await watch;
    expect(synced).toBeUndefined();
    expect(stopped).toBe(true);
    expect(await readFile(path, "utf8")).toBe("a".repeat(full));
    expect(await readdir(dir)).toEqual(["Report.txt"]);
  });

  // protects=a file left by a run that ended while writing a large copy is never listed, is removed by the next layout, and is cleared with the conversation's copies as ours, also when the record of the folder was lost (#4392); fails_when=the index names it, it stays after the next layout, or Clear refuses the folder over it
  it("clears a file a write left when the app ended part way", async () => {
    const { store, folder, library, index, withRecordLost } = await storeIn();
    const dir = join(library, "Alpha");
    await store.sync("c1", [large("Alpha/Report.txt", "a")], sizesOf);
    const left = ".Report.txt.99999.1.incarnamind-part";
    await writeFile(join(dir, left), "aaa");
    await store.sync("c1", [large("Alpha/Report.txt", "a")], sizesOf);
    expect(await readFile(index, "utf8")).toBe("Alpha/Report.txt");
    expect(await readdir(dir)).toEqual(["Report.txt"]);

    // Cleared with its record lost, the folder is checked file by file to be ours.
    await writeFile(join(dir, left), "aaa");
    await (await withRecordLost()).clear("c1");
    expect(existsSync(library)).toBe(false);
    expect(await readdir(folder)).toEqual([]);
  });

  // protects=on Windows, a large copy a program holds open is not replaced: the copy before stays, is not listed or bound as the new version, and the next layout writes it (#4392); fails_when=the layout fails, the copy before is lost, the index lists it, or the next layout leaves it
  it.runIf(process.platform === "win32")(
    "keeps the copy before while a program holds it open, and writes it next time",
    async () => {
      const { store, library, index } = await storeIn();
      const path = join(library, "Alpha", "Report.txt");
      const bound = (hash: string) => ({
        "Alpha/Report.txt": { documentId: "d1", name: "Report", contentHash: hash },
      });
      await store.sync(
        "c1",
        [large("Alpha/Report.txt", "a")],
        sizesOf,
        undefined,
        undefined,
        bound("v1"),
      );
      // Opened with no sharing, as some programs open a file they read.
      const exclusive = Object.entries(constants).find(([name]) => name === "UV_FS_O_EXLOCK")?.[1];
      const held = await open(path, constants.O_RDONLY | (exclusive ?? 0));
      let synced: Awaited<ReturnType<typeof store.sync>>;
      try {
        synced = await store.sync(
          "c1",
          [large("Alpha/Report.txt", "b")],
          sizesOf,
          undefined,
          undefined,
          bound("v2"),
        );
      } finally {
        await held.close();
      }
      expect(synced).toEqual({ libraryDir: "library", kept: ["Alpha/Report.txt"] });
      expect(await readFile(path, "utf8")).toBe("a".repeat(Math.floor(WRITE_PIECE_CHARS * 2.5)));
      expect(await readFile(index, "utf8")).toBe("");
      const target = await store.resolveTarget?.("c1");
      expect(target?.bindings?.["Alpha/Report.txt"]?.contentHash).toBe("v1");

      expect(
        await store.sync(
          "c1",
          [large("Alpha/Report.txt", "b")],
          sizesOf,
          undefined,
          undefined,
          bound("v2"),
        ),
      ).toEqual({ libraryDir: "library" });
      expect(await readFile(path, "utf8")).toBe("b".repeat(Math.floor(WRITE_PIECE_CHARS * 2.5)));
      expect(await readFile(index, "utf8")).toBe("Alpha/Report.txt");
    },
  );
});
