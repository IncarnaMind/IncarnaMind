import * as Y from "yjs";

export const LISTS: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);
export const LIST_ITEMS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

/**
 * Takes out a list a decision left with no item, and an item left holding nothing, up the Note: the
 * editor drops both as it opens it, which would leave the change's Undo nothing to match (#4319).
 */
export function dropEmptied(element: Y.XmlElement): void {
  let at: Y.XmlElement = element;
  while (at.length === 0 && (LISTS.has(at.nodeName) || LIST_ITEMS.has(at.nodeName))) {
    const parent = at.parent;
    if (!(parent instanceof Y.XmlElement || parent instanceof Y.XmlFragment)) return;
    parent.delete(parent.toArray().indexOf(at), 1);
    if (!(parent instanceof Y.XmlElement)) return;
    at = parent;
  }
}
