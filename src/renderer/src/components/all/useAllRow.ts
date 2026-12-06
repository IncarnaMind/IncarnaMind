import { useState } from "react";
import type { CommandId } from "../../../../shared/commands";
import type { AllItem } from "../../allItems";
import { useDraggedRef, useDragSource } from "../../dragDrop";
import { openItem } from "../../openItem";
import { peekRowProps } from "../../peek";
import { useSelectable } from "../../selection";
import { moveFromMenu, rowDrag } from "../../sidebarMoves";
import { useAppStore } from "../../store";
import { useRename } from "../../useRename";
import { useObjectMenu } from "../ObjectMenu";

/**
 * What a card and a list row share: pressing opens the item in its tab, ⌘-click and Shift-click
 * select, F2 and the ⋯ menu rename, the menu moves it, Space peeks at a Document, and it drags
 * onto a Folder or the composer.
 */
export function useAllRow(item: AllItem, element: () => HTMLElement | null) {
  const object = item.ref;
  const objectMenu = useObjectMenu(object);
  const rename = useRename<HTMLButtonElement>(`all:${item.key}`);
  const select = useSelectable(object, "library", () => openItem(object));
  const dragSource = useDragSource(() => rowDrag(object, "library"));
  const dragged = useDraggedRef(object);
  const example = useAppStore(
    (state) =>
      object.kind === "mind" &&
      [state.examples, ...state.otherExamples].some((each) => each?.mindId === object.id),
  );
  const cites = useAppStore(
    (state) =>
      object.kind === "document" &&
      state.documents.some((each) => each.id === object.id && each.reference !== null),
  );
  const [citing, setCiting] = useState(false);
  const closeCiting = () => {
    setCiting(false);
    element()?.querySelector<HTMLElement>("[data-all-open]")?.focus();
  };
  const moveTo = () => moveFromMenu(element(), object, "library");
  const here: Partial<Record<CommandId, () => void>> =
    object.kind === "mind"
      ? { "mind.rename": rename.start, "mind.moveTo": moveTo }
      : object.kind === "document"
        ? {
            "document.rename": rename.start,
            "document.moveTo": moveTo,
            ...(cites && { "document.citeAs": () => setCiting(true) }),
          }
        : {};
  const commitName = (name: string) => {
    const store = useAppStore.getState();
    return object.kind === "mind"
      ? store.renameMind(object.id, name)
      : object.kind === "document"
        ? store.renameDocument(object.id, name)
        : undefined;
  };
  const peek = object.kind === "document" ? peekRowProps(object.id, "library") : undefined;
  return {
    object,
    objectMenu,
    peek,
    rename,
    select,
    dragSource,
    dragged,
    example,
    here,
    commitName,
    citing,
    closeCiting,
  };
}
