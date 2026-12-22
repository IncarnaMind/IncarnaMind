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

/** What each file held when it was last read, by its Document: null, it wasn't there. */
export const useHandedOnDisk = create<{ byDocument: Readonly<Record<string, string | null>> }>(
  () => ({ byDocument: {} }),
);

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
  try {
    const { onDisk } = await core.readHandedFile(documentId);
    useHandedOnDisk.setState(({ byDocument }) =>
      byDocument[documentId] === onDisk
        ? {}
        : { byDocument: { ...byDocument, [documentId]: onDisk } },
    );
  } catch (error) {
    console.error("The agent's file couldn't be read again.", error);
  }
}

/** Reads an agent's file again as its item is opened, and each time the window comes to the front. */
export function useHandedReadAgain(document: Document | undefined): void {
  const documentId = document && isHandedFile(document) ? document.id : null;
  useEffect(() => {
    if (documentId === null) return;
    const read = () => void readHandedAgain(documentId);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [documentId]);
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
