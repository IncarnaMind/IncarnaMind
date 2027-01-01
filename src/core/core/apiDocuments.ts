import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { silentLogger } from "../activityLog";
import type { AddDocumentsResult } from "../api";
import { parseListOptions } from "../documents";
import { pdfIsLocked, pdfOpensWith } from "../documents/extract";
import { createScannersText } from "../documents/scannersText";
import { wallKey } from "../documents/web";
import { InvalidInputError, isRecord, NotFoundError } from "../errors";
import { safeFileName, writeNewFile } from "../fileNames";
import { nameSpeakersInNotes } from "../meetings/noteSpeakers";
import { assertReviewUnchanged } from "../meetings/reviewUnchanged";
import { addedCounts } from "../usageTracking";
import { parseDocumentId, parseQuoted, parseUnlock } from "./helpers";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiDocuments(
  ctx: Stage36,
): Pick<
  Core,
  | "addDocuments"
  | "saveWebPage"
  | "keepWebPageLook"
  | "fetchWebPageAgain"
  | "wallOfTurn"
  | "saveTextAsDocument"
  | "listDocuments"
  | "renameDocument"
  | "setTranscriptSpeakers"
  | "deleteDocument"
  | "deleteDocuments"
  | "retryDocument"
  | "readHiddenSheets"
  | "unlockDocument"
  | "forgetDocumentPassword"
  | "documentPasswordFor"
  | "listDocumentPasswords"
  | "readDocumentText"
  | "readVersionText"
  | "readCitedPage"
  | "readScannedText"
  | "readScannedQuote"
  | "isScannersText"
  | "readableQuote"
  | "resolveVaultLinks"
> {
  const {
    adapters,
    addDocuments,
    addressPdfs,
    citedPages,
    content,
    dataDir,
    deletable,
    documents,
    events,
    fileWithin,
    filedWithin,
    folders,
    forgetPasswords,
    library,
    meetings,
    now,
    parseTurnPlace,
    pdfPasswords,
    removeDocuments,
    tags,
    turnWall,
    usageData,
    viewing,
    walledFolderId,
    webPages,
  } = ctx;
  const isScannersText = createScannersText({
    isPdf: (documentId) => documents.get(documentId).kind === "pdf",
    filePath: (documentId) => documents.filePath(documentId),
    password: (documentId) => pdfPasswords.of(documentId),
    readScannedQuote: (input) => documents.readScannedQuote(input),
    log: adapters.log ?? silentLogger,
  });
  return {
    addDocuments,
    saveWebPage: async (input) => {
      const folderId = isRecord(input) ? input.folderId : undefined;
      if (
        folderId !== undefined &&
        folderId !== null &&
        !library.snapshot().groups.some((group) => group.id === folderId)
      ) {
        throw new NotFoundError({ key: "error.folder.notFound" });
      }
      const since = now();
      // A save under way for the other side of a wall is never joined: the User's Folder would
      // take a turn's page across it, or never get its own (#2243).
      const into = typeof folderId === "string" ? walledFolderId(folderId) : null;
      let made = false;
      let filed = false;
      // Judged at the filing (#2250): a page this save only joined another's goes nowhere its
      // Folder moved to a wall meanwhile, and the User's own page goes where that wall now is.
      const fileInto = (documentId: string) => {
        if (typeof folderId !== "string") return;
        const current = walledFolderId(folderId);
        if (made || current === into) filed = fileWithin(documentId, current, folderId) !== null;
      };
      const result = await webPages.save(
        input,
        () => {
          made = true;
        },
        undefined,
        "user",
        { key: wallKey(into) },
        fileInto,
        {
          at: (address) => addressPdfs.at(address),
          keep: async (pdf, address) => {
            made = true;
            const into = typeof folderId === "string" ? folderId : null;
            const document = await addressPdfs.keep(pdf, address, into);
            filed = library
              .snapshot()
              .assignments.some((each) => each.documentId === document.id && each.groupId === into);
            return document;
          },
        },
      );
      if (result.outcome === "saved" && !result.existing && !made) fileInto(result.document.id);
      const notFiled =
        result.outcome === "saved" && !result.existing && typeof folderId === "string" && !filed;
      const added: Pick<AddDocumentsResult, "documents" | "skipped"> =
        result.outcome === "saved"
          ? { documents: [result.document], skipped: [] }
          : { documents: [], skipped: [{ path: result.address, reason: "unreadable" }] };
      usageData.record({ event: "documents_added", fields: addedCounts(added, since) });
      return result.outcome === "saved"
        ? {
            ...result,
            document: documents.get(result.document.id),
            ...(notFiled ? { notFiled: true as const } : {}),
          }
        : result;
    },
    keepWebPageLook: async (documentId) => webPages.keepLook(documentId),
    fetchWebPageAgain: async (documentId, options) => webPages.fetchAgain(documentId, options),
    wallOfTurn: async (input) => turnWall(parseTurnPlace(input)),
    saveTextAsDocument: async (input) => {
      if (!isRecord(input) || typeof input.text !== "string" || input.text.trim() === "") {
        throw new InvalidInputError("There is no text to save.");
      }
      const place = parseTurnPlace(input);
      let wall: string | null;
      try {
        wall = turnWall(place);
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
        const key = place.mindId !== null ? "error.paste.noteGone" : "error.paste.conversationGone";
        throw new NotFoundError({ key });
      }
      if (filedWithin(wall, null) === null) {
        throw new InvalidInputError({ key: "error.folder.notFiled" });
      }
      const title = typeof input.name === "string" ? input.name : "";
      const folder = join(dataDir, "Saved text");
      mkdirSync(folder, { recursive: true });
      const text = input.text.endsWith("\n") ? input.text : `${input.text}\n`;
      const name = await writeNewFile(
        folder,
        `${safeFileName(title, "Pasted text")}.md`,
        new TextEncoder().encode(text),
      );
      const { documents: added } = await documents.add([join(folder, name)], (documentId) => {
        // Judged again at the filing (#2250): a Folder that gained a wall between the paste and the
        // Save, or while it was written, takes the paste by the wall it has now.
        let atFiling: string | null = null;
        try {
          atFiling = turnWall(place);
        } catch (error) {
          // Deleted while it was written: nothing more is filed, and the text stays saved.
          if (!(error instanceof NotFoundError)) throw error;
        }
        fileWithin(documentId, atFiling, null);
      });
      const saved = added[0];
      if (!saved) throw new InvalidInputError("The text couldn't be saved.");
      return saved;
    },
    listDocuments: async (options) => {
      const { folderId, includeSubfolders, tagId, linkedFolderId } = parseListOptions(options);
      const folder = folderId === undefined ? undefined : folders.get(folderId);
      return documents.list({
        folderIds: folder && (includeSubfolders ? folders.subtree(folder.id) : [folder.id]),
        tagId: tagId === undefined ? undefined : tags.get(tagId).id,
        linkedFolderId,
      });
    },
    renameDocument: async (id, name) => {
      const renamed = documents.rename(id, name);
      events.emit("documents.renamed", [renamed]);
      return renamed;
    },
    setTranscriptSpeakers: async (input) => {
      if (!isRecord(input)) throw new InvalidInputError({ key: "error.transcript.speakersUnheld" });
      if (Object.hasOwn(input, "expectedSpeakers") || Object.hasOwn(input, "expectedContentHash")) {
        assertReviewUnchanged(input, documents.get(input.documentId));
      }
      const updated = documents.setSpeakers(input.documentId, input.speakers);
      const log = adapters.log ?? silentLogger;
      const inNotes = nameSpeakersInNotes({ content, meetings, log }, updated);
      events.emit("documents.speakersChanged", [updated]);
      return inNotes ? updated : { ...updated, notesUnnamed: true as const };
    },
    deleteDocument: async (id) => removeDocuments(deletable([id])),
    deleteDocuments: async (ids) => removeDocuments(deletable(ids)),
    retryDocument: async (id) => documents.retry(id),
    readHiddenSheets: async (id, readHidden) => documents.readHiddenSheets(id, readHidden),
    unlockDocument: async (input) => {
      const { documentId, password } = parseUnlock(input);
      const document = documents.getMany([documentId])[0];
      if (!document) throw new NotFoundError({ key: "error.document.notFound" });
      if (document.kind !== "pdf") throw new InvalidInputError({ key: "error.document.notPdf" });
      const bytes = await readFile(await documents.filePath(documentId));
      if (!(await pdfIsLocked(bytes))) {
        throw new InvalidInputError({ key: "error.document.notLocked" });
      }
      if (!(await pdfOpensWith(bytes, password))) return { kind: "wrong-password" };
      await pdfPasswords.keep(documentId, password);
      events.emit("documentPasswords.changed", pdfPasswords.kept());
      const failed = document.status === "failed";
      return { kind: "unlocked", document: failed ? documents.retry(documentId) : document };
    },
    forgetDocumentPassword: async (id) => forgetPasswords([parseDocumentId(id)]),
    documentPasswordFor: async (id) => {
      const document = documents.getMany([parseDocumentId(id)])[0];
      if (document?.kind !== "pdf" || !viewing.isShown(document.id)) return null;
      return (await pdfPasswords.of(document.id)) ?? null;
    },
    listDocumentPasswords: async () => {
      const kept = pdfPasswords.kept();
      return documents.getMany(kept).map((each) => each.id);
    },
    readDocumentText: async (id) => documents.readText(id),
    readVersionText: async (input) => documents.readVersionText(input),
    readCitedPage: async (input) => {
      const id = isRecord(input) ? input.documentId : undefined;
      if (typeof id === "string" && documents.getMany([id]).length === 0) {
        throw new NotFoundError({ key: "error.document.notFound" });
      }
      return citedPages.image(input);
    },
    readScannedText: async (id) => documents.readScannedText(id),
    readScannedQuote: async (input) => documents.readScannedQuote(parseQuoted(input)),
    isScannersText: async (input) => isScannersText(parseQuoted(input)),
    readableQuote: async (input) => documents.readableQuote(parseQuoted(input), true),
    resolveVaultLinks: async (id, requests) =>
      documents.resolveVaultLinks(parseDocumentId(id), requests),
  };
}
