/**
 * A folder linked again within 30 days of its unlinking has its files' highlights and check results
 * back (#5129), and a result comes back only as true as it is: a file that changed meanwhile is
 * to check again.
 */
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { checkingCore } from "../helpers/checkedFiles";
import { manualClock, queryDatabase } from "../helpers/core";
import {
  createSourceFolder,
  documentAt,
  linkAndProcess,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

const DAY = 24 * 60 * 60 * 1000;
const LINES = ["The harbour has 42 moorings.", "The ferry runs until ten."];
const FACTS = `# Harbour facts\n\n${LINES.join("\n\n")}\n`;

async function setUp() {
  const clock = manualClock();
  const checking = await checkingCore(() => "supported", undefined, { now: clock.now });
  const { core, press } = checking;
  const files = await createSourceFolder();
  const facts = await writeSourceFile(files, "Harbour facts.md", FACTS);
  const report = await writeSourceFile(
    files,
    "Report.md",
    `# Report\n\n${LINES.join(" It is busy.\n\n")}\n`,
  );
  await linkAndProcess(core, files);
  const [linked] = await core.listLinkedFolders();
  const [folder] = (await core.getLibrary()).groups;
  if (!linked || !folder) throw new Error("The folder wasn't linked.");
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const checked = documentAt(await core.listDocuments(), report);
  await press({ kind: "file", documentId: checked.id });
  await highlight(core, checked.id);
  return {
    ...checking,
    clock,
    files,
    facts,
    report,
    folder,
    documentId: checked.id,
    unlink: async () => {
      for (const each of await core.listLinkedFolders()) await core.removeLinkedFolder(each.id);
    },
  };
}

const highlight = (core: Core, documentId: string) =>
  core.createAnnotation({
    documentId,
    parts: [{ unit: null, text: "The harbour has 42 moorings." }],
    colour: "yellow",
  });

/** What the file at this path has: its check as every list says it, and its highlights. */
async function has(core: Core, path: string) {
  const { id: documentId } = documentAt(await core.listDocuments(), path);
  const [check] = await core.checkStates([{ kind: "file", documentId }]);
  return {
    documentId,
    check: check?.kind,
    outdated: check && "outdated" in check ? (check.outdated ?? 0) : 0,
    highlights: (await core.listAnnotations(documentId)).length,
  };
}

describe("a folder unlinked, then linked again", { timeout: 60_000 }, () => {
  // protects=linked again within 30 days, a file has its highlights and check results, in the Folder it was in; fails_when=they are gone, or a second copy of the Document is listed
  test("29 days later its files have their highlights and check results", async () => {
    const { core, clock, files, report, documentId, folder, unlink } = await setUp();
    const before = await has(core, report);
    expect(before).toEqual({ documentId, check: "checked", outdated: 0, highlights: 1 });

    await unlink();
    expect(await core.listDocuments()).toEqual([]);
    clock.advance(29 * DAY);
    const told = new Map<string, string | null>();
    core.on("library.assignments", (filed) => {
      for (const each of filed) told.set(each.documentId, each.groupId);
    });
    await linkAndProcess(core, files);

    expect(await has(core, report)).toEqual(before);
    // An open window lists them in their Folder without reading everything again.
    expect([...told.values()]).toEqual([folder.id, folder.id]);
    expect(await core.listDocuments()).toHaveLength(2);
    const library = await core.getLibrary();
    expect(library.groups).toMatchObject([
      { id: folder.id, name: folder.name, boundFolderId: folder.boundFolderId },
    ]);
    expect(library.assignments.map((each) => each.groupId)).toEqual([folder.id, folder.id]);
  });

  // protects=31 days later nothing of them is left: not the highlights, nor the words the check held; fails_when=a client's words stay in the data folder after the days the dialog names
  test("31 days later they are gone, and what they held of the files with them", async () => {
    const { core, dataDir, clock, files, report, unlink } = await setUp();
    const held = () => ({
      checks: queryDatabase<{ doc: Uint8Array }>(
        dataDir,
        "SELECT doc FROM file_checks UNION ALL SELECT data AS doc FROM file_check_updates",
      ).map((row) => Buffer.from(row.doc).toString("latin1")),
      quotes: queryDatabase<{ text: string }>(
        dataDir,
        "SELECT group_concat(quote) AS text FROM document_annotations",
      ),
    });
    expect(held().checks.join()).toContain("moorings");
    await unlink();
    clock.advance(31 * DAY);
    await core.close();

    const { core: next } = await checkingCore(() => "supported", dataDir, { now: clock.now });
    expect(held().checks.join()).not.toContain("moorings");
    expect(JSON.stringify(held().quotes)).not.toContain("moorings");
    await linkAndProcess(next, files);
    expect(await has(next, report)).toMatchObject({ check: "not-checked", highlights: 0 });
  });

  // protects=a result never comes back as if it still held: the file changed, or its source did, and it is to check again; fails_when=a stale result is shown as valid
  test("a file that changed meanwhile, or whose source did, is to check again", async () => {
    const own = await setUp();
    await own.unlink();
    await writeFile(own.report, `# Report\n\nThe harbour has 57 moorings.\n\n${LINES[1]}\n`);
    await linkAndProcess(own.core, own.files);
    const { documentId } = await has(own.core, own.report);
    expect(documentId).toBe(own.documentId);
    expect(await has(own.core, own.report)).not.toMatchObject({ check: "checked", outdated: 0 });

    const source = await setUp();
    await source.unlink();
    await writeFile(source.facts, FACTS.replace("42", "57"));
    await linkAndProcess(source.core, source.files);
    const after = await has(source.core, source.report);
    expect(after).toMatchObject({ documentId: source.documentId, check: "checked", highlights: 1 });
    expect(after.outdated).toBeGreaterThan(0);
  });

  // protects=a file is the Document it was by its content, whatever its name now; fails_when=a renamed file loses its highlights and check
  test("a file under another name has what it had", async () => {
    const { core, files, report, documentId, unlink } = await setUp();
    await unlink();
    const renamed = join(files, "Report, final.md");
    await rename(report, renamed);
    await linkAndProcess(core, files);
    expect(await has(core, renamed)).toEqual({
      documentId,
      check: "checked",
      outdated: 0,
      highlights: 1,
    });
  });

  // protects=nothing comes back without its file, and a file the User deleted alone stays deleted; fails_when=a Document with no file is listed, or a deleted one is back though the User took it out
  test("a file no longer there, and one deleted alone, stay out", async () => {
    const { core, clock, files, facts, report, unlink } = await setUp();
    const extra = await writeSourceFile(files, "Extra.md", "# Extra\n\nA note on tides.\n");
    await core.reconcileDocuments();
    await waitForProcessing(
      core,
      (await core.listDocuments()).map((each) => each.id),
    );
    await core.deleteDocument(documentAt(await core.listDocuments(), extra).id);
    clock.advance(60_000);
    await unlink();
    await rm(report);
    await linkAndProcess(core, files);
    expect((await core.listDocuments()).map((each) => each.path)).toEqual([facts]);
  });

  // protects=a Note checked against the folder says what is true before and after; fails_when=it says checked with the files gone, or to check again with the same files back
  test("a Note checked against it says so again, once its files are back", async () => {
    const { core, files, folder, press, unlink } = await setUp();
    const mind = await core.createMind({ title: "Harbour", folderId: folder.id });
    const client = await connectToMind(core, mind.id);
    writeMind(
      client,
      LINES.map((line) => note(line)),
    );
    await client.settled();
    const item = { kind: "note", mindId: mind.id } as const;
    const outdated = async () => {
      const [state] = await core.checkStates([item]);
      if (state?.kind !== "checked") throw new Error(`The Note is ${state?.kind}.`);
      return state.outdated ?? 0;
    };
    await press(item);
    expect(await outdated()).toBe(0);
    await unlink();
    expect(await outdated()).toBeGreaterThan(0);
    await linkAndProcess(core, files);
    expect(await outdated()).toBe(0);
  });

  // protects=unlinking and linking again as often as the User likes loses nothing; fails_when=the second time finds the first time's rows, or none
  test("twice: the same as once", async () => {
    const { core, clock, files, report, unlink } = await setUp();
    const before = await has(core, report);
    for (const days of [3, 20]) {
      await unlink();
      clock.advance(days * DAY);
      await linkAndProcess(core, files);
      expect(await has(core, report)).toEqual(before);
    }
    expect(await core.listDocuments()).toHaveLength(2);
    expect(await core.listLinkedFolders()).toHaveLength(1);
    expect((await core.getLibrary()).groups).toHaveLength(1);
  });

  // protects=an Undo or an unlink pressed before the files are found again loses nothing; fails_when=the next link starts from nothing though the days aren't over
  test("unlinked again before its files were found: the next link still has them", async () => {
    const { core, clock, files, report, folder, unlink } = await setUp();
    const before = await has(core, report);
    await unlink();
    clock.advance(DAY);
    await core.addLinkedFolder(files);
    await unlink();
    expect(await core.listDocuments()).toEqual([]);
    clock.advance(DAY);
    await linkAndProcess(core, files);
    expect(await has(core, report)).toEqual(before);
    expect(await core.listDocuments()).toHaveLength(2);
    expect((await core.getLibrary()).groups).toMatchObject([{ id: folder.id, name: folder.name }]);
  });

  // protects=linking an outer folder around a live inner Linked folder moves its deleted Documents (recent and past 30 days) with updated relative paths so Recently deleted restores recent ones, keepsOut holds all out, and unlinking + relinking the outer folder brings back only the live ones; fails_when=deleted Documents vanish from Recently deleted, are re-added as blank copies, or revive after outer unlink
  test("linking an outer folder around a live inner folder keeps its deleted Documents and their keep-out marks", async () => {
    const clock = manualClock();
    const { core } = await checkingCore(() => "supported", undefined, { now: clock.now });
    try {
      const parent = await createSourceFolder();
      const sub = join(parent, "Sub");
      await mkdir(sub);
      const keepPath = await writeSourceFile(sub, "keep.md", "# Keep\n\nSpring tides.\n");
      const recentPath = await writeSourceFile(sub, "recent.md", "# Recent\n\nNeap tides.\n");
      const olderPath = await writeSourceFile(sub, "older.md", "# Older\n\nOld tides.\n");

      await linkAndProcess(core, sub);
      const docs = await core.listDocuments();
      const keep = documentAt(docs, keepPath);
      const recent = documentAt(docs, recentPath);
      const older = documentAt(docs, olderPath);
      await core.createAnnotation({
        documentId: recent.id,
        parts: [{ unit: null, text: "Neap tides." }],
        colour: "yellow",
      });
      await core.deleteDocument(older.id);
      clock.advance(35 * DAY);
      await core.deleteDocument(recent.id);

      await linkAndProcess(core, parent);

      expect((await core.listDocuments()).map((each) => each.id)).toEqual([keep.id]);
      expect((await core.listDeleted()).map((each) => each.id)).toContain(recent.id);

      // Unlinking the outer folder and linking it again brings back keep.md, not older.md or recent.md.
      const [outer] = await core.listLinkedFolders();
      if (!outer) throw new Error("Outer folder not linked.");
      clock.advance(60_000);
      await core.removeLinkedFolder(outer.id);
      expect(await core.listDocuments()).toEqual([]);
      await linkAndProcess(core, parent);
      expect((await core.listDocuments()).map((each) => each.id)).toEqual([keep.id]);

      // Restoring recent.md from Recently deleted brings back its highlight.
      await core.restore([{ kind: "document", id: recent.id }]);
      await core.reconcileDocuments();
      expect((await core.listDocuments()).map((each) => each.id).sort()).toEqual(
        [keep.id, recent.id].sort(),
      );
      expect(await core.listAnnotations(recent.id)).toHaveLength(1);
    } finally {
      core.close();
    }
  });

  // protects=linking an outer folder around an inner folder unlinked within 30 days restores its work, keeps User-deleted files out, and lets the last deleted Document win when two old Documents claim one path; fails_when=the inner folder's Documents index as blank copies, User-deleted ones return, or an older deletion beats a newer one
  test("linking an outer folder around an unlinked inner folder restores its work and lets the last deletion win", async () => {
    const clock = manualClock();
    const { core } = await checkingCore(() => "supported", undefined, { now: clock.now });
    try {
      const parent = await createSourceFolder();
      const sub = join(parent, "Sub");
      await mkdir(sub);
      const aPath = await writeSourceFile(sub, "a.md", "# A\n\nHarbour tides.\n");
      const draftPath = await writeSourceFile(sub, "draft.md", "# Draft\n\nDraft notes.\n");

      // First link Parent and delete Sub/a.md on Day 1, then unlink Parent on Day 2.
      await linkAndProcess(core, parent);
      const oldA = documentAt(await core.listDocuments(), aPath);
      await core.deleteDocument(oldA.id);
      clock.advance(DAY);
      for (const each of await core.listLinkedFolders()) await core.removeLinkedFolder(each.id);

      // On Day 3, link Parent/Sub fresh: delete draft.md individually, keep a.md with a highlight, then unlink Sub on Day 4.
      clock.advance(DAY);
      await linkAndProcess(core, sub);
      const subDocs = await core.listDocuments();
      const newA = documentAt(subDocs, aPath);
      const draft = documentAt(subDocs, draftPath);
      await core.createAnnotation({
        documentId: newA.id,
        parts: [{ unit: null, text: "Harbour tides." }],
        colour: "yellow",
      });
      await core.deleteDocument(draft.id);
      clock.advance(DAY);
      for (const each of await core.listLinkedFolders()) await core.removeLinkedFolder(each.id);

      // On Day 5, link Parent: Day 4's unlink of newA beats Day 1's deletion of oldA, and draft stays out and restorable.
      clock.advance(DAY);
      await linkAndProcess(core, parent);

      const after = await core.listDocuments();
      expect(after.map((each) => each.id)).toEqual([newA.id]);
      expect(await core.listAnnotations(newA.id)).toHaveLength(1);
      expect((await core.listDeleted()).map((each) => each.id)).toContain(draft.id);
    } finally {
      core.close();
    }
  });

  // protects=unlinking a Linked folder while keeping its live Documents, then linking it again within 30 days, never doubles the kept Documents and preserves previously deleted ones in Recently deleted and out of the Library; fails_when=kept Documents are doubled or deleted ones vanish and re-appear as blank Documents
  test("unlinking while keeping live Documents and linking again keeps kept ones single and deleted ones out", async () => {
    const { core, clock, files } = await setUp();
    try {
      const draftPath = await writeSourceFile(files, "draft.md", "# Draft\n\nDraft notes.\n");
      await core.reconcileDocuments();
      const docs = await core.listDocuments();
      const draft = documentAt(docs, draftPath);
      await waitForProcessing(core, [draft.id]);
      const kept = docs.filter((each) => each.id !== draft.id);
      await core.createAnnotation({
        documentId: draft.id,
        parts: [{ unit: null, text: "Draft notes." }],
        colour: "yellow",
      });
      await core.deleteDocument(draft.id);
      clock.advance(60_000);

      const [linked] = await core.listLinkedFolders();
      if (!linked) throw new Error("Not linked.");
      await core.removeLinkedFolder(linked.id, { keep: kept.map((each) => each.id) });

      await linkAndProcess(core, files);

      const after = await core.listDocuments();
      expect(after.map((each) => each.id).sort()).toEqual(kept.map((each) => each.id).sort());
      expect((await core.listDeleted()).map((each) => each.id)).toContain(draft.id);
      await core.restore([{ kind: "document", id: draft.id }]);
      expect(await core.listAnnotations(draft.id)).toHaveLength(1);
    } finally {
      core.close();
    }
  });

  // protects=claiming 5,000 deleted Documents when linking an outer folder runs as one SQL statement in the transaction; fails_when=per-Document queries make linking slow or miss rows
  test("claiming 5,000 deleted Documents from an inner folder stays fast", async () => {
    const { core, dataDir } = await checkingCore(() => "supported");
    try {
      const parent = await createSourceFolder();
      const sub = join(parent, "Sub");
      await mkdir(sub);
      await writeSourceFile(sub, "live.md", "# Live\n\nTides.\n");
      await linkAndProcess(core, sub);
      const [inner] = await core.listLinkedFolders();
      if (!inner) throw new Error("Inner folder not linked.");

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      const at = "2026-12-20T00:00:00.000Z";
      db.transaction(() => {
        for (let i = 0; i < 5_000; i++) {
          const rel = `bulk/file-${i}.md`;
          db.run(
            `INSERT INTO documents (id, content_hash, name, kind, size, status, path, linked_folder_id,
               source_kind, relative_path, file_status, created_at, updated_at, deleted_at)
             VALUES (?, ?, ?, 'markdown', 10, 'ready', ?, ?, 'linked-folder', ?, 'available', ?, ?, ?)`,
            [`bulk-${i}`, `hash-${i}`, `file-${i}`, join(sub, rel), inner.id, rel, at, at, at],
          );
        }
      });
      db.close();

      const started = performance.now();
      const outer = await core.addLinkedFolder(parent);
      const elapsedMs = performance.now() - started;

      const moved = queryDatabase<{ count: number }>(
        dataDir,
        `SELECT count(*) AS count FROM documents
         WHERE linked_folder_id = '${outer.id}' AND relative_path LIKE 'Sub/bulk/%' AND deleted_at IS NOT NULL`,
      )[0]?.count;
      expect(moved).toBe(5_000);
      expect(elapsedMs).toBeLessThan(2_000);
    } finally {
      core.close();
    }
  });
});
