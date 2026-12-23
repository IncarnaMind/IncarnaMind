/**
 * A file an agent handed over, where the agent keeps it (#5002): read again when the User looks at
 * the item, and opened there only while it holds the version in view.
 */
import { useEffect } from "react";
import { create } from "zustand";
import type { CoreApi, Document } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { useAnnotations } from "./annotations";
import { core } from "./core";
import { translateNow } from "./i18n";
import { currentTabOf } from "./layoutSlice";
import { useNotices } from "./notices";
import { savedFolderLabel } from "./outputFiles";
import { useAppStore } from "./store";

interface HandedOnDisk {
  /** What each file held when it was last read, by its Document: null, it wasn't there. */
  byDocument: Readonly<Record<string, string | null>>;
  /** The User's own version that one from outside stands over, not yet seen; null for none. */
  replacedEdit: Readonly<Record<string, number | null>>;
}

export const useHandedOnDisk = create<HandedOnDisk>(() => ({ byDocument: {}, replacedEdit: {} }));

/** Whether a Document is a file an agent handed over: in a Linked folder it is the User's own file. */
export const isHandedFile = (
  document: Pick<Document, "handedBy" | "linkedFolderId" | "kind">,
): boolean =>
  document.handedBy !== null &&
  document.linkedFolderId === null &&
  (document.kind === "docx" ||
    document.kind === "xlsx" ||
    document.kind === "pptx" ||
    document.kind === "pdf");

/** Whether the agent's own file holds the version its Document does, as it was last read. */
export const handedFileThere = (document: Pick<Document, "id" | "contentHash">): boolean =>
  useHandedOnDisk.getState().byDocument[document.id] === document.contentHash;

const OPEN_LABELS: Partial<Record<Document["kind"], MessageKey>> = {
  docx: "viewer.file.openInWord",
  xlsx: "viewer.sheet.openInExcel",
  pptx: "viewer.file.openInPowerPoint",
};

export const openHandedLabelKey = (kind: Document["kind"]): MessageKey =>
  OPEN_LABELS[kind] ?? "documents.copy.open";

export async function readHandedAgain(documentId: string): Promise<void> {
  const editBefore = useHandedOnDisk.getState().replacedEdit[documentId] ?? null;
  try {
    const read = await core.readHandedFile(documentId);
    useHandedOnDisk.setState(({ byDocument, replacedEdit }) => {
      const edit = replacedEdit[documentId] ?? null;
      // Dismissed while this was read, which may have begun before the core was told.
      const dismissed = edit === null && editBefore !== null && editBefore === read.replacedEdit;
      return {
        ...(byDocument[documentId] !== read.onDisk && {
          byDocument: { ...byDocument, [documentId]: read.onDisk },
        }),
        ...(edit !== read.replacedEdit &&
          !dismissed && {
            replacedEdit: { ...replacedEdit, [documentId]: read.replacedEdit },
          }),
      };
    });
  } catch (error) {
    console.error("The agent's file couldn't be read again.", error);
  }
}

/** The User has seen that their edit was replaced: it isn't said again. */
export async function seenReplacedEdit(documentId: string): Promise<void> {
  useHandedOnDisk.setState(({ replacedEdit }) => ({
    replacedEdit: { ...replacedEdit, [documentId]: null },
  }));
  try {
    await core.seenReplacedEdit(documentId);
  } catch (error) {
    console.error("That a replaced edit was seen wasn't kept.", error);
  }
}

/**
 * Reads an agent's file again as its item is opened, each time the window comes to the front, and
 * as another version is shown, which may stand over an edit of the User's.
 */
export function useHandedReadAgain(document: Document | undefined): void {
  const documentId = document && isHandedFile(document) ? document.id : null;
  const version = document?.contentHash;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another version is what reads it again
  useEffect(() => {
    if (documentId === null) return;
    const read = () => void readHandedAgain(documentId);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [documentId, version]);
}

/** What a menu open on a Document offers of an agent's file, read again as it opens. */
export function useHandedInMenu(documentId: string | null): void {
  useHandedOnDisk((state) => (documentId === null ? undefined : state.byDocument[documentId]));
  useEffect(() => {
    if (documentId === null) return;
    const document = useAppStore.getState().documents.find((each) => each.id === documentId);
    if (document && isHandedFile(document)) void readHandedAgain(documentId);
  }, [documentId]);
}

/** Saves a version (null: the current one) in the Output location, and says where. */
export async function saveHandedCopy(
  document: Pick<Document, "id">,
  version: Parameters<CoreApi["saveHandedFileCopy"]>[0]["version"],
): Promise<void> {
  try {
    const file = await core.saveHandedFileCopy({ documentId: document.id, version });
    const front = currentTabOf(useAppStore.getState().layout)?.item;
    if (front?.kind === "document" && front.documentId === document.id) {
      useAnnotations.getState().showExport({ documentId: document.id, ...file });
      return;
    }
    useNotices.getState().confirm("export.doneIn", {
      name: file.name,
      folder: savedFolderLabel(file, translateNow),
    });
  } catch (error) {
    useAppStore.getState().reportError(error);
  }
}
