// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput, AiOutputVersion } from "../../../../core/api";
import { useAiOutputsStore } from "../../aiOutputsStore";
import { showNoteChange } from "../../mindChanges";
import { turnBlocksKey, useNamedChanges } from "../../namedChanges";
import { useAppStore } from "../../store";
import { canOpenArtifact } from "./artifact-list-view";

export { canOpenArtifact };

/**
 * Opens the real object in IncarnaMind:
 * - Note: opens the Note and scrolls to this version's turn change (#4084's Open)
 * - Canvas: opens the Canvas in its tab
 * - Word file / handed file: opens the Document in the Library viewer
 */
export function openArtifact(item: AiOutput, version?: AiOutputVersion | null): void {
  if (!canOpenArtifact(item)) return;
  useAiOutputsStore.getState().closeConversationPreview();
  const note = version?.note ?? item.note;
  if (item.kind === "note" && note) {
    const remembered =
      note.turnId !== ""
        ? (useNamedChanges.getState().blocksByTurn[turnBlocksKey(note.turnId, note.mindId)] ?? [])
        : [];
    const blockIds = [
      ...new Set([...remembered, ...(note.firstBlockId ? [note.firstBlockId] : [])]),
    ];
    showNoteChange(note.mindId, {
      requests: note.requests,
      blockIds,
    });
    return;
  }
  const canvasId = version?.canvas?.canvasId ?? item.canvas?.canvasId;
  if (item.kind === "canvas" && canvasId) {
    void useAppStore
      .getState()
      .changeLayout({
        type: "open",
        item: { kind: "canvas", canvasId },
        where: { in: "place" },
      })
      .catch(useAppStore.getState().reportError);
    return;
  }
  const documentId = version?.file?.documentId ?? item.file?.documentId;
  if (documentId) {
    void useAppStore
      .getState()
      .openDocument({ documentId })
      .catch(useAppStore.getState().reportError);
  }
}
