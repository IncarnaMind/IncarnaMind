/**
 * Importing a Word file as a Mind (#104).
 *
 * The file is checked first (`check`), for the import screen: whether it can
 * be imported, and whether it carries someone else's tracked changes or
 * comments. Importing reads it whole, before any Mind is made, so a file that
 * can't be read is refused with nothing left behind. Then its package is kept
 * in the data folder ("Word imports/<sha256>.docx", migration 75), the Mind is
 * made, titled after the file, and its Blocks are written a batch at a time,
 * the first at once, so a long document shows as it fills in and the app stays
 * responsive; the Mind records how far it has got (`WordImportProgress`) and
 * can't be edited until it is done. An import a quit cut short goes on from
 * where it was at the next start, and one whose Mind was deleted goes on when
 * the Mind is restored: reading the kept package again gives the same Blocks.
 *
 * Each node mapped from the document records where it came from and its
 * fingerprint as imported (`WordSource`), for export to write into the
 * original (#105). Someone else's document makes its Blocks third-party text (#78).
 *
 * The original can also be added to the Library as a Document, in the Mind's
 * Folder (#720), so Answers cite the file as received: the Mind is the User's
 * working copy and is never cited. Both ends know the other: the package's
 * row names the Document (migration 86), and the Mind's Word settings do too.
 * A newer file of the same name imported into the same Folder can become a
 * new version of that Document instead.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import * as Y from "yjs";
import { numberedName } from "../shared/naming";
import { recordProposalRequest } from "../shared/proposals";
import { setTextOrigin } from "../shared/textOrigins";
import {
  linkWordFileDocument,
  recordWordImportProgress,
  setWordNoteNumbering,
  setWordReport,
  setWordSource,
  startWordImport,
  wordFingerprint,
  wordImportDone,
  wordImportProgressOf,
  wordOriginOf,
} from "../shared/wordFiles";
import { setWordLook } from "../shared/wordLook";
import { setWordTableChangesVersion } from "../shared/wordTableVersion";
import type { Logger } from "./adapters";
import { createElement, type NodeJSON } from "./answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  type CheckedDocument,
  DEFAULT_MIND_KIND,
  type ImportWordFileResult,
  MIND_COMMENTS_FIELD,
  type Mind,
  type RecheckCitationInput,
  type RecheckResult,
  type WordFileCheck,
  type WordOrigin,
  type WordRefusalReason,
} from "./api";
import {
  readWordDocument,
  type WordDocument,
  type WordStructure,
} from "./documents/formats/docxImport";
import { WORD_LOOK_VERSION } from "./documents/formats/docxLook";
import {
  openWordPackage,
  refusalOf,
  reviewOf,
  type WordReview,
} from "./documents/formats/docxPackage";
import { closedToResume, keptWholeIn } from "./documents/formats/wordControls";
import { packageSizeError } from "./documents/formats/zip";
import { InvalidInputError, isRecord, TranslatableError } from "./errors";
import type { MindContent } from "./mindContent";
import { type createMinds, parseFolderChoice } from "./minds";
import { onceFree } from "./refusedWrites";
import type { Database } from "./storage";
import { takeBlockIds } from "./wordBlockIds";
import {
  type RestoredCitations,
  restoreCheckedCitations,
  writtenBlocksOf,
} from "./wordCitationRestore";
import { wordErrorFields } from "./wordErrors";
import { earlierDraftOf, likelyOrigin } from "./wordFileOwner";
import { createWordPackageOpenings } from "./wordPackageOpenings";
import { createWordPackageUpgrades } from "./wordPackageUpgrades";

/** The folder in the data folder that keeps imported Word packages. */
export const WORD_PACKAGES_FOLDER = "Word imports";

/**
 * How many top-level Blocks go into the Mind in its first change; each change
 * after takes twice as many as the one before, up to `WORD_IMPORT_MOST`. The
 * open editor draws the whole Mind again for each change, so a long document
 * takes a few changes, not hundreds, and still shows how far it has got.
 */
const WORD_IMPORT_BATCH = 200;
const WORD_IMPORT_MOST = 3200;

export interface WordImportsOptions {
  db: Database;
  dataDir: string;
  content: MindContent;
  minds: ReturnType<typeof createMinds>;
  /** Throws unless the Folder exists. */
  requireFolder(folderId: string): void;
  /** Adds the file to the Library, a new one filed in the Folder, and returns its Document; throws when it can't. */
  addOriginal(path: string, folderId: string | null): Promise<string>;
  /** Makes the file a new version of a Document added on its own; false when it can't take it. */
  newVersion(documentId: string, path: string): Promise<boolean>;
  /** A Document's link to its Mind changed: windows hear of it. */
  documentChanged(documentId: string): void;
  mindsChanged(): void;
  now(): string;
  log: Logger;
  /**
   * Whether this computer's LibreOffice can convert the file to .docx (#104):
   * true only for a Word 97–2003 file, and only where one is installed.
   */
  canConvert?(path: string): Promise<boolean>;
  /** Whether a Note may read a Document: a Citation of any other isn't restored into it (#109). */
  mayRead(mindId: string, documentId: string): boolean;
  /** Whether a Note may read every Document in the Library. */
  readsAll(mindId: string): boolean;
  /** Re-checks restored Citations against the Library on import (#109). */
  recheckCitation(input: RecheckCitationInput): RecheckResult;
}

function parsePath(path: unknown): string {
  if (typeof path !== "string" || path.trim() === "") {
    throw new InvalidInputError("A Word file's path must be a non-empty string.");
  }
  return path;
}

function parseOrigin(origin: unknown): WordOrigin {
  if (origin !== "own" && origin !== "someone-else") {
    throw new InvalidInputError('origin must be "own" or "someone-else".');
  }
  return origin;
}

/** A Word file read whole, ready to import, and how to tell it is still the file on disk. */
interface ReadFile {
  path: string;
  size: number;
  modified: number;
  bytes: Uint8Array;
  part: string;
  review: WordReview;
  document: WordDocument;
}

/** A Word file read whole and checked, or why it is refused. */
async function readWordFile(path: string): Promise<ReadFile | { refusal: WordRefusalReason }> {
  const extension = extname(path).toLowerCase();
  if (extension === ".doc" || extension === ".dot") return { refusal: "legacy" };
  if (extension === ".docm" || extension === ".dotm") return { refusal: "macros" };
  let size: number;
  let modified: number;
  let bytes: Uint8Array;
  try {
    ({ size, mtimeMs: modified } = await stat(path));
    if (packageSizeError(size)) return { refusal: "too-large" };
    bytes = await readFile(path);
  } catch {
    return { refusal: "unreadable" };
  }
  try {
    const pkg = await openWordPackage(bytes);
    const review = await reviewOf(pkg);
    const document = await readWordDocument(pkg, review);
    return { path, size, modified, bytes, part: pkg.part, review, document };
  } catch (error) {
    return { refusal: refusalOf(error, bytes).reason };
  }
}

/** Records where each node of a Block came from, with its fingerprint as it now is in the Mind. */
export function recordSources(doc: Y.Doc, element: Y.XmlElement, structure: WordStructure): void {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const source = typeof id === "string" ? structure.sources.get(id) : undefined;
  if (typeof id === "string" && source) {
    setWordSource(doc, id, { ...source, f: wordFingerprint(element) });
  }
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) recordSources(doc, child, structure);
  }
}

/** Records who made each of someone's changes the file has, and when (#108). */
export function recordChanges(doc: Y.Doc, structure: WordStructure): void {
  for (const [request, made] of structure.changes) recordProposalRequest(doc, request, made);
}

export function createWordImports(options: WordImportsOptions) {
  const { db, content, minds, log } = options;
  const folder = join(options.dataDir, WORD_PACKAGES_FOLDER);
  /** Packages being kept for an import whose Mind isn't recorded yet: never dropped. */
  const keeping = new Set<string>();
  /** Minds whose Blocks are being written now, so a Mind never has two writers. */
  const writing = new Set<string>();
  /** The writer of each Mind's Blocks while it runs: whether it wrote every Block. */
  const writers = new Map<string, Promise<boolean>>();
  /** Each import going on, resumed ones from before their package is read: whether it wrote every Block. */
  const going = new Map<string, Promise<boolean>>();
  /** A Note's package read again, as the Note has it. */
  const readFor = async (mindId: string, bytes: Uint8Array, closedIn = keptWholeIn) => {
    const pkg = await openWordPackage(bytes);
    return readWordDocument(pkg, await reviewOf(pkg), content.peek(mindId, closedIn));
  };
  const restoreCitations = (document: WordDocument, bytes: Uint8Array, mindId: string) =>
    restoreCheckedCitations(document, bytes, db, log, {
      mayRead: (documentId) => options.mayRead(mindId, documentId),
      readsAll: () => options.readsAll(mindId),
      written: () => content.peek(mindId, writtenBlocksOf),
      recheck: (each) => {
        const page = each.location?.kind === "page" ? each.location : null;
        return options.recheckCitation({
          ...each,
          pageFrom: each.pageFrom ?? page?.from ?? null,
          pageTo: each.pageTo ?? page?.to ?? null,
          mindId,
        });
      },
    });
  /** Keeps `run` for the Mind until it ends, unless another took its place meanwhile. */
  const until = (map: Map<string, Promise<boolean>>, mindId: string, run: Promise<boolean>) => {
    map.set(mindId, run);
    void run.then(() => {
      if (map.get(mindId) === run) map.delete(mindId);
    });
  };
  let closed = false;
  const openings = createWordPackageOpenings({ db, content, log });
  /** The file the import screen checked last, read whole, so importing it doesn't read it again. */
  let checked: ReadFile | null = null;

  /** The file last checked, if it is the one at `path` and hasn't changed since. */
  const unchangedSinceChecked = async (path: string): Promise<ReadFile | null> => {
    if (!checked || checked.path !== path) return null;
    try {
      const { size, mtimeMs } = await stat(path);
      return size === checked.size && mtimeMs === checked.modified ? checked : null;
    } catch {
      return null;
    }
  };

  const packagePath = (sha256: string) => join(folder, `${sha256}.docx`);

  /** Keeps the package, once per content: written beside, then renamed into place. */
  const keepPackage = async (sha256: string, bytes: Uint8Array) => {
    await mkdir(folder, { recursive: true });
    const path = packagePath(sha256);
    try {
      await stat(path);
      return;
    } catch {
      // Not kept yet.
    }
    const temporary = join(folder, `${sha256}.${randomUUID()}.partial`);
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  };

  const complete = (mindId: string) => {
    const at = options.now();
    db.run(
      "UPDATE word_packages SET completed_at = ?, updated_at = ?, openings = 0 WHERE mind_id = ? AND deleted_at IS NULL",
      [at, at, mindId],
    );
  };

  /** An import is over, whether it wrote every Block or failed: the Note says which. */
  const ended = (mindId: string, whole: boolean): boolean => {
    if (closed) return whole;
    openings.countFromStart(mindId);
    if (!whole && db.get("SELECT 1 FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId])) {
      openings.sayStopped(mindId, true);
    }
    return whole;
  };

  /**
   * Writes the import's Blocks from `from` on, a batch at a time, after those
   * already written; marks the import complete once all are, and says whether
   * it did. Stops if the Mind is deleted meanwhile, and does nothing for a
   * Mind that already has a writer. What the Note may read is asked again for
   * each batch: it can move, or a Folder keep its work inside, in between.
   */
  const writeBlocks = async (
    mindId: string,
    structure: WordStructure,
    citations: RestoredCitations,
    origin: WordOrigin,
    from: number,
    first: boolean,
  ): Promise<boolean> => {
    if (writing.has(mindId)) return false;
    writing.add(mindId);
    try {
      const total = structure.blocks.length;
      let done = from;
      let size = WORD_IMPORT_BATCH;
      let last: Y.XmlElement | null = null;
      while (done < total) {
        // Other work runs between batches. The User waits for the first alone.
        const waitedFor = first;
        if (!first) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          await onceFree(db, () => closed);
        }
        first = false;
        if (closed) return false;
        if (!db.get("SELECT 1 FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId])) {
          return false;
        }
        const batch = citations.withinReach(structure.blocks.slice(done, done + size));
        size = Math.min(size * 2, WORD_IMPORT_MOST);
        const written = done;
        const writeBatch = (blocks: Y.XmlFragment) => {
          const doc = blocks.doc;
          if (!doc) return;
          if (written === from) recordChanges(doc, structure);
          const elements = batch.map(createElement);
          const after = last ? blocks.toArray().indexOf(last) + 1 : 0;
          blocks.insert(after > 0 ? after : Math.min(written, blocks.length), elements);
          for (const element of elements) recordSources(doc, element, structure);
          if (origin === "someone-else") {
            const ids = elements.flatMap((element) => {
              const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
              return typeof id === "string" ? [id] : [];
            });
            setTextOrigin(doc, ids, "imported");
          }
          if (structure.report.citations) setWordReport(doc, structuredClone(structure.report));
          recordWordImportProgress(doc, written + batch.length, total);
          last = elements.at(-1) ?? last;
        };
        if (waitedFor) content.edit(mindId, writeBatch);
        else db.background(() => content.edit(mindId, writeBatch));
        done += batch.length;
      }
      // Complete only with every Block stored: one that stops before that goes on at the next start.
      await onceFree(
        db,
        () => closed,
        () => {
          content.storeWaiting();
          content.requireStored(mindId);
          complete(mindId);
        },
      );
      if (closed) return false;
      log.info("word.import.done", { blocks: total });
      return true;
    } finally {
      writing.delete(mindId);
    }
  };

  /** The Document the original becomes: a new version of an earlier draft's, or its own; or why the Library didn't take it. */
  const addOriginal = async (
    path: string,
    folderId: string | null,
    newVersionOf: string | null,
  ): Promise<{ documentId: string } | { failed: unknown }> => {
    try {
      if (newVersionOf !== null && (await options.newVersion(newVersionOf, path))) {
        return { documentId: newVersionOf };
      }
      return { documentId: await options.addOriginal(path, folderId) };
    } catch (failed) {
      return { failed };
    }
  };
  /** The Library's failure to take the original, for the Note made from it; null when none was made. */
  const originalNotAdded = (mindId: string | null, failed: unknown) =>
    log.error("word.import.originalNotAdded", {
      ...(mindId !== null && { mindId }),
      ...wordErrorFields(failed),
    });

  /**
   * Links a Word Note's original Document to that package and its copies only, never to separate
   * imports of the same bytes in another Folder (#1037).
   */
  const linkSourceDocument = (rootPackageId: string, documentId: string) => {
    db.run(
      `UPDATE word_packages SET source_document_id = ?, updated_at = ?
       WHERE (id = ? OR copied_from_package_id = ?) AND deleted_at IS NULL AND source_document_id IS NULL`,
      [documentId, options.now(), rootPackageId, rootPackageId],
    );
  };

  const start = (
    mindId: string,
    structure: WordStructure,
    citations: RestoredCitations,
    origin: WordOrigin,
    from: number,
  ): Promise<boolean> => {
    const writer = writers.get(mindId);
    if (writing.has(mindId) && writer) return writer;
    const run = writeBlocks(mindId, structure, citations, origin, from, from === 0)
      .catch((error: unknown) => {
        log.error("word.import.failed", { error: error instanceof Error ? error.name : "unknown" });
        return false;
      })
      .then((whole) => ended(mindId, whole));
    until(writers, mindId, run);
    until(going, mindId, run);
    return run;
  };

  /**
   * Goes on with imports that stopped, from where each got to, reading its
   * kept package again: a quit cut them short (all of them, run once at
   * start-up), or their Mind was deleted and is back (`only` names those).
   */
  function resume(only?: readonly string[]): void {
    const unfinished = db
      .all<{ mind_id: string; sha256: string }>(
        `SELECT p.mind_id, p.sha256 FROM word_packages p JOIN minds m ON m.id = p.mind_id
         WHERE p.completed_at IS NULL AND p.deleted_at IS NULL AND m.deleted_at IS NULL`,
      )
      .filter(({ mind_id: mindId }) => only === undefined || only.includes(mindId));
    for (const { mind_id: mindId, sha256 } of unfinished) {
      if (only !== undefined) openings.countFromStart(mindId);
      const goesOn = openings.opened(mindId);
      openings.sayStopped(mindId, !goesOn);
      if (!goesOn) continue;
      const resumed = (async () => {
        const bytes = await readFile(packagePath(sha256));
        const wordDoc = await readFor(mindId, bytes, closedToResume);
        const citations = await restoreCitations(wordDoc, bytes, mindId);
        const { structure } = wordDoc;
        const { done, origin } = content.peek(mindId, (blocks) => ({
          done: blocks.doc ? wordImportDone(blocks.doc) : 0,
          origin: (blocks.doc && wordOriginOf(blocks.doc)) ?? "own",
        }));
        return start(mindId, structure, citations, origin, done);
      })();
      until(
        going,
        mindId,
        resumed.catch((error: unknown) => {
          log.error("word.import.resumeFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
          return ended(mindId, false);
        }),
      );
    }
  }

  const packageUpgrades = createWordPackageUpgrades({
    db,
    content,
    log,
    now: options.now,
    openings,
    packagePath,
    readFor,
    isClosed: () => closed,
  });

  return {
    /** See `CoreApi.checkWordFile`. */
    async check(input: unknown, folderInput?: unknown): Promise<WordFileCheck> {
      const path = parsePath(input);
      const folderId = parseFolderChoice(folderInput);
      const fileName = basename(path);
      const legacy = [".doc", ".dot"].includes(extname(path).toLowerCase());
      const canConvert = legacy && (options.canConvert ? await options.canConvert(path) : false);
      const read = await readWordFile(path);
      checked = "refusal" in read ? null : read;
      if ("refusal" in read) {
        return {
          fileName,
          refusal: read.refusal,
          canConvert,
          origin: "own",
          authors: [],
          changes: 0,
          comments: 0,
          earlierDraft: null,
        };
      }
      const sha256 = createHash("sha256").update(read.bytes).digest("hex");
      const file = { fileName, path, sha256, folderId };
      return {
        fileName,
        refusal: null,
        canConvert: false,
        origin: likelyOrigin(db, content, file, read.review),
        authors: read.review.authors,
        changes: read.review.changes,
        comments: read.review.comments,
        earlierDraft: earlierDraftOf(db, file),
      };
    },

    /**
     * See `CoreApi.importWordFile`. With `original`, the file is already in the Library as that
     * Document, and the Mind takes its title and the ids its Blocks have in the file's check (#4956).
     */
    async import(
      input: unknown,
      original?: { documentId: string; title: string; blocks: readonly NodeJSON[] },
    ): Promise<ImportWordFileResult> {
      if (!isRecord(input)) throw new InvalidInputError("importWordFile expects an object.");
      const path = parsePath(input.path);
      const origin = parseOrigin(input.origin);
      const folderId = parseFolderChoice(input.folderId);
      if (folderId !== null) options.requireFolder(folderId);
      const newVersionOf =
        typeof input.newVersionOf === "string" && input.newVersionOf !== ""
          ? input.newVersionOf
          : null;

      const read = (await unchangedSinceChecked(path)) ?? (await readWordFile(path));
      checked = null;
      if ("refusal" in read) {
        log.info("word.import.refused", { reason: read.refusal });
        return { ok: false, refusal: read.refusal };
      }
      const { bytes, document, part } = read;
      const { structure } = document;
      if (original) takeBlockIds(structure, original.blocks);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      keeping.add(sha256);
      const fileName = basename(path);
      const baseTitle = (original?.title ?? basename(fileName, extname(fileName))).trim();
      let mind: Mind;
      let documentId: string | null = original?.documentId ?? null;
      let notAdded: { failed: unknown } | null = null;
      try {
        await keepPackage(sha256, bytes);
        if (!original && input.addOriginal === true) {
          const added = await addOriginal(path, folderId, newVersionOf);
          if ("documentId" in added) documentId = added.documentId;
          else notAdded = added;
        }
        const at = options.now();
        mind = db.transaction(() => {
          const existing = db.all<{ title: string; auto_title: string }>(
            `SELECT title, auto_title FROM minds WHERE deleted_at IS NULL`,
          );
          const taken = existing.map((row) => row.title.trim() || row.auto_title.trim());
          const title = baseTitle === "" ? "" : (numberedName(baseTitle, taken) ?? baseTitle);
          const made = minds.create({ title, kind: DEFAULT_MIND_KIND, folderId });
          db.run(
            `INSERT INTO word_packages (id, mind_id, sha256, file_name, size, document_id,
               source_document_id, look_version, openings, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
            [
              randomUUID(),
              made.id,
              sha256,
              fileName,
              bytes.byteLength,
              documentId,
              documentId,
              WORD_LOOK_VERSION,
              at,
              at,
            ],
          );
          // With its package's row, or not at all: an import that stops after this resumes with it.
          content.upgrade(made.id, ({ doc }) => {
            if (!doc) return;
            startWordImport(
              doc,
              { name: fileName, sha256, size: bytes.byteLength, part, documentId },
              origin,
              structuredClone(structure.report),
              structure.blocks.length,
            );
            setWordLook(doc, structure.look);
            setWordNoteNumbering(doc, structure.noteNumbering);
            setWordTableChangesVersion(doc);
            // Its comments are the Mind's own (#328): their words get the mark as the Blocks arrive.
            const comments = doc.getMap(MIND_COMMENTS_FIELD);
            for (const comment of structure.comments) comments.set(comment.id, comment);
          });
          return made;
        });
      } catch (error) {
        if (notAdded) originalNotAdded(null, notAdded.failed);
        throw error;
      } finally {
        keeping.delete(sha256);
      }
      openings.began(mind.id);
      if (notAdded) originalNotAdded(mind.id, notAdded.failed);
      if (structure.lookUnreadable.length > 0) {
        log.warn("word.look.partsUnreadable", { parts: structure.lookUnreadable.join(", ") });
      }
      log.info("word.import.started", {
        blocks: structure.blocks.length,
        paragraphs: structure.report.paragraphs,
        tables: structure.report.tables,
        images: structure.report.images,
        kept: Object.values(structure.report.kept).reduce((sum, count) => sum + (count ?? 0), 0),
      });
      const citations = await restoreCitations(document, bytes, mind.id);
      // The first batch is written before this returns, so the Mind never opens empty.
      start(mind.id, structure, citations, origin, 0);
      options.mindsChanged();
      if (documentId !== null) options.documentChanged(documentId);
      return {
        ok: true,
        mind,
        ...(input.addOriginal === true && { originalAdded: documentId !== null }),
      };
    },

    /**
     * Whether the Mind holds every Block of its Word file, once its import has stopped (done,
     * failed or its Mind deleted); true for a Mind not imported from Word.
     */
    written(mindId: string): Promise<boolean> {
      const writer = going.get(mindId);
      if (writer) return writer;
      const row = db.get<{ completed_at: string | null }>(
        "SELECT completed_at FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
        [mindId],
      );
      return Promise.resolve(!row || row.completed_at !== null);
    },

    /** See `CoreApi.addWordOriginal`. */
    async addOriginal(mindId: string, input: unknown): Promise<boolean> {
      const path = parsePath(input);
      const row = db.get<{ id: string; copied_from_package_id: string | null }>(
        "SELECT id, copied_from_package_id FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
        [mindId],
      );
      if (!row) throw new InvalidInputError({ key: "error.mind.notFromWord" });
      const added = await addOriginal(path, minds.get(mindId).folderId, null);
      if (!("documentId" in added)) {
        originalNotAdded(mindId, added.failed);
        return false;
      }
      const { documentId } = added;
      db.run(
        "UPDATE word_packages SET document_id = ?, source_document_id = ?, updated_at = ? WHERE id = ?",
        [documentId, documentId, options.now(), row.id],
      );
      linkSourceDocument(row.copied_from_package_id ?? row.id, documentId);
      content.edit(mindId, (blocks) => {
        if (blocks.doc) linkWordFileDocument(blocks.doc, documentId);
      });
      options.documentChanged(documentId);
      return true;
    },

    resume,

    /** See `CoreApi.retryWordImport`. */
    retry(mindId: string): void {
      if (!going.has(mindId)) resume([mindId]);
    },

    /** See `CoreApi.removeWordImport`. */
    remove(mindId: string): void {
      if (going.has(mindId)) return;
      if (!content.read(mindId, ({ doc }) => doc && wordImportProgressOf(doc))) {
        complete(mindId);
        return;
      }
      // Its line and that it is over are stored together, or neither: a line gone alone would have
      // the rest of the file come in at a later start (#5198).
      content.upgrade(
        mindId,
        ({ doc }) => {
          if (!doc) return;
          const done = wordImportDone(doc);
          recordWordImportProgress(doc, done, done);
        },
        () => complete(mindId),
      );
    },

    /**
     * The package a Mind was imported from, for export to write into (#105):
     * found by the Mind in the database, never by what its document says,
     * which another client could have written.
     */
    async packageOf(mindId: string): Promise<Uint8Array> {
      const row = db.get<{ sha256: string }>(
        "SELECT sha256 FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
        [mindId],
      );
      try {
        if (!row || !/^[0-9a-f]{64}$/.test(row.sha256)) throw new Error("No package.");
        return await readFile(packagePath(row.sha256));
      } catch (error) {
        log.error("word.export.packageMissing", {
          code: (error as NodeJS.ErrnoException).code ?? "unknown",
        });
        throw new TranslatableError({ key: "error.export.wordPackageMissing" });
      }
    },

    /**
     * A Mind's original, for its checks to leave out (#720): the Document it was imported as or
     * copied from, every version of it, and the bytes it was imported from. Null for a Mind not
     * imported from Word.
     */
    originalOf(mindId: string): CheckedDocument | null {
      const row = db.get<{
        document_id: string | null;
        source_document_id: string | null;
        sha256: string;
      }>(
        `SELECT document_id, source_document_id, sha256 FROM word_packages
         WHERE mind_id = ? AND deleted_at IS NULL`,
        [mindId],
      );
      if (!row) return null;
      const documentIds = [...new Set([row.document_id, row.source_document_id])].filter(
        (each): each is string => each !== null,
      );
      return {
        ...(documentIds.length > 0 && { documentIds }),
        contentHashes: [row.sha256],
      };
    },

    /** The copy kept of a file a Note was imported from, by its SHA-256; null when no Note was (#2216). */
    keptFile(sha256: string): string | null {
      if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
      const imported = db.get(
        "SELECT 1 FROM word_packages WHERE sha256 = ? AND deleted_at IS NULL LIMIT 1",
        [sha256],
      );
      return imported ? packagePath(sha256) : null;
    },

    /** The Document this Mind was imported as: the import, not a duplicate's source (#1935). */
    importedAsOf(mindId: string): string | null {
      return (
        db.get<{ document_id: string | null }>(
          "SELECT document_id FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL",
          [mindId],
        )?.document_id ?? null
      );
    },

    /**
     * Gives a copy of a Mind the original package the Mind was imported from, so the copy's
     * checks leave that file out (by its Document and every version of it, and by its content
     * hash) and it exports back into it (#1935). The copy is not the import, so it carries no
     * Document link: the Document's "imported as" stays the Mind the file was imported as.
     */
    copyPackage(sourceMindId: string, copyMindId: string): void {
      const at = options.now();
      db.run(
        `INSERT INTO word_packages (id, mind_id, sha256, file_name, size, document_id, source_document_id, copied_from_package_id, look_version, completed_at, created_at, updated_at)
         SELECT ?, ?, sha256, file_name, size, NULL, COALESCE(source_document_id, document_id), COALESCE(copied_from_package_id, id), look_version, completed_at, ?, ?
         FROM word_packages WHERE mind_id = ? AND deleted_at IS NULL`,
        [randomUUID(), copyMindId, at, at, sourceMindId],
      );
    },

    ...packageUpgrades,

    /** The system ends the app, which may not close first. */
    sessionEnding: openings.putAllOff,

    /** Stops writing Blocks: each import goes on from where it got to at the next start. */
    close(): void {
      if (!closed) openings.putAllOff();
      closed = true;
    },

    /** Whether imports have stopped for a quit, to go on at the next start. */
    isClosed(): boolean {
      return closed;
    },

    /** Removes the kept packages no Mind keeps any longer, and files a quit left half written. */
    async dropPurged(): Promise<void> {
      const names = closed ? null : await readdir(folder).catch(() => null);
      if (!names || closed) return;
      const kept = new Set(
        db
          .all<{ sha256: string }>(
            "SELECT DISTINCT sha256 FROM word_packages WHERE deleted_at IS NULL",
          )
          .map((row) => row.sha256),
      );
      for (const name of names) {
        if (closed) return;
        const sha256 = name.endsWith(".docx") ? name.slice(0, -".docx".length) : null;
        if (sha256 !== null && kept.has(sha256)) continue;
        if ([...keeping].some((each) => name.startsWith(each))) continue;
        await rm(join(folder, name), { force: true });
      }
    },
  };
}
