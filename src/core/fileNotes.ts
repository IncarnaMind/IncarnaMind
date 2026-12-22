/**
 * Edit as a note (#4956): a checked Word file as a Note, with every result of the check on its
 * sentence. Nothing is sent to an AI. The Note is imported from the file as any other Word file is
 * (./wordImports), in the file's own Folder, so it exports back into it and the file is never
 * evidence for it; asked for again, the Note already made is the one that opens.
 */
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import type * as Y from "yjs";
import type { Logger } from "./adapters";
import { nodeOf, topLevelBlocks } from "./answers/blocks";
import { carriedCheckOf, carryCheck } from "./answers/checks/carriedCheck";
import type { CheckItem, EditFileAsNoteResult } from "./answers/checks/itemTypes";
import { type Document, MIND_SETTINGS_FIELD, type Mind } from "./api";
import { hashBytes } from "./documents/files";
import { InvalidInputError } from "./errors";
import type { MindContent } from "./mindContent";
import type { Database } from "./storage";
import type { createWordImports } from "./wordImports";

/** Which check a Note was made from, in its settings: the check's target. */
const MADE_FROM_KEY = "madeFromCheck";

export interface FileNotesOptions {
  db: Database;
  content: Pick<MindContent, "edit" | "readSettings">;
  wordImports: Pick<ReturnType<typeof createWordImports>, "check" | "import" | "written">;
  /** Where the check of the file's version is kept; null when it was never checked. */
  targetOf(item: CheckItem): string | null;
  peek<T>(targetId: string, look: (blocks: Y.XmlFragment) => T): T;
  document(documentId: string): Document;
  filePath(documentId: string): Promise<string>;
  /** Has the Library read a file of its own again, now. */
  readAgain(path: string): Promise<unknown>;
  folderOf(documentId: string): string | null;
  mind(mindId: string): Mind;
  removeMind(mindId: string): unknown;
  log: Logger;
}

export function createFileNotes(options: FileNotesOptions) {
  const { db, content, wordImports, log } = options;
  /** The Note being made of each check, so a second press opens the same one. */
  const making = new Map<string, Promise<EditFileAsNoteResult>>();

  const madeBefore = (documentId: string, version: string, targetId: string): Mind | null => {
    const rows = db.all<{ mind_id: string }>(
      `SELECT p.mind_id FROM word_packages p JOIN minds m ON m.id = p.mind_id
       WHERE p.document_id = ? AND p.sha256 = ? AND p.deleted_at IS NULL AND m.deleted_at IS NULL
       ORDER BY p.created_at, p.rowid`,
      [documentId, version],
    );
    const made = rows.find(({ mind_id: mindId }) =>
      content.readSettings(mindId, (settings) => settings.get(MADE_FROM_KEY) === targetId),
    );
    return made ? options.mind(made.mind_id) : null;
  };

  /** Word may save the file again while it is imported. */
  const madeFrom = (mindId: string, version: string): boolean =>
    db.get("SELECT 1 FROM word_packages WHERE mind_id = ? AND sha256 = ?", [mindId, version]) !==
    undefined;

  async function make(
    document: Document,
    version: string,
    targetId: string,
  ): Promise<EditFileAsNoteResult> {
    const made = madeBefore(document.id, version, targetId);
    if (made) return { kind: "opened", mind: made, unplaced: 0 };
    const path = await options.filePath(document.id);
    if (hashBytes(await readFile(path)) !== version) {
      await options.readAgain(path);
      return { kind: "changed" };
    }
    const { origin } = await wordImports.check(path);
    const { blocks, check } = options.peek(targetId, (fragment) => ({
      blocks: topLevelBlocks(fragment).map(nodeOf),
      check: carriedCheckOf(fragment),
    }));
    const imported = await wordImports.import(
      { path, origin, folderId: options.folderOf(document.id) },
      { documentId: document.id, title: basename(path, extname(path)), blocks },
    );
    if (!imported.ok) return { kind: "refused", refusal: imported.refusal };
    const { mind } = imported;
    try {
      if (!(await wordImports.written(mind.id))) throw new Error("The Note wasn't written whole.");
      if (!madeFrom(mind.id, version)) {
        options.removeMind(mind.id);
        return { kind: "changed" };
      }
      const unplaced = content.edit(mind.id, (fragment) => {
        fragment.doc?.getMap(MIND_SETTINGS_FIELD).set(MADE_FROM_KEY, targetId);
        return carryCheck(fragment, check, mind.title);
      });
      log.info("file.note.made", { results: check.results.length, unplaced });
      return { kind: "opened", mind: options.mind(mind.id), unplaced };
    } catch (error) {
      options.removeMind(mind.id);
      throw error;
    }
  }

  return {
    /** See `CoreApi.editFileAsNote`. */
    async edit(item: Extract<CheckItem, { kind: "file" }>): Promise<EditFileAsNoteResult> {
      const document = options.document(item.documentId);
      const version = item.contentHash ?? document.contentHash;
      const targetId = options.targetOf({ ...item, contentHash: version });
      if (document.kind !== "docx" || targetId === null) {
        throw new InvalidInputError({ key: "error.check.item" });
      }
      const going =
        making.get(targetId) ??
        make(document, version, targetId).finally(() => making.delete(targetId));
      making.set(targetId, going);
      return going;
    },
  };
}
