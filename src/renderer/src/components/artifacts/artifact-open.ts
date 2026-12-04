// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput } from "../../../../core/api";
import { showNoteChange } from "../../mindChanges";
import { useNamedChanges } from "../../namedChanges";
import { useAppStore } from "../../store";
import { canOpenArtifact } from "./artifact-list-view";

export { canOpenArtifact };

/**
 * Opens the real object in IncarnaMind:
 * - Note: opens the Note and scrolls to this turn's change (#4084's Open)
 * - Canvas: opens the Canvas in its tab
 * - Word file / handed file: opens the Document in the Library viewer
 */
export function openArtifact(item: AiOutput): void {
  if (!canOpenArtifact(item)) return;
  if (item.kind === "note" && item.note) {
    const remembered =
      item.note.turnId !== ""
        ? (useNamedChanges.getState().firstBlockByTurn[item.note.turnId] ?? null)
        : null;
    showNoteChange(item.note.mindId, {
      requests: item.note.requests,
      blockId: remembered ?? item.note.firstBlockId,
      preferWaiting: item.note.waitingCount > 0,
    });
    return;
  }
  if (item.kind === "canvas" && item.canvas) {
    void useAppStore
      .getState()
      .changeLayout({
        type: "open",
        item: { kind: "canvas", canvasId: item.canvas.canvasId },
        where: { in: "place" },
      })
      .catch(useAppStore.getState().reportError);
    return;
  }
  if (item.file?.documentId) {
    void useAppStore
      .getState()
      .openDocument({ documentId: item.file.documentId })
      .catch(useAppStore.getState().reportError);
  }
}
