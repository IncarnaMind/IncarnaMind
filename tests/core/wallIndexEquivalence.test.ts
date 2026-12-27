import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createAgentScopeCache } from "../../src/core/agents/scopeCache";
import { createOwnFiles } from "../../src/core/documents/ownFiles";
import { documentDataStamp } from "../../src/core/documents/searchCatalog";
import { NotFoundError } from "../../src/core/errors";
import { createLibrary } from "../../src/core/library";
import { createSettings } from "../../src/core/settings";
import { migrate, openDatabase } from "../../src/core/storage";
import { createWorkWall, type WorkWallOptions } from "../../src/core/workWall";
import { createTempDataFolder } from "../helpers/core";
import { random } from "../helpers/random";

const NOW = "2026-12-20T12:00:00.000Z";

/**
 * Plain, unindexed reference implementation of the original `wallOfDocument` rules (built directly
 * from `library.folders()`, `behindWall`, `documents.getMany`, and `folderOfDocument`), used to
 * prove that the stamped wall index agrees with it across every mutation.
 */
function referenceWall(deps: {
  library: WorkWallOptions["library"];
  documents: WorkWallOptions["documents"];
  ownFiles: WorkWallOptions["ownFiles"];
  folderOfNote: WorkWallOptions["folderOfNote"];
}) {
  const { library, documents, ownFiles, folderOfNote } = deps;
  /** Reads the current database state once per assertion step using the original unindexed rules. */
  const snapshot = () => {
    const folders = library().folders();
    const walledFolders = folders.filter((folder) => folder.keepInside);
    const walls = library().wallsOf();
    const behindByFolder = new Map<string, string[]>();
    const byUserByFolder = new Map<string, Set<string>>();
    for (const folder of walledFolders) {
      const inside = [...walls].filter(([, wall]) => wall === folder.id).map(([id]) => id);
      behindByFolder.set(folder.id, [
        ...library().allTreeDocumentIds(folder.id),
        ...ownFiles.writtenFrom(inside),
      ]);
      byUserByFolder.set(folder.id, new Set(library().treeDocumentIds(folder.id)));
    }
    const liveIds = new Set(documents.ids({}));
    const deletedFolders = library().deletedDocumentFolders?.() ?? [];
    const folderById = new Map(folders.map((folder) => [folder.id, folder]));
    const docWallCache = new Map<string, (typeof folders)[number] | undefined>();
    const wallOfDocument = (documentId: string) => {
      if (docWallCache.has(documentId)) return docWallCache.get(documentId);
      let found: (typeof folders)[number] | undefined;
      if (walledFolders.length > 0) {
        const live = walledFolders.find((folder) =>
          behindByFolder.get(folder.id)?.includes(documentId),
        );
        if (live || liveIds.has(documentId)) {
          found = live;
        } else {
          const folderId = library().folderOfDocument?.(documentId);
          const wallId = folderId ? (walls.get(folderId) ?? null) : null;
          found = wallId ? folderById.get(wallId) : undefined;
        }
      }
      docWallCache.set(documentId, found);
      return found;
    };
    const noteWallCache = new Map<string | null, string | null>();
    const walledFolder = (mindId: string | null) => {
      if (noteWallCache.has(mindId)) return noteWallCache.get(mindId) ?? null;
      const folder = folderOfNote(mindId);
      const wall = folder === null ? null : (walls.get(folder) ?? null);
      noteWallCache.set(mindId, wall);
      return wall;
    };
    const walledByDocument = () => {
      const found: Record<string, { wallId: string; byUser: boolean }> = {};
      for (const folder of walledFolders) {
        const byUser = byUserByFolder.get(folder.id) ?? new Set<string>();
        for (const id of behindByFolder.get(folder.id) ?? []) {
          found[id] ??= { wallId: folder.id, byUser: byUser.has(id) };
        }
      }
      return found;
    };
    const documentWalls = () => {
      const byDocument = new Map<string, string[]>();
      for (const folder of walledFolders) {
        for (const id of new Set(behindByFolder.get(folder.id) ?? [])) {
          const list = byDocument.get(id) ?? [];
          list.push(folder.id);
          byDocument.set(id, list);
        }
      }
      return byDocument;
    };
    const walledDocuments = () =>
      walledFolders.flatMap((folder) => behindByFolder.get(folder.id) ?? []);
    const blockedDocuments = (mindId: string) => {
      const own = walledFolder(mindId);
      const seen = new Set<string>();
      const blocked = new Set<string>();
      for (const folder of walledFolders) {
        for (const id of behindByFolder.get(folder.id) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          if (folder.id !== own) blocked.add(id);
        }
      }
      for (const { documentId, folderId } of deletedFolders) {
        const wall = walls.get(folderId) ?? null;
        if (!seen.has(documentId) && wall !== null && wall !== own) blocked.add(documentId);
      }
      return blocked;
    };
    return {
      walledDocument: (id: string) => wallOfDocument(id)?.id ?? null,
      walledFolderName: (id: string) => wallOfDocument(id)?.name ?? null,
      mayRecheckIn: (mindId: string | null, id: string) => {
        const wall = wallOfDocument(id)?.id ?? null;
        return wall === null || mindId === null || wall === walledFolder(mindId);
      },
      walledByDocument,
      documentWalls,
      walledDocuments,
      blockedDocuments,
      hasAnyWall: () => walledFolders.length > 0,
      hasWallOutside: (mindId: string) => {
        if (walledFolders.length === 0) return false;
        if (walledFolders.length > 1) return true;
        return walledFolders[0]?.id !== walledFolder(mindId);
      },
    };
  };
  return { snapshot };
}

function setupHarness(dbPath: string) {
  const db = openDatabase(dbPath);
  migrate(db);
  const settings = createSettings(
    db,
    () => NOW,
    () => ["en"],
    "none",
  );
  const ownFiles = createOwnFiles(db, () => NOW);
  let wallRef: ReturnType<typeof createWorkWall> | null = null;
  const library = createLibrary({
    db,
    now: () => NOW,
    settings,
    changed: () => {},
    assigned: () => {},
    documentWalls: () => wallRef?.walledByDocument() ?? {},
  });
  const documents: WorkWallOptions["documents"] = {
    ids: () =>
      db
        .all<{ id: string }>("SELECT id FROM documents WHERE deleted_at IS NULL")
        .map((row) => row.id),
    getMany: (ids) => {
      if (ids.length === 0) return [];
      return db
        .all<{ id: string }>(
          `SELECT id FROM documents WHERE deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`,
          [...ids],
        )
        .map(() => ({ status: "ready" as const, fileStatus: "available" as const }));
    },
  };
  const folderOfNote = (mindId: string | null): string | null => {
    if (mindId === null) return null;
    const row = db.get<{ folder_id: string | null }>(
      "SELECT folder_id FROM minds WHERE id = ? AND deleted_at IS NULL",
      [mindId],
    );
    return row?.folder_id ?? null;
  };
  const wallDeps = {
    library: () => library,
    documents,
    ownFiles,
    folderOfNote,
  };
  const wall = createWorkWall({
    ...wallDeps,
    linkedFolders: { subtree: () => [] },
    wallVersion: () => documentDataStamp(db),
    folderOfTurn: ({ mindId }) => {
      if (mindId === null) return null;
      const row = db.get<{ folder_id: string | null }>(
        "SELECT folder_id FROM minds WHERE id = ? AND deleted_at IS NULL",
        [mindId],
      );
      if (!row) throw new NotFoundError({ key: "error.mind.notFound" });
      return row.folder_id;
    },
    unscopedDocuments: () => null,
    readableNote: (mindId) =>
      db.get("SELECT 1 FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId]) !== undefined,
    askedQuestion: () => null,
  });
  wallRef = wall;
  const ref = referenceWall(wallDeps);
  return { db, library, ownFiles, wall, ref };
}

describe("wall index equivalence with unindexed wallOfDocument", () => {
  // protects=the stamped wall index agrees with the plain unindexed wallOfDocument on every Document and Note across moves, deletes, restores, nested walls, written files, meeting transcripts, and second-connection writes; fails_when=a cached wall entry drifts from the database state
  test("agrees with plain wallOfDocument across 300 random mutations including a second DB connection", async () => {
    const dir = await createTempDataFolder();
    const dbPath = join(dir, DATABASE_FILE);
    const { db, library, wall, ref } = setupHarness(dbPath);
    const second = openDatabase(dbPath);
    try {
      const rng = random(4242);
      const folderIds: string[] = [];
      const docIds: string[] = [];
      const noteIds: string[] = [];
      const deletedFolders = new Set<string>();
      const deletedDocs = new Set<string>();
      const deletedNotes = new Set<string>();
      let seq = 0;

      const makeFolder = (name: string, parentId: string | null, keepInside: boolean) => {
        const folder = library.create({ name, description: "", parentId, keepInside });
        folderIds.push(folder.id);
        return folder.id;
      };
      const insertDoc = (
        id: string,
        opts: { ownFileFolderId?: string | null; meetingMindId?: string | null } = {},
      ) => {
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, page_count, status, path,
             source_kind, relative_path, file_status, file_mtime_ms, own_file, own_file_folder_id,
             meeting_mind_id, created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 50, 1, 'ready', ?, 'data-folder', ?, 'available', 0, ?, ?, ?, ?, ?)`,
          [
            id,
            `h-${id}`,
            `${id}.md`,
            `/v/${id}.md`,
            `v/${id}.md`,
            opts.ownFileFolderId ? "export" : null,
            opts.ownFileFolderId ?? null,
            opts.meetingMindId ?? null,
            NOW,
            NOW,
          ],
        );
        docIds.push(id);
      };
      const insertNote = (id: string, folderId: string | null) => {
        db.run(
          `INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at, edited_at)
           VALUES (?, ?, '', ?, ?, ?, ?)`,
          [id, `Note ${id}`, folderId, NOW, NOW, NOW],
        );
        noteIds.push(id);
      };

      const fOuter = makeFolder("Outer", null, true);
      const fInner = makeFolder("Inner", fOuter, false);
      const fSecond = makeFolder("SecondWall", null, true);
      const fOpen = makeFolder("Open", null, false);

      insertNote("n-outer", fOuter);
      insertNote("n-inner", fInner);
      insertNote("n-open", fOpen);
      insertNote("n-meeting", fOuter);
      insertNote("n-writer", fInner);

      for (let i = 0; i < 8; i++) insertDoc(`d-${i}`);
      // Meeting's Transcript tied to n-meeting
      insertDoc("d-transcript", { meetingMindId: "n-meeting" });
      // File written from n-writer's Folder, indexed elsewhere too
      insertDoc("d-written", { ownFileFolderId: fInner });
      insertDoc("d-written-copy", { ownFileFolderId: fInner });
      library.assign("d-0", fOuter);
      library.assign("d-1", fInner);
      library.assign("d-2", fSecond);
      library.assign("d-3", fOpen);
      library.assign("d-written-copy", fOpen);

      const assertEqual = (step: string) => {
        const expected = ref.snapshot();
        expect(wall.hasAnyWall(), `${step}: hasAnyWall`).toBe(expected.hasAnyWall());
        expect(wall.walledByDocument(), `${step}: walledByDocument`).toEqual(
          expected.walledByDocument(),
        );
        expect(wall.documentWalls(), `${step}: documentWalls`).toEqual(expected.documentWalls());
        expect([...wall.walledDocuments()].sort(), `${step}: walledDocuments`).toEqual(
          [...expected.walledDocuments()].sort(),
        );
        for (const docId of [...docIds, "d-never-existed"]) {
          expect(wall.walledDocument(docId), `${step}: walledDocument(${docId})`).toBe(
            expected.walledDocument(docId),
          );
          expect(wall.walledFolderName(docId), `${step}: walledFolderName(${docId})`).toBe(
            expected.walledFolderName(docId),
          );
        }
        for (const noteId of noteIds) {
          expect(wall.hasWallOutside(noteId), `${step}: hasWallOutside(${noteId})`).toBe(
            expected.hasWallOutside(noteId),
          );
          expect(
            [...wall.blockedDocuments(noteId)].sort(),
            `${step}: blockedDocuments(${noteId})`,
          ).toEqual([...expected.blockedDocuments(noteId)].sort());
          for (const docId of docIds) {
            expect(
              wall.mayRecheckIn(noteId, docId),
              `${step}: mayRecheckIn(${noteId}, ${docId})`,
            ).toBe(expected.mayRecheckIn(noteId, docId));
          }
        }
      };

      assertEqual("init");

      const pick = <T>(items: readonly T[]): T => items[Math.floor(rng.next() * items.length)] as T;
      const liveFolders = () => folderIds.filter((id) => !deletedFolders.has(id));
      const liveRegularDocs = () =>
        docIds.filter((id) => !deletedDocs.has(id) && id !== "d-transcript");

      for (let step = 0; step < 300; step++) {
        const op = Math.floor(rng.next() * 11);
        const folders = liveFolders();
        const regularDocs = liveRegularDocs();

        if (op === 0 && regularDocs.length > 0 && folders.length > 0) {
          // File or move a Document into a Folder or unfiled
          const docId = pick(regularDocs);
          const target = rng.next() < 0.2 ? null : pick(folders);
          library.move([docId], target);
        } else if (op === 1 && docIds.length > 0) {
          // Delete or restore a Document
          const docId = pick(docIds);
          if (deletedDocs.has(docId)) {
            db.run("UPDATE documents SET deleted_at = NULL WHERE id = ?", [docId]);
            deletedDocs.delete(docId);
          } else {
            db.run("UPDATE documents SET deleted_at = ? WHERE id = ?", [NOW, docId]);
            deletedDocs.add(docId);
          }
        } else if (op === 2 && folders.length < 10) {
          // Make a new Folder (possibly nested inside an existing Folder)
          const parent = rng.next() < 0.5 && folders.length > 0 ? pick(folders) : null;
          makeFolder(`F${++seq}`, parent, rng.next() < 0.45);
        } else if (op === 3 && folders.length > 1) {
          // Move a Folder (creating or removing a wall-in-a-wall)
          const target = pick(folders);
          const parent = rng.next() < 0.35 ? null : pick(folders);
          try {
            const current = library.folder(target);
            library.update(target, {
              name: current.name,
              description: current.description,
              parentId: parent,
              keepInside: current.keepInside,
            });
          } catch {
            // Ignore cycles or duplicate sibling names.
          }
        } else if (op === 4 && folders.length > 2) {
          // Delete or restore a Folder
          if (deletedFolders.size > 0 && rng.next() < 0.5) {
            const id = pick([...deletedFolders]);
            db.run("UPDATE library_groups SET deleted_at = NULL WHERE id = ?", [id]);
            deletedFolders.delete(id);
          } else {
            const id = pick(folders);
            const hasChild = db.get(
              "SELECT 1 FROM library_groups WHERE parent_id = ? AND deleted_at IS NULL",
              [id],
            );
            if (!hasChild) {
              db.run("UPDATE library_groups SET deleted_at = ? WHERE id = ?", [NOW, id]);
              deletedFolders.add(id);
            }
          }
        } else if (op === 5 && folders.length > 0) {
          // Toggle keepInside on/off
          const id = pick(folders);
          const current = library.folder(id);
          library.update(id, {
            name: current.name,
            description: current.description,
            keepInside: !current.keepInside,
          });
        } else if (op === 6 && folders.length > 0) {
          // Move a Note (including meeting Note & writer Note)
          const noteId = pick(noteIds);
          const target = rng.next() < 0.25 ? null : pick(folders);
          db.run("UPDATE minds SET folder_id = ? WHERE id = ?", [target, noteId]);
        } else if (op === 7) {
          // Delete or restore a Note (including meeting Note)
          const noteId = pick(noteIds);
          if (deletedNotes.has(noteId)) {
            db.run("UPDATE minds SET deleted_at = NULL WHERE id = ?", [noteId]);
            deletedNotes.delete(noteId);
          } else {
            db.run("UPDATE minds SET deleted_at = ? WHERE id = ?", [NOW, noteId]);
            deletedNotes.add(noteId);
          }
        } else if (op === 8 && folders.length > 0) {
          // Change own_file_folder_id (simulating a written file indexed elsewhere or from another Note's Folder)
          const target = rng.next() < 0.2 ? null : pick(folders);
          db.run("UPDATE documents SET own_file_folder_id = ? WHERE id = ?", [
            target,
            rng.next() < 0.5 ? "d-written" : "d-written-copy",
          ]);
        } else if (op === 9 && folders.length > 0) {
          // Second database connection toggles a Folder's keep_inside or moves a Document!
          if (rng.next() < 0.5) {
            const id = pick(folders);
            const row = second.get<{ keep_inside: number }>(
              "SELECT keep_inside FROM library_groups WHERE id = ?",
              [id],
            );
            if (row) {
              second.run("UPDATE library_groups SET keep_inside = ? WHERE id = ?", [
                row.keep_inside ? 0 : 1,
                id,
              ]);
            }
          } else if (regularDocs.length > 0) {
            const docId = pick(regularDocs);
            const target = pick(folders);
            const hasRow = second.get(
              "SELECT 1 FROM document_groups WHERE document_id = ? AND deleted_at IS NULL",
              [docId],
            );
            if (hasRow) {
              second.run(
                "UPDATE document_groups SET group_id = ? WHERE document_id = ? AND deleted_at IS NULL",
                [target, docId],
              );
            } else {
              second.run(
                `INSERT INTO document_groups (id, document_id, group_id, source, status, content_hash, request_id, created_at, updated_at, filed_at)
                 VALUES (?, ?, ?, 'user', 'classified', 'h', 'r2', ?, ?, ?)`,
                [`dg2-${++seq}`, docId, target, NOW, NOW, NOW],
              );
            }
          }
        } else if (op === 10 && docIds.length < 14 && folders.length > 0) {
          // Index a brand new written file in another Folder
          const newId = `d-extra-${++seq}`;
          insertDoc(newId, { ownFileFolderId: pick(folders) });
          library.assign(newId, pick(folders));
        }

        assertEqual(`step ${step} (op=${op})`);
      }
    } finally {
      second.close();
      db.close();
    }
  });

  // protects=a wall index built inside a rolled-back transaction is never cached under the rolled-back stamp and cannot poison a later committed change that reaches the same stamp; fails_when=asking the wall inside a rolled-back transaction leaks stale walled state after a subsequent change
  test("does not retain a wall index built inside a rolled-back transaction", async () => {
    const dir = await createTempDataFolder();
    const dbPath = join(dir, DATABASE_FILE);
    const { db, library, wall } = setupHarness(dbPath);
    try {
      const folderA = library.create({ name: "Vault", description: "", keepInside: false });
      const folderB = library.create({ name: "Other", description: "", keepInside: false });
      for (const id of ["doc-a", "doc-b"]) {
        db.run(
          `INSERT INTO documents (id, content_hash, name, kind, size, page_count, status, path,
             source_kind, relative_path, file_status, file_mtime_ms, created_at, updated_at)
           VALUES (?, ?, ?, 'markdown', 50, 1, 'ready', ?, 'data-folder', ?, 'available', 0, ?, ?)`,
          [id, `h-${id}`, `${id}.md`, `/v/${id}.md`, `v/${id}.md`, NOW, NOW],
        );
      }
      db.run(
        `INSERT INTO minds (id, title, auto_title, folder_id, created_at, updated_at, edited_at)
         VALUES ('note-open', 'Open', '', ?, ?, ?, ?)`,
        [folderB.id, NOW, NOW, NOW],
      );
      library.assign("doc-a", folderA.id);

      // Prime the cache outside any transaction (stamp = S).
      expect(wall.walledDocument("doc-a")).toBeNull();
      expect(wall.blockedDocuments("note-open").has("doc-a")).toBe(false);

      // Inside a transaction: turn Vault's wall on (advances _search_doc_ver to S+1), ask the wall
      // (must see the uncommitted wall inside the transaction), then roll back (rewinds to S).
      expect(() =>
        db.transaction(() => {
          db.run("UPDATE library_groups SET keep_inside = 1 WHERE id = ?", [folderA.id]);
          expect(wall.walledDocument("doc-a")).toBe(folderA.id);
          expect(wall.blockedDocuments("note-open").has("doc-a")).toBe(true);
          throw new Error("abort-tx");
        }),
      ).toThrow("abort-tx");

      // Immediately make one unrelated committed change (without querying in between) so
      // _search_doc_ver returns to S+1 — the exact counter the rolled-back transaction cached
      // under. Because the stamp carries db.rollbacks(), Vault is still open and never stale.
      db.run("UPDATE documents SET name = 'doc-b-renamed.md' WHERE id = 'doc-b'");
      expect(wall.walledDocument("doc-a")).toBeNull();
      expect(wall.blockedDocuments("note-open").has("doc-a")).toBe(false);
    } finally {
      db.close();
    }
  });

  // protects=a connected AI's reach cache and reachVersion never serve a kept-inside Document cached during a rolled-back transaction (explicit throw, background transaction, or SQLite auto-rollback) when a later change reaches the same trigger counter; fails_when=documentDataStamp or reachStamps collides with a rolled-back transaction's stamp
  test("connected AI reach cache and reachVersion do not leak across rolled-back or auto-rolled-back transactions", async () => {
    const dir = await createTempDataFolder();
    const dbPath = join(dir, DATABASE_FILE);
    const { db, library, wall } = setupHarness(dbPath);
    try {
      const vault = library.create({ name: "Vault", description: "", keepInside: true });
      const open = library.create({ name: "Open", description: "", keepInside: false });
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, page_count, status, path,
           source_kind, relative_path, file_status, file_mtime_ms, own_file_folder_id, created_at, updated_at)
         VALUES ('doc-secret', 'h-s', 'secret.md', 'markdown', 50, 1, 'ready', '/v/s.md',
                 'data-folder', 'v/s.md', 'available', 0, ?, ?, ?)`,
        [vault.id, NOW, NOW],
      );
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, page_count, status, path,
           source_kind, relative_path, file_status, file_mtime_ms, created_at, updated_at)
         VALUES ('doc-open', 'h-o', 'open.md', 'markdown', 50, 1, 'ready', '/v/o.md',
                 'data-folder', 'v/o.md', 'available', 0, ?, ?)`,
        [NOW, NOW],
      );
      library.assign("doc-secret", open.id);
      library.assign("doc-open", open.id);

      const scopeCache = createAgentScopeCache({
        db,
        documentIdsIn: (ids) => library.documentIdsIn(ids),
        unfiledDocumentIds: () => library.unfiledDocumentIds(),
        walledFolderId: (id) => wall.walledFolderId(id),
        walledDocuments: () => wall.walledDocuments(),
        exampleDocumentIds: () => [],
        exampleNoteIds: () => [],
        nonSourceIds: () => [],
        hasLiveMeetings: () => false,
        hasNoteTranscripts: () => false,
        allOpenSearchableCount: () => null,
      });

      expect(scopeCache.documentsIn([open.id])).toEqual(["doc-open"]);
      const versionBefore = scopeCache.reachVersion();

      // 1. Explicit rollback: lower the wall inside a transaction, populate documentsIn and
      // reachVersion while the wall is down, then roll back, followed directly by an unrelated
      // committed write that brings _search_doc_ver back to the same counter.
      let versionInsideTx = "";
      expect(() =>
        db.transaction(() => {
          db.run("UPDATE library_groups SET keep_inside = 0 WHERE id = ?", [vault.id]);
          expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
          versionInsideTx = scopeCache.reachVersion();
          throw new Error("abort-reach-tx");
        }),
      ).toThrow("abort-reach-tx");

      db.run("UPDATE documents SET name = 'open-2.md' WHERE id = 'doc-open'");
      expect(scopeCache.documentsIn([open.id])).toEqual(["doc-open"]);
      expect(scopeCache.reachVersion()).not.toBe(versionInsideTx);
      expect(scopeCache.reachVersion()).not.toBe(versionBefore);

      // 2. Background transaction rollback.
      let versionInsideBg = "";
      expect(() =>
        db.background(() =>
          db.transaction(() => {
            db.run("UPDATE library_groups SET keep_inside = 0 WHERE id = ?", [vault.id]);
            expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
            versionInsideBg = scopeCache.reachVersion();
            throw new Error("abort-bg-tx");
          }),
        ),
      ).toThrow("abort-bg-tx");

      db.run("UPDATE documents SET name = 'open-3.md' WHERE id = 'doc-open'");
      expect(scopeCache.documentsIn([open.id])).toEqual(["doc-open"]);
      expect(scopeCache.reachVersion()).not.toBe(versionInsideBg);

      // 3. SQLite auto-rollback (ON CONFLICT ROLLBACK): SQLite rolls back the transaction itself
      // before control reaches transaction()'s catch (db.isTransaction is already false).
      let versionInsideAuto = "";
      expect(() =>
        db.transaction(() => {
          db.run("UPDATE library_groups SET keep_inside = 0 WHERE id = ?", [vault.id]);
          expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
          versionInsideAuto = scopeCache.reachVersion();
          db.run(
            `INSERT OR ROLLBACK INTO library_groups (id, name, description, created_at, updated_at)
             VALUES (?, 'dup', '', ?, ?)`,
            [vault.id, NOW, NOW],
          );
        }),
      ).toThrow();

      db.run("UPDATE documents SET name = 'open-4.md' WHERE id = 'doc-open'");
      expect(scopeCache.documentsIn([open.id])).toEqual(["doc-open"]);
      expect(scopeCache.reachVersion()).not.toBe(versionInsideAuto);

      // 4. SQLite auto-rollback inside a raw BEGIN transaction (not via db.transaction).
      let versionInsideRaw = "";
      db.exec("BEGIN IMMEDIATE");
      db.run("UPDATE library_groups SET keep_inside = 0 WHERE id = ?", [vault.id]);
      expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
      versionInsideRaw = scopeCache.reachVersion();
      expect(() =>
        db.run(
          `INSERT OR ROLLBACK INTO library_groups (id, name, description, created_at, updated_at)
           VALUES (?, 'dup', '', ?, ?)`,
          [vault.id, NOW, NOW],
        ),
      ).toThrow();

      db.run("UPDATE documents SET name = 'open-5.md' WHERE id = 'doc-open'");
      expect(scopeCache.documentsIn([open.id])).toEqual(["doc-open"]);
      expect(scopeCache.reachVersion()).not.toBe(versionInsideRaw);

      // 5. Committed transaction stays valid inside and after commit.
      db.transaction(() => {
        db.run("UPDATE library_groups SET keep_inside = 0 WHERE id = ?", [vault.id]);
        expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
      });
      expect(scopeCache.documentsIn([open.id]).sort()).toEqual(["doc-open", "doc-secret"]);
    } finally {
      db.close();
    }
  });
});
