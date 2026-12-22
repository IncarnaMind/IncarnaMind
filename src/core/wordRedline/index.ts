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
  type CompareWordVersionsResult,
  DEFAULT_MIND_KIND,
  type Document,
  type DocumentVersionText,
  type Mind,
  type WordSource,
} from "../api";
import { WORD_LOOK_VERSION } from "../documents/formats/docxLook";
import { InvalidInputError, NotFoundError, TranslatableError } from "../errors";
import type { Language } from "../language";
import type { Logger } from "../logger";
import type { MindContent } from "../mindContent";
import type { createMinds } from "../minds";
import type { Database } from "../storage";
import { WORD_PACKAGES_FOLDER } from "../wordImports";
import {
  type BuiltRedline,
  buildRedline,
  buildTextRedline,
  lookOfBoth,
  RedlineNotRightError,
} from "./build";
import { readWordVersionSource, type WordRedlineVersionSource } from "./versions";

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
  log: Logger;
  now(): string;
}

type PackageSource = Extract<WordRedlineVersionSource, { kind: "package" }>;

function recordSources(
  doc: Y.Doc,
  element: Y.XmlElement,
  sources: ReadonlyMap<string, Omit<WordSource, "f">>,
  prints: ReadonlyMap<string, string>,
): void {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  const source = typeof id === "string" ? sources.get(id) : undefined;
  if (typeof id === "string" && source) {
    setWordSource(doc, id, { ...source, f: prints.get(id) ?? wordFingerprint(element) });
  }
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) recordSources(doc, child, sources, prints);
  }
}

export function createWordRedlines(options: WordRedlinesOptions) {
  const { db, dataDir, content, minds } = options;
  const folder = join(dataDir, WORD_PACKAGES_FOLDER);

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

  const build = async (
    documentId: string,
    earlier: WordRedlineVersionSource,
    current: PackageSource,
    currentAt: string,
  ): Promise<BuiltRedline> => {
    try {
      if (earlier.kind === "package") {
        return await buildRedline(earlier.structure, current.structure, currentAt);
      }
      const text = options.readVersionText(documentId, current.contentHash);
      if (!text) throw new NotFoundError({ key: "error.redline.noEarlierVersion" });
      return await buildTextRedline(earlier.pages, text.pages, current.structure, currentAt);
    } catch (error) {
      if (!(error instanceof RedlineNotRightError)) throw error;
      options.log.error("word.redline.notRight", {
        documentId,
        blocks: error.kinds.join(", "),
        text: earlier.kind === "text",
      });
      throw new TranslatableError({ key: "error.redline.notRight" });
    }
  };

  return {
    async compareWordVersions(documentId: unknown): Promise<CompareWordVersionsResult> {
      if (typeof documentId !== "string" || documentId === "") {
        throw new InvalidInputError({ key: "error.redline.documentId" });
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
      if (!earlier) throw new NotFoundError({ key: "error.redline.noEarlierVersion" });
      if (current?.kind !== "package") {
        throw new NotFoundError({ key: "error.redline.currentGone" });
      }
      const { structure } = current;
      const built = await build(doc.id, earlier, current, currentAt);
      const docName = displayName(doc);
      const lang = options.language();
      const baseTitle = translate(lang, "redline.noteTitle", {
        name: docName,
        from: draftNumber,
        to: currentDraftNumber,
      });

      await keepPackage(current.contentHash, current.bytes);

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
        wordsOnly: earlier.kind === "text",
      };
      content.edit(mind.id, (blocks) => {
        const docY = blocks.doc;
        if (!docY) return;
        setRedline(docY, redlineInfo);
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
          structure.report,
          built.blocks.length,
        );
        setWordLook(
          docY,
          earlier.kind === "package"
            ? lookOfBoth(earlier.structure.look, structure.look)
            : structure.look,
        );
        setWordNoteNumbering(docY, structure.noteNumbering);
        for (const [id, change] of built.changes) recordProposalRequest(docY, id, change);
        const elements = built.blocks.map(createElement);
        blocks.insert(0, elements);
        for (const element of elements) {
          recordSources(docY, element, structure.sources, built.prints);
        }
        recordWordImportProgress(docY, built.blocks.length, built.blocks.length);
      });
      if (structure.comments.length > 0) {
        content.editComments(mind.id, (comments) => {
          for (const comment of structure.comments) comments.set(comment.id, comment);
        });
      }

      options.watchUnchanged(mind.id, {
        title: mind.title,
        folderId: mind.folderId,
        ignoreInitialWordPackage: true,
      });
      options.mindsChanged();
      return { mind, reused: false };
    },
  };
}
