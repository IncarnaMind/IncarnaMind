import { randomUUID } from "node:crypto";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import * as Y from "yjs";
import { displayName } from "../../shared/documentNames";
import { translate } from "../../shared/i18n";
import { numberedName } from "../../shared/naming";
import { recordProposalRequest } from "../../shared/proposals";
import { redlineInSettings, setRedline, type WordRedlineInfo } from "../../shared/redline";
import {
  recordWordImportProgress,
  setWordNoteNumbering,
  setWordSource,
  startWordImport,
  wordFingerprint,
} from "../../shared/wordFiles";
import { setWordLook } from "../../shared/wordLook";
import { createElement } from "../answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  DEFAULT_MIND_KIND,
  type Document,
  type DocumentVersionText,
  type Mind,
  type WordSource,
} from "../api";
import { WORD_LOOK_VERSION } from "../documents/formats/docxLook";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Language } from "../language";
import type { MindContent } from "../mindContent";
import type { createMinds } from "../minds";
import type { Database } from "../storage";
import { WORD_PACKAGES_FOLDER } from "../wordImports";
import { type BuiltRedline, buildRedlineBlocks } from "./diffBlocks";
import { readWordVersionSource } from "./versions";

const BATCH_START = 200;
const BATCH_MAX = 3200;

export interface WordRedlinesOptions {
  db: Database;
  dataDir: string;
  content: MindContent;
  minds: ReturnType<typeof createMinds>;
  document(documentId: string): Document;
  folderOfDocument(documentId: string): string | null;
  readVersionText(documentId: string, contentHash: string): DocumentVersionText | null;
  language(): Language;
  mindsChanged(): void;
  watchUnchanged(
    mindId: string,
    options: { title: string; folderId: string | null; ignoreInitialWordPackage: boolean },
  ): void;
  refreshUnchanged(mindId: string): void;
  now(): string;
}

export interface CompareWordVersionsResult {
  mind: Mind;
  reused: boolean;
}

function recordSources(
  doc: Y.Doc,
  element: Y.XmlElement,
  sources: ReadonlyMap<string, WordSource>,
): void {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const source = typeof id === "string" ? sources.get(id) : undefined;
  if (typeof id === "string" && source) {
    setWordSource(doc, id, { ...source, f: wordFingerprint(element) });
  }
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) recordSources(doc, child, sources);
  }
}

export function createWordRedlines(options: WordRedlinesOptions) {
  const { db, dataDir, content, minds } = options;
  const folder = join(dataDir, WORD_PACKAGES_FOLDER);
  let closed = false;

  const keepPackage = async (sha256: string, bytes: Uint8Array) => {
    await mkdir(folder, { recursive: true });
    const path = join(folder, `${sha256}.docx`);
    try {
      await stat(path);
      return;
    } catch {
      // Not kept yet.
    }
    const tmp = join(folder, `${sha256}.${randomUUID()}.partial`);
    await writeFile(tmp, bytes);
    await rename(tmp, path);
  };

  /** Finds an existing live redline Note for the same Document and version pair. */
  const findExisting = (
    documentId: string,
    earlierHash: string,
    currentHash: string,
  ): Mind | null => {
    const candidateIds = new Set<string>();
    const fromPackages = db.all<{ mind_id: string }>(
      `SELECT p.mind_id FROM word_packages p
       JOIN minds m ON m.id = p.mind_id
       WHERE p.source_document_id = ? AND p.document_id IS NULL
         AND p.deleted_at IS NULL AND m.deleted_at IS NULL`,
      [documentId],
    );
    for (const row of fromPackages) candidateIds.add(row.mind_id);
    // Also check live Notes in the Document's Folder in case draft 2 was text-only without a package.
    const folderId = options.folderOfDocument(documentId);
    const inFolder = db.all<{ id: string }>(
      `SELECT id FROM minds WHERE folder_id IS ? AND deleted_at IS NULL`,
      [folderId],
    );
    for (const row of inFolder) candidateIds.add(row.id);

    for (const mindId of candidateIds) {
      let info: WordRedlineInfo | null = null;
      try {
        info = content.readSettings(mindId, redlineInSettings);
      } catch {
        continue;
      }
      if (
        info &&
        info.documentId === documentId &&
        info.earlierHash === earlierHash &&
        info.currentHash === currentHash
      ) {
        return minds.get(mindId);
      }
    }
    return null;
  };

  const writeRemainingBatches = async (
    mindId: string,
    built: BuiltRedline,
    from: number,
  ): Promise<void> => {
    let done = from;
    let size = BATCH_START * 2;
    while (done < built.blocks.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (closed) return;
      if (!db.get("SELECT 1 FROM minds WHERE id = ? AND deleted_at IS NULL", [mindId])) return;
      const batch = built.blocks.slice(done, done + size);
      size = Math.min(size * 2, BATCH_MAX);
      const written = done;
      content.edit(mindId, (blocks) => {
        const doc = blocks.doc;
        if (!doc) return;
        const elements = batch.map(createElement);
        blocks.insert(Math.min(written, blocks.length), elements);
        for (const element of elements) recordSources(doc, element, built.sources);
        if (built.report) {
          recordWordImportProgress(doc, written + batch.length, built.blocks.length);
        }
      });
      options.refreshUnchanged(mindId);
      done += batch.length;
    }
  };

  return {
    async compareWordVersions(documentId: unknown): Promise<CompareWordVersionsResult> {
      if (typeof documentId !== "string" || documentId === "") {
        throw new InvalidInputError("A Document id must be a non-empty string.");
      }
      const doc = options.document(documentId);
      if (doc.kind !== "docx" || !doc.earlierWordVersion) {
        throw new NotFoundError({ key: "error.redline.noEarlierVersion" });
      }
      const {
        contentHash: earlierHash,
        draftNumber,
        currentDraftNumber,
        earlierAt,
        currentAt,
      } = doc.earlierWordVersion;

      const existing = findExisting(doc.id, earlierHash, doc.contentHash);
      if (existing) return { mind: existing, reused: true };

      const earlier = await readWordVersionSource(
        db,
        dataDir,
        doc,
        earlierHash,
        options.readVersionText,
      );
      const current = await readWordVersionSource(
        db,
        dataDir,
        doc,
        doc.contentHash,
        options.readVersionText,
      );
      if (!earlier || !current) {
        throw new NotFoundError({ key: "error.redline.noEarlierVersion" });
      }

      const built = buildRedlineBlocks(earlier, current, currentAt);
      const docName = displayName(doc);
      const lang = options.language();
      const baseTitle = translate(lang, "redline.noteTitle", {
        name: docName,
        from: draftNumber,
        to: currentDraftNumber,
      });

      const hasPackage = current.kind === "package";
      if (hasPackage) await keepPackage(current.contentHash, current.bytes);

      const at = options.now();
      const folderId = options.folderOfDocument(doc.id);
      const fileName = basename(doc.path) || `${docName}.docx`;
      const mind = db.transaction(() => {
        const existingTitles = db.all<{ title: string; auto_title: string }>(
          "SELECT title, auto_title FROM minds WHERE deleted_at IS NULL",
        );
        const taken = existingTitles.map((row) => row.title.trim() || row.auto_title.trim());
        const title = numberedName(baseTitle, taken) ?? baseTitle;
        const made = minds.create({ title, kind: DEFAULT_MIND_KIND, folderId });
        if (hasPackage) {
          db.run(
            `INSERT INTO word_packages (id, mind_id, sha256, file_name, size, document_id,
               source_document_id, look_version, completed_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
            [
              randomUUID(),
              made.id,
              current.contentHash,
              fileName,
              current.bytes.byteLength,
              doc.id,
              WORD_LOOK_VERSION,
              at,
              at,
              at,
            ],
          );
        }
        return made;
      });

      const redlineInfo: WordRedlineInfo = {
        documentId: doc.id,
        documentName: docName,
        earlierHash,
        currentHash: doc.contentHash,
        earlierDraft: draftNumber,
        currentDraft: currentDraftNumber,
        earlierAt,
        currentAt,
      };

      const firstBatch = built.blocks.slice(0, BATCH_START);
      content.edit(mind.id, (blocks) => {
        const docY = blocks.doc;
        if (!docY) return;
        setRedline(docY, redlineInfo);
        if (hasPackage && built.report) {
          startWordImport(
            docY,
            {
              name: fileName,
              sha256: current.contentHash,
              size: current.bytes.byteLength,
              part: current.part,
              documentId: doc.id,
            },
            "someone-else",
            built.report,
            built.blocks.length,
          );
          if (built.look) setWordLook(docY, built.look);
          if (built.noteNumbering) setWordNoteNumbering(docY, built.noteNumbering);
        }
        for (const [reqId, req] of built.changes) recordProposalRequest(docY, reqId, req);
        const elements = firstBatch.map(createElement);
        blocks.insert(0, elements);
        for (const element of elements) recordSources(docY, element, built.sources);
        if (hasPackage && built.report) {
          recordWordImportProgress(docY, firstBatch.length, built.blocks.length);
        }
      });

      options.watchUnchanged(mind.id, {
        title: mind.title,
        folderId: mind.folderId,
        ignoreInitialWordPackage: hasPackage,
      });

      if (firstBatch.length < built.blocks.length) {
        void writeRemainingBatches(mind.id, built, firstBatch.length);
      }

      options.mindsChanged();
      return { mind, reused: false };
    },

    close(): void {
      closed = true;
    },
  };
}
