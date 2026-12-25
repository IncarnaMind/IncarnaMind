import type { EditorState } from "@tiptap/pm/state";
import { NOTE_TAB_NODE } from "../../../core/api";

/** The keys ProseMirror, the lists, the tables and the gap cursor move the cursor or join lines with. */
export const MOVING_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Backspace",
  "Delete",
  "Tab",
]);

/**
 * Whether the caret is in an empty paragraph right under a tab Block. The editor's Backspace would
 * take the line away and look for text above it, and throws where the Note has none (#5175).
 */
export function atEmptyTabTop({ selection, doc }: EditorState): boolean {
  const { $from, empty } = selection;
  if (!empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph") return false;
  if ($from.parent.content.size > 0) return false;
  return doc.resolve($from.before()).nodeBefore?.type.name === NOTE_TAB_NODE;
}
