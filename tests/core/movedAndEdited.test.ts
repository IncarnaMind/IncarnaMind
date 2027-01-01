import { constants } from "node:fs";
import { copyFile, link, mkdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE, type Document, type Folder, type WatchListener } from "../../src/core";
import { isInside, type StatIdentity } from "../../src/core/documents/files";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, manualClock, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { failDocumentMoveCommits } from "../helpers/failingStorage";
import { docxOf } from "../helpers/office";
import { seedDocumentTag, seedTag } from "../helpers/tags";

/*
 * A file moved and edited where IncarnaMind didn't see it is still its
 * Document (#389): on the same disk by its device, file number and creation
 * time; from another disk as the one clear candidate. Two different files
 * are never one Document. Other disks and file systems are stood in for by
 * the stat the core reads them with, since a test has one disk.
 */

const NOTES = "# Notes\n\nRivers carry silt down to the delta.\n";
const PAPER = "# Paper\n\nNeap tides are the smallest of the month.\n";
const OTHER = "# Other\n\nEstuaries mix fresh water with the sea.\n";
const EDIT = "\nAdded later: the delta grows each year.\n";

type Identity = Awaited<ReturnType<StatIdentity>>;

/** The core's stat, with what `as` makes of each file's real identity. A file that isn't there isn't. */
const statAs =
  (as: (path: string, real: Identity) => Identity): StatIdentity =>
  async (path) => {
    const real = await stat(path, { bigint: true });
    return as(path, { dev: real.dev, ino: real.ino, birthtimeNs: real.birthtimeNs });
  };

/** The files in `drive` are on another disk: another device, and other file numbers. */
const onAnotherDisk = (drive: string) =>
  statAs((path, real) =>
    isInside(drive, path) ? { ...real, dev: real.dev + 1n, ino: real.ino + 1_000_000n } : real,
  );

const folderAt = (folders: readonly Folder[], relativePath: string) => {
  const folder = folders.find((each) => each.relativePath === relativePath);
  if (!folder) throw new Error(`No Folder at "${relativePath}".`);
  return folder;
};

const byId = (documents: readonly Document[], id: string | undefined) => {
  const document = documents.find((each) => each.id === id);
  if (!document) throw new Error(`No Document ${id}.`);
  return document;
};

describe("A file moved and edited where IncarnaMind didn't see it", { timeout: 60_000 }, () => {
  test("while the app runs, in a Linked folder and as a file added on its own, its new path reported before its old one", async () => {
    const library = await createSourceFolder();
    const downloads = await createSourceFolder();
    const desk = await createSourceFolder();
    const notesPath = await writeSourceFile(library, "A/notes.md", NOTES);
    // Reports what the test says changed, as a watcher does once a path has settled.
    const listeners = new Map<string, WatchListener>();
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (root, listener) => {
          listeners.set(root, listener);
          return { close: () => {} };
        },
      },
    });
    const [notes] = await linkAndProcess(core, library);
    const [paper] = await addAndProcess(core, [
      await writeSourceFile(downloads, "paper.md", PAPER),
      await writeSourceFile(desk, "desk.md", OTHER),
    ]);
    const tag = seedTag(dataDir, { name: "Coast" });
    seedDocumentTag(dataDir, notes?.id as string, tag.id);
    seedDocumentTag(dataDir, paper?.id as string, tag.id);

    const movedNotes = join(library, "B", "notes.md");
    await mkdir(join(library, "B"));
    await rename(notesPath, movedNotes);
    await writeFile(movedNotes, `${NOTES}${EDIT}`);
    const movedPaper = join(desk, "paper.md");
    await rename(join(downloads, "paper.md"), movedPaper);
    await writeFile(movedPaper, `${PAPER}${EDIT}`);
    // Nothing has said yet that the old files are gone.
    listeners.get(library)?.onChange([join(library, "B"), movedNotes]);
    listeners.get(desk)?.onChange([movedPaper]);

    await waitForDocuments(core, (current) => {
      expect(byId(current, notes?.id)).toMatchObject({
        path: movedNotes,
        contentHash: sha256(`${NOTES}${EDIT}`),
        status: "ready",
      });
      expect(byId(current, paper?.id)).toMatchObject({
        path: movedPaper,
        contentHash: sha256(`${PAPER}${EDIT}`),
        status: "ready",
      });
    });
    // Their old paths, reported late, and a reconcile change nothing.
    listeners.get(library)?.onChange([notesPath]);
    listeners.get(downloads)?.onChange([join(downloads, "paper.md")]);
    await core.reconcileDocuments();
    const documents = await core.listDocuments();
    expect(documents).toHaveLength(3);
    expect(documents.map((each) => each.fileStatus)).toEqual([
      "available",
      "available",
      "available",
    ]);
    expect(byId(documents, notes?.id).folderId).toBe(folderAt(await core.listFolders(), "B").id);
    for (const id of [notes?.id, paper?.id]) {
      expect(byId(documents, id).tags).toEqual([expect.objectContaining({ tagId: tag.id })]);
      expect(
        await core.searchPassages("grows", { mode: "keyword", documentIds: [id as string] }),
      ).toHaveLength(1);
    }
  });

  test("while its move can't be saved, nothing is read from the path the Library didn't store (#4961)", async () => {
    const library = await createSourceFolder();
    const path = await writeSourceFile(library, "A/notes.md", NOTES);
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const [notes] = await linkAndProcess(core, library);
    const found = () =>
      core.searchPassages("grows", { mode: "keyword", documentIds: [notes?.id as string] });

    const moved = join(library, "B", "notes.md");
    await mkdir(join(library, "B"));
    await rename(path, moved);
    await writeFile(moved, `${NOTES}${EDIT}`);
    // Its turn to be read hadn't come yet: a Document already read keeps its text either way.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run("UPDATE documents SET status = 'queued' WHERE id = ?", [notes?.id as string]);
    db.close();
    const saveAgain = failDocumentMoveCommits(dataDir);
    await core.reconcileDocuments().catch(() => {});
    saveAgain();

    // A file added now is read after whatever was queued before it.
    const desk = await createSourceFolder();
    await addAndProcess(core, [await writeSourceFile(desk, "desk.md", OTHER)]);
    expect(byId(await core.listDocuments(), notes?.id).path).toBe(path);
    expect(await found()).toEqual([]);

    await core.reconcileDocuments();
    await waitForDocuments(core, (current) =>
      expect(byId(current, notes?.id)).toMatchObject({ path: moved, status: "ready" }),
    );
    expect(await found()).toHaveLength(1);
  });

  test("indexed before IncarnaMind knew files on their disks, a Document is known by its file once it is seen again", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const path = await writeSourceFile(library, "notes.md", NOTES);
    const first = startCore(dataDir);
    const [notes] = await linkAndProcess(first, library);
    await first.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.exec(`
        DROP INDEX documents_by_file_number;
        ALTER TABLE documents DROP COLUMN file_device;
        ALTER TABLE documents DROP COLUMN file_number;
        ALTER TABLE documents DROP COLUMN file_created_ns;
        DELETE FROM schema_migrations WHERE version = 68;
      `);
    } finally {
      db.close();
    }
    const second = startCore(dataDir);
    await second.reconcileDocuments();
    await second.close();

    const moved = join(library, "Sub", "notes.md");
    await mkdir(join(library, "Sub"));
    await rename(path, moved);
    await writeFile(moved, `${NOTES}${EDIT}`);
    const third = startCore(dataDir);
    await third.reconcileDocuments();

    const documents = await waitForDocuments(third, (current) => {
      expect(current).toEqual([
        expect.objectContaining({
          id: notes?.id,
          path: moved,
          contentHash: sha256(`${NOTES}${EDIT}`),
          status: "ready",
        }),
      ]);
    });
    expect(documents[0]?.fileStatus).toBe("available");
  });
});

describe("A file moved to another disk and edited", { timeout: 60_000 }, () => {
  test("is the Document it was when that is the one clear candidate", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const drive = await createSourceFolder();
    const path = await writeSourceFile(library, "notes.md", NOTES);
    await writeSourceFile(library, "other.md", OTHER);
    const linkedFolders = { stat: onAnotherDisk(drive) };
    const first = startCore(dataDir, { linkedFolders });
    const notes = documentAt(await linkAndProcess(first, library), path);
    const onDrive = await first.addLinkedFolder(drive);
    await first.close();
    const moved = join(drive, "notes.md");
    await rename(path, moved);
    await writeSourceFile(drive, "notes.md", `${NOTES}${EDIT}`);

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();

    const documents = await waitForDocuments(second, (current) => {
      expect(byId(current, notes.id)).toMatchObject({
        path: moved,
        linkedFolderId: onDrive.id,
        contentHash: sha256(`${NOTES}${EDIT}`),
        fileStatus: "available",
        status: "ready",
      });
    });
    expect(documents).toHaveLength(2);
  });

  test("isn't matched when two Documents fit, two files have its name, or its name changed", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const drive = await createSourceFolder();
    const first = startCore(dataDir, { linkedFolders: { stat: onAnotherDisk(drive) } });
    const files = {
      a: await writeSourceFile(library, "A/notes.md", NOTES),
      b: await writeSourceFile(library, "B/notes.md", `${NOTES}More notes.\n`),
      summary: await writeSourceFile(library, "summary.md", PAPER),
      report: await writeSourceFile(library, "report.md", OTHER),
    };
    const stay = await writeSourceFile(library, "stay.md", "# Stay\n\nUnmoved.\n");
    const before = (await linkAndProcess(first, library)).filter((each) => each.path !== stay);
    await first.addLinkedFolder(drive);
    await first.close();
    for (const file of Object.values(files)) await rm(file);
    // Two Documents named notes.md went; two files named summary.md came; report.md was renamed.
    const arrived = [
      await writeSourceFile(drive, "notes.md", `${NOTES}${EDIT}`),
      await writeSourceFile(drive, "X/summary.md", `${PAPER}${EDIT}`),
      await writeSourceFile(drive, "Y/summary.md", `${PAPER}${EDIT}Y.\n`),
      await writeSourceFile(drive, "report v2.md", `${OTHER}${EDIT}`),
    ];

    const second = startCore(dataDir, { linkedFolders: { stat: onAnotherDisk(drive) } });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      for (const path of arrived) expect(documentAt(current, path).status).toBe("ready");
    });

    const old = new Set(before.map((each) => each.id));
    for (const path of arrived) expect(old.has(documentAt(documents, path).id)).toBe(false);
    for (const document of before) {
      expect(byId(documents, document.id)).toMatchObject({
        path: document.path,
        fileStatus: "missing",
      });
    }
  });

  test("is matched to a Document found missing in the last pass, not to one missing for longer", async () => {
    const library = await createSourceFolder();
    const drive = await createSourceFolder();
    const notesPath = await writeSourceFile(library, "notes.md", NOTES);
    const otherPath = await writeSourceFile(library, "other.md", OTHER);
    const listeners = new Map<string, WatchListener>();
    const core = startCore(await createTempDataFolder(), {
      linkedFolders: {
        stat: onAnotherDisk(drive),
        // Reports only what the test says changed, one pass at a time.
        watch: (root, listener) => {
          listeners.set(root, listener);
          return { close: () => {} };
        },
      },
    });
    const before = await linkAndProcess(core, library);
    await linkAndProcess(core, drive);
    const report = (root: string, path: string) => listeners.get(root)?.onChange([path]);
    const notes = documentAt(before, notesPath);
    const other = documentAt(before, otherPath);

    await rm(notesPath);
    report(library, notesPath);
    await waitForDocuments(core, (current) => {
      expect(byId(current, notes.id).fileStatus).toBe("missing");
    });
    const movedNotes = await writeSourceFile(drive, "notes.md", `${NOTES}${EDIT}`);
    report(drive, movedNotes);
    await waitForDocuments(core, (current) => {
      expect(byId(current, notes.id)).toMatchObject({ path: movedNotes, status: "ready" });
    });

    await rm(otherPath);
    report(library, otherPath);
    await waitForDocuments(core, (current) => {
      expect(byId(current, other.id).fileStatus).toBe("missing");
    });
    const unrelated = await writeSourceFile(library, "unrelated.md", PAPER);
    report(library, unrelated);
    await waitForDocuments(core, (current) => {
      expect(documentAt(current, unrelated).status).toBe("ready");
    });
    const movedOther = await writeSourceFile(drive, "other.md", `${OTHER}${EDIT}`);
    report(drive, movedOther);
    const documents = await waitForDocuments(core, (current) => {
      expect(documentAt(current, movedOther).status).toBe("ready");
    });

    expect(documentAt(documents, movedOther).id).not.toBe(other.id);
    expect(byId(documents, other.id)).toMatchObject({ path: otherPath, fileStatus: "missing" });
  });
});

describe("Two different files are never one Document", { timeout: 60_000 }, () => {
  test("a new file given a deleted file's number is told apart by its creation time", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const deleted = await writeSourceFile(library, "notes.md", NOTES);
    const kept = await writeSourceFile(library, "kept.md", PAPER);
    const identities = new Map<string, Identity>([
      [deleted, { dev: 7n, ino: 42n, birthtimeNs: 1_000n }],
      [kept, { dev: 7n, ino: 43n, birthtimeNs: 1_000n }],
    ]);
    const linkedFolders = { stat: statAs((path, real) => identities.get(path) ?? real) };
    const first = startCore(dataDir, { linkedFolders });
    const before = await linkAndProcess(first, library);
    await first.close();
    await rm(deleted);
    // On the same disk: a new file gets the deleted one's number, at a later creation time.
    const reused = await writeSourceFile(library, "Sub/minutes.md", `${NOTES}${EDIT}`);
    identities.set(reused, { dev: 7n, ino: 42n, birthtimeNs: 2_000n });
    // The control: moved and edited, keeping its number and creation time.
    const moved = join(library, "Sub", "kept.md");
    await rename(kept, moved);
    await writeFile(moved, `${PAPER}${EDIT}`);
    identities.set(moved, { dev: 7n, ino: 43n, birthtimeNs: 1_000n });

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      expect(documentAt(current, reused).status).toBe("ready");
      expect(documentAt(current, moved).status).toBe("ready");
    });

    expect(documentAt(documents, moved).id).toBe(documentAt(before, kept).id);
    expect(documentAt(documents, reused).id).not.toBe(documentAt(before, deleted).id);
    expect(byId(documents, documentAt(before, deleted).id).fileStatus).toBe("missing");
  });

  test("a Save As copy under a new name, a Duplicate and a second link to a file are new Documents, even once the original is gone", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const report = await writeSourceFile(library, "report.md", NOTES);
    const paper = await writeSourceFile(library, "paper.md", PAPER);
    const tides = await writeSourceFile(library, "tides.md", OTHER);
    const first = startCore(dataDir);
    const before = await linkAndProcess(first, library);
    await first.close();
    // Save As under a new name, with changes, then the original deleted.
    const savedAs = await writeSourceFile(library, "Archive/report final.md", `${NOTES}${EDIT}`);
    await rm(report);
    // Duplicated (cloned where the file system can), the copy edited, the original deleted.
    const duplicate = join(library, "paper copy.md");
    await copyFile(paper, duplicate, constants.COPYFILE_FICLONE);
    await writeFile(duplicate, `${PAPER}${EDIT}`);
    await rm(paper);
    // A second link to a file that stays.
    const linked = join(library, "Archive", "tides.md");
    await link(tides, linked);

    const second = startCore(dataDir);
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      for (const path of [savedAs, duplicate, linked]) {
        expect(documentAt(current, path).status).toBe("ready");
      }
    });

    const old = new Set(before.map((each) => each.id));
    for (const path of [savedAs, duplicate, linked]) {
      expect(old.has(documentAt(documents, path).id)).toBe(false);
    }
    expect(byId(documents, documentAt(before, report).id)).toMatchObject({
      path: report,
      fileStatus: "missing",
    });
    expect(byId(documents, documentAt(before, paper).id)).toMatchObject({
      path: paper,
      fileStatus: "missing",
    });
    expect(byId(documents, documentAt(before, tides).id)).toMatchObject({
      path: tides,
      fileStatus: "available",
    });
  });

  test("a Document in Recently deleted isn't the file it had, moved, edited or not, on this disk or another", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const drive = await createSourceFolder();
    const linkedFolders = { stat: onAnotherDisk(drive) };
    const paths = {
      edited: await writeSourceFile(library, "notes.md", NOTES),
      unedited: await writeSourceFile(library, "paper.md", PAPER),
      toDrive: await writeSourceFile(library, "report.md", OTHER),
    };
    const first = startCore(dataDir, { linkedFolders });
    const before = await linkAndProcess(first, library);
    await first.addLinkedFolder(drive);
    const deleted = Object.values(paths).map((path) => documentAt(before, path).id);
    for (const id of deleted) await first.deleteDocument(id);
    await first.close();
    const moved = {
      edited: join(library, "Sub", "notes.md"),
      unedited: join(library, "Sub", "paper.md"),
      toDrive: join(drive, "report.md"),
    };
    await mkdir(join(library, "Sub"));
    for (const key of ["edited", "unedited", "toDrive"] as const) {
      await rename(paths[key], moved[key]);
    }
    await writeFile(moved.edited, `${NOTES}${EDIT}`);
    await writeSourceFile(drive, "report.md", `${OTHER}${EDIT}`);

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      for (const path of Object.values(moved)) {
        expect(documentAt(current, path).status).toBe("ready");
      }
    });

    expect(documents).toHaveLength(3);
    for (const document of documents) expect(deleted).not.toContain(document.id);
    expect((await second.listDeleted()).map((item) => item.id).sort()).toEqual([...deleted].sort());
  });
});

/** Saves as Word and Pages do (#604): the new content goes into a file beside it, which then replaces it. */
async function saveByReplacing(path: string, contents: Buffer): Promise<void> {
  const beside = join(dirname(path), `.~${basename(path)}`);
  await writeFile(beside, contents);
  await rename(beside, path);
}

const HARBOUR_V1 = docxOf([{ text: "Harbour report", heading: 1 }, { text: NOTES }]);
const HARBOUR_V2 = docxOf([
  { text: "Harbour report", heading: 1 },
  { text: NOTES },
  { text: "Added later: the harbour wall was raised by a metre." },
]);

/**
 * Makes the next start the first with migration 0205, for which the version read of each file at
 * `paths` seems older than the file, so that it is compared again (#4952).
 */
function beforeLookingAgain(dataDir: string, paths: readonly string[]): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    for (const path of paths) {
      db.run(
        `UPDATE document_pages SET version_at = '2001-01-01T00:00:00.000Z'
         WHERE document_id = (SELECT id FROM documents WHERE path = ?)`,
        [path],
      );
    }
    db.run("DELETE FROM schema_migrations WHERE version = 205");
  } finally {
    db.close();
  }
}

/**
 * A Linked folder with Harbour.docx in it, tagged, whose file is then moved
 * into a subfolder while the app is closed and saved by replacing it, as
 * Word and Pages save. `keepCreated` keeps the old file's creation time on the
 * new one, as Word does; its stat stands in for that, since a test can't set it.
 */
async function movedAndSavedByReplacing({ keepCreated }: { keepCreated: boolean }) {
  const dataDir = await createTempDataFolder();
  const library = await createSourceFolder();
  const path = await writeSourceFile(library, "Harbour.docx", HARBOUR_V1);
  await writeSourceFile(library, "Notes.md", NOTES);
  const created = new Map<string, bigint>();
  const linkedFolders = {
    stat: statAs((at, real) => ({ ...real, birthtimeNs: created.get(at) ?? real.birthtimeNs })),
  };
  const first = startCore(dataDir, { linkedFolders });
  const before = await linkAndProcess(first, library);
  const harbour = documentAt(before, path);
  const tag = seedTag(dataDir, { name: "Harbours" });
  seedDocumentTag(dataDir, harbour.id, tag.id);
  await first.close();
  const original = await stat(path, { bigint: true });
  const moved = join(library, "Reports", "Harbour.docx");
  await mkdir(join(library, "Reports"));
  await rename(path, moved);
  await saveByReplacing(moved, HARBOUR_V2);
  const saved = await stat(moved, { bigint: true });
  expect(saved.ino).not.toBe(original.ino);
  if (keepCreated) created.set(moved, original.birthtimeNs);
  return { dataDir, library, linkedFolders, before, harbour, tag, path, moved };
}

describe("A file an editor saved by replacing it, after it was moved (#604)", {
  timeout: 60_000,
}, () => {
  test("with its creation time kept, as Word saves, is still its Document, with its Tags and Folder", async () => {
    const { dataDir, linkedFolders, before, harbour, tag, moved } = await movedAndSavedByReplacing({
      keepCreated: true,
    });

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      expect(byId(current, harbour.id)).toMatchObject({
        contentHash: sha256(HARBOUR_V2),
        status: "ready",
      });
    });

    expect(documents.map((each) => each.id).sort()).toEqual(before.map((each) => each.id).sort());
    expect(byId(documents, harbour.id)).toMatchObject({
      path: moved,
      fileStatus: "available",
      folderId: folderAt(await second.listFolders(), "Reports").id,
      tags: [expect.objectContaining({ tagId: tag.id, source: "user" })],
    });
  });

  test.each([
    ["", false],
    [", also as the app is updated to look at it again (#4952)", true],
  ])(
    "with a new creation time, as Pages saves, is still its Document when it is newer and the only one with its name%s",
    async (_when, lookingAgain) => {
      const { dataDir, linkedFolders, before, harbour, tag, path, moved } =
        await movedAndSavedByReplacing({ keepCreated: false });
      if (lookingAgain) beforeLookingAgain(dataDir, [path]);

      const second = startCore(dataDir, { linkedFolders });
      await second.reconcileDocuments();
      const documents = await waitForDocuments(second, (current) => {
        expect(byId(current, harbour.id)).toMatchObject({
          contentHash: sha256(HARBOUR_V2),
          status: "ready",
        });
      });

      expect(documents).toHaveLength(before.length);
      expect(byId(documents, harbour.id)).toMatchObject({
        path: moved,
        tags: [expect.objectContaining({ tagId: tag.id })],
      });
    },
  );

  test.each([
    ["", false],
    [", also as the app is updated to look at one of them again (#4952)", true],
  ])(
    "isn't matched when two Documents with its name went, or two new files have its name%s",
    async (_when, lookingAgain) => {
      const dataDir = await createTempDataFolder();
      const library = await createSourceFolder();
      const paths = {
        a: await writeSourceFile(library, "A/Report.docx", HARBOUR_V1),
        b: await writeSourceFile(library, "B/Report.docx", docxOf([{ text: PAPER }])),
        notes: await writeSourceFile(library, "Minutes.docx", docxOf([{ text: OTHER }])),
      };
      const first = startCore(dataDir);
      const before = await linkAndProcess(first, library);
      await first.close();
      if (lookingAgain) beforeLookingAgain(dataDir, [paths.a]);
      // Both Report.docx went; one came back elsewhere, saved by replacing.
      await rm(paths.a);
      await rm(paths.b);
      const report = await writeSourceFile(library, "C/Report.docx", HARBOUR_V1);
      await saveByReplacing(report, HARBOUR_V2);
      // Minutes.docx went, and two new files have its name.
      await rm(paths.notes);
      const twins = [
        await writeSourceFile(library, "X/Minutes.docx", docxOf([{ text: `${OTHER}${EDIT}` }])),
        await writeSourceFile(library, "Y/Minutes.docx", docxOf([{ text: `${OTHER}Y.` }])),
      ];

      const second = startCore(dataDir);
      await second.reconcileDocuments();
      const documents = await waitForDocuments(second, (current) => {
        for (const path of [report, ...twins])
          expect(documentAt(current, path).status).toBe("ready");
      });

      const old = new Set(before.map((each) => each.id));
      for (const path of [report, ...twins])
        expect(old.has(documentAt(documents, path).id)).toBe(false);
      for (const document of before)
        expect(byId(documents, document.id).fileStatus).toBe("missing");
    },
  );

  test("a Finder Duplicate and a Save As under a new name are new Documents, even once the original is gone", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const harbour = await writeSourceFile(library, "Harbour.docx", HARBOUR_V1);
    const estuary = await writeSourceFile(library, "Estuary.docx", docxOf([{ text: PAPER }]));
    const first = startCore(dataDir);
    const before = await linkAndProcess(first, library);
    await first.close();
    // Duplicated in the Finder (cloned where the file system can), the copy edited, the original deleted.
    const duplicate = join(library, "Harbour copy.docx");
    await copyFile(harbour, duplicate, constants.COPYFILE_FICLONE);
    await saveByReplacing(duplicate, HARBOUR_V2);
    await rm(harbour);
    // Saved As under a new name, the original deleted.
    const savedAs = await writeSourceFile(
      library,
      "Archive/Estuary final.docx",
      docxOf([{ text: `${PAPER}${EDIT}` }]),
    );
    await rm(estuary);

    const second = startCore(dataDir);
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      for (const path of [duplicate, savedAs])
        expect(documentAt(current, path).status).toBe("ready");
    });

    const old = new Set(before.map((each) => each.id));
    for (const path of [duplicate, savedAs])
      expect(old.has(documentAt(documents, path).id)).toBe(false);
    for (const document of before) expect(byId(documents, document.id).fileStatus).toBe("missing");
  });
});

describe("Files on any system", { timeout: 60_000 }, () => {
  test("a file system without file numbers or creation times finds a moved file by its content, and a moved and edited one by its name", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    const linkedFolders = {
      stat: statAs((path, real) => ({
        dev: real.dev,
        ino: basename(path).startsWith("unnumbered") ? 0n : real.ino,
        birthtimeNs: basename(path).startsWith("untimed") ? 0n : real.birthtimeNs,
      })),
    };
    const paths = {
      unnumbered: await writeSourceFile(library, "unnumbered.md", NOTES),
      untimed: await writeSourceFile(library, "untimed.md", PAPER),
      unedited: await writeSourceFile(library, "unnumbered unedited.md", OTHER),
    };
    const first = startCore(dataDir, { linkedFolders });
    const before = await linkAndProcess(first, library);
    await first.close();
    await mkdir(join(library, "Sub"));
    const moved = {
      unnumbered: join(library, "Sub", "unnumbered.md"),
      untimed: join(library, "Sub", "untimed.md"),
      unedited: join(library, "Sub", "unnumbered unedited.md"),
    };
    for (const key of ["unnumbered", "untimed", "unedited"] as const) {
      await rename(paths[key], moved[key]);
    }
    await writeFile(moved.unnumbered, `${NOTES}${EDIT}`);
    await writeFile(moved.untimed, `${PAPER}${EDIT}`);

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      for (const path of Object.values(moved)) {
        expect(documentAt(current, path).status).toBe("ready");
      }
    });

    // Moved without changes, still found by its content.
    expect(documentAt(documents, moved.unedited).id).toBe(documentAt(before, paths.unedited).id);
    // Moved and edited: the one Document with its name whose file went, as an editor's save is (#604).
    for (const key of ["unnumbered", "untimed"] as const) {
      expect(documentAt(documents, moved[key]).id).toBe(documentAt(before, paths[key]).id);
    }
    expect(documents).toHaveLength(3);
  });

  test("file numbers too big for a JavaScript number, as Windows' are, are compared exactly", async () => {
    const dataDir = await createTempDataFolder();
    const library = await createSourceFolder();
    // 2^60 and up: neighbouring numbers are one JavaScript number. The creation times are alike.
    const linkedFolders = {
      stat: statAs((_path, real) => ({
        dev: real.dev,
        ino: (1n << 60n) + real.ino,
        birthtimeNs: 1_790_000_000_000_000_000n,
      })),
    };
    const deleted = await writeSourceFile(library, "a.md", NOTES);
    const kept = await writeSourceFile(library, "b.md", PAPER);
    const first = startCore(dataDir, { linkedFolders });
    const before = await linkAndProcess(first, library);
    await first.close();
    await rm(deleted);
    const moved = join(library, "Sub", "b.md");
    await mkdir(join(library, "Sub"));
    await rename(kept, moved);
    await writeFile(moved, `${PAPER}${EDIT}`);

    const second = startCore(dataDir, { linkedFolders });
    await second.reconcileDocuments();
    const documents = await waitForDocuments(second, (current) => {
      expect(documentAt(current, moved).status).toBe("ready");
    });

    expect(documentAt(documents, moved).id).toBe(documentAt(before, kept).id);
    expect(byId(documents, documentAt(before, deleted).id).fileStatus).toBe("missing");
  });

  // protects=an atomic replacement on the same device with identical size and preserved mtime is detected and hashed once, while a changed device alone updates the stored identity without hashing; fails_when=stale text stands permanently, an unchanged file re-hashes on every pass, or remounting an external disk/share re-hashes every file
  test("same device with a new file number hashes once, and a changed device alone updates identity without hashing", async () => {
    const dataDir = await createTempDataFolder();
    const folder = await createSourceFolder();
    const filePath = join(folder, "Report.md");
    const oldText = "Revenue was $10 million this quarter.\n";
    const newText = "Revenue was $90 million this quarter.\n";
    expect(Buffer.byteLength(oldText)).toBe(Buffer.byteLength(newText));
    const past = new Date(Date.now() - 60_000);
    await writeFile(filePath, oldText);
    await utimes(filePath, past, past);

    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const [before] = await linkAndProcess(core, folder);
    if (!before) throw new Error("Not linked.");

    const staging = join(folder, ".staging.tmp");
    await writeFile(staging, newText);
    await utimes(staging, past, past);
    await rename(staging, filePath);

    await core.reconcileDocuments();
    const after = await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, filePath).contentHash).not.toBe(before.contentHash);
    });
    expect(documentAt(after, filePath).id).toBe(before.id);
    const readRow = () =>
      queryDatabase<{ file_device: string; file_number: string; updated_at: string }>(
        dataDir,
        `SELECT file_device, file_number, updated_at FROM documents WHERE id = '${before.id}'`,
      )[0];
    const baseline = readRow();
    if (!baseline) throw new Error("Missing document row.");

    // Same size, time and file number, another device (e.g. remounted external drive or share):
    // must NOT hash (updated_at stays unchanged), and must store the new mount's identity.
    clock.advance(60_000);
    const db1 = openDatabase(join(dataDir, DATABASE_FILE));
    db1.run("UPDATE documents SET file_device = 'other-device' WHERE id = ?", [before.id]);
    db1.close();
    await core.reconcileDocuments();
    const afterDevice = readRow();
    expect(afterDevice?.file_device).toBe(baseline.file_device);
    expect(afterDevice?.file_number).toBe(baseline.file_number);
    expect(afterDevice?.updated_at).toBe(baseline.updated_at);

    // Same device, another file number: hashes once, stores the new number, and doesn't hash again.
    clock.advance(60_000);
    const db2 = openDatabase(join(dataDir, DATABASE_FILE));
    db2.run("UPDATE documents SET file_number = '42' WHERE id = ?", [before.id]);
    db2.close();
    await core.reconcileDocuments();
    const afterNumber = readRow();
    expect(afterNumber?.file_number).toBe(baseline.file_number);
    expect(afterNumber?.updated_at).not.toBe(baseline.updated_at);

    clock.advance(60_000);
    await core.reconcileDocuments();
    const afterSecond = readRow();
    expect(afterSecond?.updated_at).toBe(afterNumber?.updated_at);
    await core.close();
  });
});
