/*
 * A data folder opened on another computer, or with a drive that isn't connected (#5078): the
 * files are elsewhere, and what was made with them has to find them again.
 */
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";

const statuses = async (core: Core) =>
  Object.fromEntries((await core.listDocuments()).map((each) => [each.id, each.fileStatus]));

/** Where a file is on a computer of the other kind: no path here. */
const elsewhere = (path: string) =>
  process.platform === "win32"
    ? `/Users/mei/${basename(path)}`
    : `C:\\Users\\mei\\${basename(path)}`;

const setPaths = (dataDir: string, paths: Record<string, string>) => {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    for (const [id, path] of Object.entries(paths)) {
      db.run("UPDATE documents SET path = ? WHERE id = ?", [path, id]);
    }
  } finally {
    db.close();
  }
};

describe("A file added again after its folder went", { timeout: 60_000 }, () => {
  // protects=each file added again on a new computer is the Document it was, also with two of one name and one in two places (#5078); fails_when=a second copy is made, or one Document takes the other's file; no_claim=the window's Locate file…, which adds the file the User picks the same way.
  test("is the Document it was, by its content", async () => {
    const dataDir = await createTempDataFolder();
    const old = join(await createSourceFolder(), "Documents");
    const spring = await writeSourceFile(join(old, "Spring"), "Report.md", "# Spring\n\nTides.\n");
    const autumn = await writeSourceFile(join(old, "Autumn"), "Report.md", "# Autumn\n\nSilt.\n");
    const twice = await writeSourceFile(join(old, "Spring"), "Rates.md", "# Rates\n\n4.2%\n");
    const again = await writeSourceFile(join(old, "Autumn"), "Rates.md", "# Rates\n\n4.2%\n");
    const first = startCore(dataDir);
    const before = await addAndProcess(first, [spring, autumn, twice, again]);
    await first.close();

    const now = join(await createSourceFolder(), "Work");
    await rename(old, now);
    const second = startCore(dataDir);
    await second.reconcileDocuments();
    expect(new Set(Object.values(await statuses(second)))).toEqual(new Set(["unavailable"]));
    const moved = [autumn, spring, twice, again].map((path) =>
      join(now, basename(dirname(path)), basename(path)),
    );
    const { documents } = await second.addDocuments(moved);

    expect(documents.map((each) => each.path)).toEqual(moved);
    expect(documents.slice(0, 2).map((each) => each.id)).toEqual([
      documentAt(before, autumn).id,
      documentAt(before, spring).id,
    ]);
    expect(new Set(documents.map((each) => each.id))).toEqual(
      new Set(before.map((each) => each.id)),
    );
    expect(Object.keys(await statuses(second))).toHaveLength(4);
  });

  // protects=a file's name alone never hands it another's results, and a Document whose file is still there keeps it (#5078); fails_when=other content under the same name, or a copy of a file still there, becomes the old Document.
  test("is another Document with other content, or while the first file is still there", async () => {
    const dataDir = await createTempDataFolder();
    const old = join(await createSourceFolder(), "Documents");
    const report = await writeSourceFile(old, "Report.md", "# Spring\n\nTides.\n");
    const staying = await writeSourceFile(
      await createSourceFolder(),
      "Rates.md",
      "# Rates\n\n4.2%\n",
    );
    const first = startCore(dataDir);
    const [spring, rates] = await addAndProcess(first, [report, staying]);
    await first.close();
    await rm(old, { recursive: true });

    const second = startCore(dataDir);
    await second.reconcileDocuments();
    const here = await createSourceFolder();
    const other = await writeSourceFile(here, "Report.md", "# Autumn\n\nSilt.\n");
    const copy = join(here, "Rates.md");
    await copyFile(staying, copy);
    const added = await addAndProcess(second, [other, copy]);

    const known = [spring?.id, rates?.id];
    expect(added.map((each) => known.includes(each.id))).toEqual([false, false]);
    expect(await statuses(second)).toMatchObject({
      [spring?.id ?? ""]: "unavailable",
      [rates?.id ?? ""]: "available",
    });
  });
});

describe("Paths of the other kind of computer", { timeout: 60_000 }, () => {
  // protects=a Mac's paths on Windows, and the reverse, say the file can't be reached, touch nothing, and the files are found again by adding or locating them (#5078); fails_when=one is read as relative to where the app runs, watched, taken as deleted, or its Document is lost.
  test("can't be reached, and their files are found again", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const single = await writeSourceFile(folder, "Report.md", "# Spring\n\nTides.\n");
    const library = join(folder, "Library");
    const inside = await writeSourceFile(library, "Rates.md", "# Rates\n\n4.2%\n");
    const first = startCore(dataDir);
    const [report] = await addAndProcess(first, [single]);
    const rates = documentAt(await linkAndProcess(first, library), inside);
    const [linked] = await first.listLinkedFolders();
    if (!report || !linked) throw new Error("Nothing added.");
    await first.close();
    setPaths(dataDir, {
      [report.id]: elsewhere(single),
      [rates.id]: `${elsewhere(library)}${process.platform === "win32" ? "/" : "\\"}Rates.md`,
    });
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    db.run("UPDATE linked_folders SET path = ?", [elsewhere(library)]);
    db.close();

    const watched: string[] = [];
    const second = startCore(dataDir, {
      linkedFolders: {
        watch: (path) => {
          watched.push(path);
          return { close: () => {} };
        },
      },
    });
    await second.reconcileDocuments();
    expect(await statuses(second)).toEqual({
      [report.id]: "unavailable",
      [rates.id]: "unavailable",
    });
    expect(watched).toEqual([]);

    const found = await second.addDocuments([single]);
    expect(found.documents.map(({ id, name, path }) => ({ id, name, path }))).toEqual([
      { id: report.id, name: "Report", path: single },
    ]);
    expect((await second.previewLinkedFolder(library)).movedLinkedFolderId).toBe(linked.id);
    await second.locateLinkedFolder(linked.id, library);
    await second.reconcileDocuments();
    expect(await statuses(second)).toEqual({ [report.id]: "available", [rates.id]: "available" });
  });
});

describe("Link a folder… on a Linked folder that moved", { timeout: 60_000 }, () => {
  // protects=the link dialog can say which Linked folder a folder is, when that one can't be reached (#5078); fails_when=a folder with only a few of its files, or a copy of one still there, is taken for it.
  test("is told from other folders by the files in it", async () => {
    const dataDir = await createTempDataFolder();
    const old = join(await createSourceFolder(), "Shared");
    for (const name of ["a", "b", "c", "d"]) {
      await writeSourceFile(old, `${name}.md`, `# ${name}\n\nTides.\n`);
    }
    const copy = join(await createSourceFolder(), "Shared");
    await mkdir(copy);
    for (const name of ["a", "b", "c"])
      await copyFile(join(old, `${name}.md`), join(copy, `${name}.md`));
    const first = startCore(dataDir);
    await linkAndProcess(first, old);
    const [linked] = await first.listLinkedFolders();
    expect((await first.previewLinkedFolder(copy)).movedLinkedFolderId).toBeNull();
    await first.close();
    await rm(old, { recursive: true });

    const second = startCore(dataDir);
    await second.reconcileDocuments();
    expect((await second.previewLinkedFolder(copy)).movedLinkedFolderId).toBe(linked?.id);
    await rm(join(copy, "b.md"));
    await rm(join(copy, "c.md"));
    expect((await second.previewLinkedFolder(copy)).movedLinkedFolderId).toBeNull();
  });
});

describe("A Linked folder whose files all went at once", { timeout: 60_000 }, () => {
  const linkTwo = async () => {
    const folder = join(await createSourceFolder(), "Drive");
    const kept = join(await createSourceFolder(), "Kept");
    await mkdir(kept);
    for (const name of ["a.md", "b.md"])
      await writeSourceFile(folder, name, `# ${name}\n\nTides.\n`);
    const core = startCore(await createTempDataFolder());
    const documents = await linkAndProcess(core, folder);
    return { core, folder, kept, documents };
  };
  const reached = async (core: Core) => {
    await core.reconcileDocuments();
    const [linked] = await core.listLinkedFolders();
    return [linked?.status, linked?.emptied, ...new Set(Object.values(await statuses(core)))];
  };

  // protects=a drive that isn't connected but leaves its empty folder doesn't have its files taken as deleted, and they are back with it (#5078); fails_when=they are missing, or stay out of reach once they are there.
  test("can't be reached, as a drive that isn't connected, until its files are back", async () => {
    const { core, folder, kept } = await linkTwo();
    for (const name of ["a.md", "b.md"]) await rename(join(folder, name), join(kept, name));
    await writeFile(join(folder, ".DS_Store"), "");
    expect(await reached(core)).toEqual(["unavailable", true, "unavailable"]);
    for (const name of ["a.md", "b.md"]) await rename(join(kept, name), join(folder, name));
    expect(await reached(core)).toEqual(["watching", undefined, "available"]);
  });

  // protects=the User can say the folder is really empty, and one file left in it is enough to take the others as deleted (#5078); fails_when=either leaves the folder out of reach.
  test("is empty once the User says so, and one left is enough to know the others went", async () => {
    const said = await linkTwo();
    for (const name of ["a.md", "b.md"]) await rm(join(said.folder, name));
    await said.core.reconcileDocuments();
    const [linked] = await said.core.listLinkedFolders();
    await said.core.confirmLinkedFolderEmpty(linked?.id ?? "");
    expect(await reached(said.core)).toEqual(["watching", undefined, "missing"]);

    const left = await linkTwo();
    await rm(join(left.folder, "a.md"));
    await left.core.reconcileDocuments();
    expect(
      (await left.core.listDocuments()).map((each) => [each.name, each.fileStatus]).sort(),
    ).toEqual([
      ["a", "missing"],
      ["b", "available"],
    ]);
  });

  // protects=files moved together into another Linked folder stay the Documents they were (#5078, ADR-0010); fails_when=the emptied folder keeps them and the other makes second copies.
  test("moved into another Linked folder, they are the same Documents there", async () => {
    const { core, folder, kept, documents } = await linkTwo();
    const [, other] = [await core.listLinkedFolders(), await core.addLinkedFolder(kept)];
    await core.reconcileDocuments();
    for (const name of ["a.md", "b.md"]) await rename(join(folder, name), join(kept, name));
    await core.reconcileDocuments();
    await core.reconcileDocuments();
    const after = await core.listDocuments();
    expect(after.map((each) => each.id).sort()).toEqual(documents.map((each) => each.id).sort());
    expect(new Set(after.map((each) => each.linkedFolderId))).toEqual(new Set([other.id]));
  });

  // protects=a Linked folder keeping only hidden folders (.obsidian, .git), node_modules or empty subfolders still counts as emptied until a visible file or iCloud stub is there (#5078); fails_when=every Document is marked missing instead of unavailable
  test("counts as emptied when only hidden folders, node_modules or empty subfolders stay behind", async () => {
    const folder = join(await createSourceFolder(), "Drive");
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await mkdir(join(folder, ".git"), { recursive: true });
    await writeSourceFile(folder, "node_modules/pkg/index.js", "module.exports = 1;\n");
    const a = await writeSourceFile(folder, "2026/Q1/a.md", "# A\n\nTides.\n");
    const b = await writeSourceFile(folder, "2026/Q1/b.md", "# B\n\nSilt.\n");
    const core = startCore(await createTempDataFolder());
    await linkAndProcess(core, folder);

    await rm(a);
    await rm(b);
    expect(await reached(core)).toEqual(["unavailable", true, "unavailable"]);

    // One visible file inside a subfolder is enough to stop at the first file and mark the other missing.
    await writeSourceFile(folder, "2026/Q1/a.md", "# A\n\nTides.\n");
    await core.reconcileDocuments();
    expect((await core.listDocuments()).map((each) => [each.name, each.fileStatus]).sort()).toEqual(
      [
        ["a", "available"],
        ["b", "missing"],
      ],
    );

    // An iCloud stub is a file, not emptiness.
    await rm(a);
    await writeSourceFile(folder, "2026/Q1/.a.md.icloud", "bplist00stub");
    await core.reconcileDocuments();
    expect((await core.listLinkedFolders())[0]?.emptied).toBeUndefined();
  });

  test("a single-file arrival after confirming empty restores every returned file so the next emptying still asks", async () => {
    const dataDir = await createTempDataFolder();
    const folder = join(await createSourceFolder(), "Drive");
    const kept = join(await createSourceFolder(), "Kept");
    await mkdir(kept);
    for (const name of ["Tides.md", "Silt.md"])
      await writeSourceFile(folder, name, `# ${name}\n\nTides.\n`);

    const watcherRef: { onChange?: (paths: string[]) => void } = {};
    const first = startCore(dataDir, {
      linkedFolders: {
        watch: (_root, handlers) => {
          watcherRef.onChange = handlers.onChange;
          return { close: () => undefined };
        },
      },
    });
    const docs = await linkAndProcess(first, folder);
    const tides = docs.find((d) => d.name === "Tides");
    const silt = docs.find((d) => d.name === "Silt");
    if (!tides || !silt) throw new Error("Missing Tides or Silt");

    // First emptying: User confirms it is really empty (both files missing).
    for (const name of ["Tides.md", "Silt.md"]) await rename(join(folder, name), join(kept, name));
    expect(await reached(first)).toEqual(["unavailable", true, "unavailable"]);
    const [linked] = await first.listLinkedFolders();
    await first.confirmLinkedFolderEmpty(linked?.id ?? "");
    await first.reconcileDocuments();
    expect(Object.values(await statuses(first))).toEqual(["missing", "missing"]);

    // Both files return on disk, but the watcher reports only Tides.md before the app closes.
    for (const name of ["Tides.md", "Silt.md"]) await rename(join(kept, name), join(folder, name));
    watcherRef.onChange?.([join(folder, "Tides.md")]);
    await expect
      .poll(async () => (await statuses(first))[tides.id], { timeout: 10_000 })
      .toBe("available");
    expect((await statuses(first))[silt.id]).toBe("available");
    await first.close();

    // Emptied again while closed: next start MUST still ask whether the drive is connected.
    for (const name of ["Tides.md", "Silt.md"]) await rename(join(folder, name), join(kept, name));
    const second = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    expect(await reached(second)).toEqual(["unavailable", true, "unavailable"]);
    await second.close();
  });
});
