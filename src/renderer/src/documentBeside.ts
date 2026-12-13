import type { DocumentPlace } from "../../core/api";
import { useAppStore } from "./store";

/** Opens a Document beside the tab in front, at a place: its original, or a Citation's (#720). */
export function openDocumentBeside(documentId: string, place: DocumentPlace = {}): void {
  const { layout, openDocument } = useAppStore.getState();
  openDocument(
    { documentId, ...place },
    { as: "citation", stay: true, ...(layout && { from: layout.focusedGroupId }) },
  );
}
