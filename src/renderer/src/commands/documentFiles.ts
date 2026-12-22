/** A Document's file in the computer's other apps: opened, shown where it is, or saved as a copy. */
import type { Document } from "../../../core/api";
import { files } from "../core";
import { showFileLabelKey, userFile } from "../fileInfo";
import { handedFileThere, isHandedFile, openHandedLabelKey, saveHandedCopy } from "../handedOnDisk";
import { fileStatusLabel } from "../linkedFolders";
import { useAppStore } from "../store";
import { openDocument } from "./openDocument";
import type { Command, CommandContext } from "./registry";
import { documentsOf, everyDocument, idsOf, onlyOne, versionShownOf } from "./targets";

/** Why a Document's file can't be opened or shown now, if it can't. */
const fileReason = (ctx: CommandContext) => {
  for (const document of documentsOf(ctx)) {
    const state = fileStatusLabel(document.fileStatus);
    if (state) return { reason: state.reason };
  }
  return true as const;
};

/** An AI's own file is offered only while it holds the version in view (#5002). */
const fileInView = (ctx: CommandContext) => (document: Document) =>
  isHandedFile(document)
    ? versionShownOf(ctx, document) === null && handedFileThere(document)
    : userFile(document);

const handedOf = (ctx: CommandContext): Document | null => {
  const [document] = documentsOf(ctx);
  return document && isHandedFile(document) ? document : null;
};

export const documentFileCommands: readonly Command[] = [
  {
    id: "document.openExternally",
    label: (ctx, t) => {
      const document = handedOf(ctx);
      return t(document ? openHandedLabelKey(document.kind) : "documents.copy.open");
    },
    group: "file",
    appliesTo: ["document"],
    when: (ctx) => onlyOne(ctx) && everyDocument(ctx, fileInView(ctx)),
    // Its file isn't where it was: the item says why.
    enabled: fileReason,
    reversible: true,
    run: (ctx) => openDocument(ctx, "document.openExternally", idsOf(ctx, "document")),
  },
  {
    id: "document.showInFolder",
    label: (_ctx, t) => t(showFileLabelKey(navigator.platform)),
    group: "file",
    appliesTo: ["document"],
    when: (ctx) => onlyOne(ctx) && everyDocument(ctx, fileInView(ctx)),
    enabled: fileReason,
    reversible: true,
    run(ctx) {
      for (const id of idsOf(ctx, "document")) {
        files.showDocumentInFolder(id).catch(useAppStore.getState().reportError);
      }
    },
  },
  {
    id: "document.saveCopy",
    label: "unsaved.saveCopy",
    group: "file",
    appliesTo: ["document"],
    when: (ctx) => onlyOne(ctx) && everyDocument(ctx, isHandedFile),
    // A new file under a free name: nothing is replaced.
    reversible: true,
    run(ctx) {
      const document = handedOf(ctx);
      if (document) return saveHandedCopy(document, versionShownOf(ctx, document));
    },
  },
];
