import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

const MANIFEST = ".incarnamind-library-manifest.json";
const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Item = Parameters<ReturnType<typeof createConversationFilesStore>["sync"]>[1][number];

const listingOf = (relPath: string, of: string): Item => ({
  relPath,
  contentKey: "",
  readContent: () => "",
  listing: (sizes) => `${of} ${sizes.get(of)}`,
});

async function laidOut(listings: Item[] = []) {
  const root = await mkdtemp(join(tmpdir(), "incarnamind-narrow-"));
  made.push(root);
  const folder = join(root, "conversation");
  await mkdir(folder);
  const store = createConversationFilesStore({
    folderOf: () => folder,
    conversationsRoot: () => root,
    stateFile: join(root, "state.json"),
  });
  const item = (relPath: string, text: string) => ({
    relPath,
    contentKey: text,
    readContent: () => text,
  });
  await store.sync(
    "c1",
    [
      item("Alpha/Kept.txt", "kept text"),
      item("Gamma/Walled.txt", "walled text"),
      item("Gamma/Deep/Deleted.txt", "deleted text"),
      ...listings,
    ],
    "index before",
  );
  return { store, folder, library: join(folder, "library") };
}

describe("removing a conversation's copies that left reach (#4392)", () => {
  it("removes only the copies its record lists, empty Folders with them, and keeps the rest", async () => {
    const { store, folder, library } = await laidOut();
    const record = JSON.parse(await readFile(join(folder, MANIFEST), "utf8"));
    await writeFile(join(folder, MANIFEST), JSON.stringify({ ...record, later: { kept: true } }));
    await writeFile(join(library, "Gamma", "Not ours.txt"), "the User's own file");
    let sizesSeen: string[] = [];

    await store.remove?.(
      "c1",
      ["Gamma/Walled.txt", "Gamma/Deep/Deleted.txt", "Gamma/Not ours.txt"],
      [],
      (sizes) => {
        sizesSeen = [...sizes.keys()];
        return "index after";
      },
      "library",
    );

    expect(existsSync(join(library, "Gamma", "Walled.txt"))).toBe(false);
    expect(existsSync(join(library, "Gamma", "Deep"))).toBe(false);
    expect(await readFile(join(library, "Gamma", "Not ours.txt"), "utf8")).toBe(
      "the User's own file",
    );
    expect(await readFile(join(library, "Alpha", "Kept.txt"), "utf8")).toBe("kept text");
    expect(await readFile(join(library, "INDEX.txt"), "utf8")).toBe("index after");
    expect(sizesSeen).toEqual(["Alpha/Kept.txt"]);
    const after = JSON.parse(await readFile(join(folder, MANIFEST), "utf8"));
    expect(Object.keys(after.files)).toEqual(["Alpha/Kept.txt"]);
    expect(after.later).toEqual({ kept: true });
  });

  it("leaves a folder put where a copy was, and a link there loses only itself", async () => {
    const { store, library } = await laidOut();
    const outside = join(library, "..", "..", "outside.txt");
    await writeFile(outside, "outside text");
    await rm(join(library, "Gamma", "Walled.txt"));
    await mkdir(join(library, "Gamma", "Walled.txt"));
    await writeFile(join(library, "Gamma", "Walled.txt", "inside.txt"), "the User's own file");
    await rm(join(library, "Gamma", "Deep", "Deleted.txt"));
    await symlink(outside, join(library, "Gamma", "Deep", "Deleted.txt"), "file");

    await store.remove?.(
      "c1",
      ["Gamma/Walled.txt", "Gamma/Deep/Deleted.txt"],
      [],
      () => "index after",
      "library",
    );

    expect(await readFile(join(library, "Gamma", "Walled.txt", "inside.txt"), "utf8")).toBe(
      "the User's own file",
    );
    expect(existsSync(join(library, "Gamma", "Deep"))).toBe(false);
    expect(await readFile(outside, "utf8")).toBe("outside text");
    expect(await readFile(join(library, "INDEX.txt"), "utf8")).toBe("index after");
  });

  it("drops a Folder's own INDEX.txt with its last copy and rewrites the others", async () => {
    const { store, folder, library } = await laidOut([
      listingOf("Alpha/INDEX.txt", "Alpha/Kept.txt"),
      listingOf("Gamma/INDEX.txt", "Gamma/Walled.txt"),
    ]);
    expect(await readFile(join(library, "Gamma", "INDEX.txt"), "utf8")).toBe("Gamma/Walled.txt 11");

    await store.remove?.(
      "c1",
      ["Gamma/Walled.txt", "Gamma/Deep/Deleted.txt", "Gamma/INDEX.txt"],
      [
        {
          relPath: "Alpha/INDEX.txt",
          render: (sizes) => `Alpha again ${sizes.get("Alpha/Kept.txt")}`,
        },
      ],
      () => "index after",
      "library",
    );

    expect(existsSync(join(library, "Gamma"))).toBe(false);
    expect(await readFile(join(library, "Alpha", "INDEX.txt"), "utf8")).toBe("Alpha again 9");
    const after = JSON.parse(await readFile(join(folder, MANIFEST), "utf8"));
    expect(Object.keys(after.files).sort()).toEqual(["Alpha/INDEX.txt", "Alpha/Kept.txt"]);
    expect(after.files["Alpha/INDEX.txt"].size).toBe("Alpha again 9".length);
  });

  it("refuses a folder whose record names another library folder", async () => {
    const { store, folder } = await laidOut();
    const record = JSON.parse(await readFile(join(folder, MANIFEST), "utf8"));
    await writeFile(join(folder, MANIFEST), JSON.stringify({ ...record, libraryDir: "other" }));
    await expect(
      store.remove?.("c1", ["Gamma/Walled.txt"], [], () => "index", "library"),
    ).rejects.toThrow();
    expect(existsSync(join(folder, "library", "Gamma", "Walled.txt"))).toBe(true);
  });

  it("keeps a clear asked for while a removal runs, for the next start", async () => {
    const { store, folder } = await laidOut();
    let marked: Promise<void> | undefined;

    await store.remove?.(
      "c1",
      ["Gamma/Walled.txt"],
      [],
      () => {
        marked = store.markPendingClear?.("c1");
        return "index after";
      },
      "library",
    );
    await marked;

    const next = createConversationFilesStore({
      folderOf: () => folder,
      conversationsRoot: () => join(folder, ".."),
      stateFile: join(folder, "..", "state.json"),
    });
    expect((await next.laidOut?.())?.find((each) => each.key === "c1")?.pendingClear).toBe(true);
  });

  it("keeps a clear asked for while a Send counts the conversation as used (#1741)", async () => {
    const { store } = await laidOut();

    await Promise.all([
      store.touch?.("c1", Date.now() + 1_000),
      ...[1, 2, 3].map(async (turns) => {
        for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
        await store.markPendingClear?.("c1");
      }),
    ]);

    expect((await store.laidOut?.())?.map((each) => each.pendingClear)).toEqual([true]);
  });

  it.skipIf(process.platform === "win32")(
    "tries every copy before it gives up, so the clear after it races none",
    async () => {
      const many = Array.from({ length: 200 }, (_, n) => ({
        relPath: `Beta/Copy ${n}.txt`,
        contentKey: `copy ${n}`,
        readContent: () => `copy ${n}`,
      }));
      const { store, library } = await laidOut(many);
      await chmod(join(library, "Gamma"), 0o500);
      try {
        await expect(
          store.remove?.(
            "c1",
            ["Gamma/Walled.txt", ...many.map((each) => each.relPath)],
            [],
            () => "index after",
            "library",
          ),
        ).rejects.toThrow();
        expect(await readdir(join(library, "Beta")).catch(() => [])).toEqual([]);
      } finally {
        await chmod(join(library, "Gamma"), 0o700);
      }
    },
  );
});
