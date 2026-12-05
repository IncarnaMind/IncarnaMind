import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { CITATION_NODE } from "../../../core/api";

/** The chip of the Citation at `pos`, as its node view draws it. */
export function chipAt(view: EditorView, pos: number): HTMLElement | null {
  const dom = view.nodeDOM(pos);
  return dom instanceof HTMLElement
    ? dom.querySelector<HTMLElement>("[data-testid='citation-chip']")
    : null;
}

/** Whether the Citation at `pos` has a chip its node view hides (#4155): its number takes no room. */
export function hiddenChip(view: EditorView, pos: number): boolean {
  return chipAt(view, pos)?.classList.contains("citation-marker--hidden") ?? false;
}

/**
 * Moves the caret past what a key would otherwise step onto unseen, one press at a time, or remove
 * unseen: zero-width chips, and the spaces before them that take no room. The key then acts on
 * what is beyond. Null where no hidden chip is next.
 */
export function pastHiddenChips(view: EditorView, step: -1 | 1, widen: boolean) {
  const { selection, doc } = view.state;
  if (!selection.empty && !widen) return null;
  const chipLook = (pos: number) => {
    if (doc.nodeAt(pos)?.type.name !== CITATION_NODE) return null;
    if (hiddenChip(view, pos)) return "hidden";
    return chipAt(view, pos)?.classList.contains("citation-marker--joined") ? "joined" : null;
  };
  // A space takes no room when the spaces it is among run up to a hidden or joined chip.
  const unseen = (pos: number) => {
    if (pos < 0 || pos >= doc.content.size) return null;
    let end = pos;
    while (end < doc.content.size && doc.textBetween(end, end + 1) === " ") end++;
    const chip = chipLook(end);
    return chip === null ? null : end === pos ? chip : "space";
  };
  let at = selection.head;
  let hidden = false;
  for (
    let next = unseen(step < 0 ? at - 1 : at);
    next !== null;
    next = unseen(step < 0 ? at - 1 : at)
  ) {
    if (next === "hidden") hidden = true;
    at += step;
  }
  if (!hidden) return null;
  return view.state.tr.setSelection(TextSelection.create(doc, widen ? selection.anchor : at, at));
}
