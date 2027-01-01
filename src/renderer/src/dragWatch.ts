import { endDrag, useDragState } from "./dragDrop";
import type { ObjectRef } from "./objects";

export interface LiveDragState {
  layout: { groups: readonly { tabs: readonly { id: string }[] }[] } | null;
  minds: readonly { id: string }[];
  documents: readonly { id: string }[];
  library: { groups: readonly { id: string }[] } | null;
  linkedFolders: readonly { id: string }[];
}

export function draggedRefLives(ref: ObjectRef, state: LiveDragState): boolean {
  switch (ref.kind) {
    case "tab":
      return (
        state.layout?.groups.some((group) => group.tabs.some((tab) => tab.id === ref.id)) ?? false
      );
    case "mind":
      return state.minds.some((mind) => mind.id === ref.id);
    case "document":
      return state.documents.some((doc) => doc.id === ref.id);
    case "folder":
      return state.library === null || state.library.groups.some((group) => group.id === ref.id);
    case "linkedFolder":
      return state.linkedFolders.some((folder) => folder.id === ref.id);
    default:
      return true;
  }
}

/**
 * Ends an active drag when a carried tab, Note, Document or Folder leaves this window's state
 * (for example, deleted in another window): the unmounted drag source never receives `dragend`.
 */
export function watchDraggedObjects(
  readState: () => LiveDragState,
  subscribeState: (listener: () => void) => () => void,
): () => void {
  let ending = false;
  const check = () => {
    if (ending) return;
    const source = useDragState.getState().source;
    if (!source) return;
    const state = readState();
    if (!source.refs.every((ref) => draggedRefLives(ref, state))) {
      ending = true;
      try {
        endDrag();
      } finally {
        ending = false;
      }
    }
  };
  const stopStore = subscribeState(check);
  const stopDrag = useDragState.subscribe(check);
  return () => {
    stopStore();
    stopDrag();
  };
}
