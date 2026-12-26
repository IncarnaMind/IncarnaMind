/**
 * OneDrive's online-only files on Windows: told by asking the system, only of files with nothing
 * stored, and never read unasked. A sparse file stands for one, as in `linkedFolders.test.ts`.
 */
import { lstat, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type TestContext, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

const TIDES = "Spring tides happen at new moon and at full moon.\n";

/** As OneDrive leaves a file it takes off the disk: its size and time stay, its bytes go. */
async function takeOffDisk(path: string, context: TestContext) {
  const { size, atime, mtime } = await lstat(path);
  await truncate(path, 0);
  await truncate(path, size);
  await utimes(path, atime, mtime);
  if ((await lstat(path)).blocks !== 0) context.skip("This disk keeps no sparse files.");
}

/** A computer whose files with nothing stored are online-only, with those it was asked about. */
function windows() {
  const asked: string[] = [];
  return {
    asked,
    linkedFolders: {
      detectDatalessFiles: false,
      isCloudPlaceholder: async (path: string) => {
        asked.push(path);
        return true;
      },
    },
  };
}

// protects=a linked OneDrive folder's online-only files are counted and not read, and the system is asked of no file that has bytes stored; fails_when=one becomes a Document unasked, or every file is asked about; no_claim=the attributes a real OneDrive file has.
test("online-only files of a linked folder are left alone, and the others are read", async (context) => {
  const folder = await createSourceFolder();
  const local = await writeSourceFile(folder, "本地.md", TIDES);
  const away = await writeSourceFile(folder, "Away.txt", "x".repeat(40_000));
  await takeOffDisk(away, context);
  const { asked, linkedFolders } = windows();
  const core = startCore(await createTempDataFolder(), { linkedFolders });

  expect((await linkAndProcess(core, folder)).map(({ path }) => path)).toEqual([local]);
  expect((await core.listLinkedFolders())[0]?.onlineOnly).toMatchObject({ files: 1 });
  expect(new Set(asked)).toEqual(new Set([away]));
});

// protects=a Document whose file OneDrive takes off the disk keeps its text through a look, an update that reads files again, and is read anew only once it is back; fails_when=its text is lost, or the update reads (and so downloads) the file; no_claim=when OneDrive frees up space.
test("a file read before OneDrive took it off the disk keeps its text through an update", async (context) => {
  const folder = await createSourceFolder();
  const path = await writeSourceFile(folder, "Tides.md", TIDES);
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir, windows());
  const [before] = await linkAndProcess(first, folder);
  if (!before) throw new Error("Nothing was linked.");
  await takeOffDisk(path, context);
  await first.reconcileDocuments();
  first.close();

  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run("UPDATE documents SET processing_version = 7");
  db.close();

  const { asked, linkedFolders } = windows();
  const core = startCore(dataDir, { linkedFolders });
  await vi.waitFor(() => expect(asked).toContain(path));
  await core.reconcileDocuments();
  const [after] = await core.listDocuments();
  expect(after).toMatchObject({
    id: before.id,
    status: "ready",
    fileStatus: "available",
    contentHash: before.contentHash,
  });
  expect(JSON.stringify(await core.readDocumentText(before.id))).toContain(TIDES.trim());

  await writeFile(path, "Spring tides come twice a month.\n");
  await core.reconcileDocuments();
  await waitForDocuments(core, ([now]) => {
    expect(now).toMatchObject({ id: before.id, status: "ready" });
    expect(now?.contentHash).not.toBe(before.contentHash);
  });
});

// protects=the Documents of a folder linked while the app still read online-only files stay when it no longer does; fails_when=the look after the update removes one or calls it missing; no_claim=files that were never read.
test("a folder linked before keeps the Documents whose files are online-only", async (context) => {
  const folder = await createSourceFolder();
  const paths = [
    await writeSourceFile(folder, "Tides.md", TIDES),
    await writeSourceFile(folder, "潮汐.md", "大潮出现在新月和满月。\n"),
  ];
  const dataDir = await createTempDataFolder();
  const first = startCore(dataDir, { linkedFolders: { detectDatalessFiles: false } });
  const before = await linkAndProcess(first, folder);
  expect(before).toHaveLength(2);
  first.close();
  for (const path of paths) await takeOffDisk(path, context);

  const core = startCore(dataDir, windows());
  await core.reconcileDocuments();
  const now = await core.listDocuments();
  expect(now.map(({ id }) => id).sort()).toEqual(before.map(({ id }) => id).sort());
  expect(now.map(({ status, fileStatus }) => `${status} ${fileStatus}`)).toEqual([
    "ready available",
    "ready available",
  ]);
});

// protects=evicting an already-indexed file to a macOS .icloud stub keeps its text standing without falsely marking it changed-online; fails_when=the stub's zero size makes checkKnown report changed-online
test("evicting an already-indexed file to a macOS .icloud stub does not mark it changed-online", async () => {
  const folder = await createSourceFolder();
  const path = await writeSourceFile(folder, "Paper.md", TIDES);
  const core = startCore(await createTempDataFolder());
  try {
    const [doc] = await linkAndProcess(core, folder);
    if (!doc) throw new Error("Nothing was linked.");
    await rm(path);
    await writeSourceFile(folder, ".Paper.md.icloud", "bplist00stub");
    await core.reconcileDocuments();
    expect(await core.listDocuments()).toMatchObject([
      { id: doc.id, status: "ready", fileStatus: "available" },
    ]);
    expect(
      (await core.listUnreadFiles()).find((each) => each.documentId === doc.id)?.reason,
    ).not.toBe("changed-online");
  } finally {
    core.close();
  }
});

// protects=a Document already marked as changed and unread keeps that mark when its file becomes an .icloud stub; fails_when=the stub branch clears the changed mark
test("a Document already marked changed keeps that mark when its file becomes an .icloud stub", async (context) => {
  const folder = await createSourceFolder();
  const path = await writeSourceFile(folder, "Paper.md", TIDES);
  const core = startCore(await createTempDataFolder(), windows());
  try {
    const [doc] = await linkAndProcess(core, folder);
    if (!doc) throw new Error("Nothing was linked.");
    // Grow the file and take it off disk so reconcile marks it changed-online.
    await truncate(path, 0);
    await truncate(path, Buffer.byteLength(TIDES) + 64);
    if ((await lstat(path)).blocks !== 0) context.skip("This disk keeps no sparse files.");
    await core.reconcileDocuments();
    expect((await core.listUnreadFiles()).find((each) => each.documentId === doc.id)?.reason).toBe(
      "changed-online",
    );
    // Now evict to a macOS .icloud placeholder stub: the changed mark must stay.
    await rm(path);
    await writeSourceFile(folder, ".Paper.md.icloud", "bplist00stub");
    await core.reconcileDocuments();
    expect((await core.listUnreadFiles()).find((each) => each.documentId === doc.id)?.reason).toBe(
      "changed-online",
    );
  } finally {
    core.close();
  }
});
