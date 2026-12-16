import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type { NoteComposedRequest, NoteSelectionBlock } from "../../core/api";
import { InvalidInputError } from "../../core/errors";
import type { Language } from "../../core/language";
import { translate } from "../../shared/i18n";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import { NODE_CHARACTER } from "../../shared/proposals";

/** Whether typed words or a selected quote exceeds `MAX_NOTE_ASK_CHARS` (#822). */
export const isNoteAskOverLimit = (typed: string, quote = ""): boolean =>
  typed.length > MAX_NOTE_ASK_CHARS || quote.length > MAX_NOTE_ASK_CHARS;

/** Reports `error.agent.selectionTooLong` and returns true when a selection exceeds `MAX_NOTE_ASK_CHARS` (#822). */
export function refuseLongSelection(
  text: string,
  reportError: (error: unknown) => void,
  byCodePoints = false,
): boolean {
  const length = byCodePoints ? [...text.trim()].length : text.length;
  if (length <= MAX_NOTE_ASK_CHARS) return false;
  reportError(new InvalidInputError({ key: "error.agent.selectionTooLong" }));
  return true;
}

/** Builds the request text and structured app-composed payload for a selection toolbar action (#822). */
export function selectionEditRequest(
  ownAi: "improve" | "shorten" | "translate" | "edit",
  instruction: string | undefined,
  interfaceLanguage: Language,
): { words: string; composed?: NoteComposedRequest } {
  if (ownAi === "edit") return { words: (instruction ?? "").trim() };
  if (ownAi === "translate") {
    const target = instruction?.trim() ?? "";
    if (target === "") return { words: "" };
    return {
      words: translate(interfaceLanguage, "noteAsk.action.translate", { language: target }),
      composed: { kind: "selection", action: "translate", language: target, interfaceLanguage },
    };
  }
  return {
    words: translate(interfaceLanguage, `noteAsk.action.${ownAi}` as "noteAsk.action.improve"),
    composed: { kind: "selection", action: ownAi, interfaceLanguage },
  };
}
const CARET_WORDS = 80;

/** The opening words of the paragraph the cursor is in, with nothing selected: where to write. */
export function caretOf(state: EditorState): string {
  const { empty, $from } = state.selection;
  if (!empty || $from.depth === 0) return "";
  return state.doc
    .child($from.index(0))
    .textBetween(0, state.doc.child($from.index(0)).content.size, " ", "")
    .trim()
    .slice(0, CARET_WORDS);
}

/**
 * An inline node in the text around a selection, as the core reads it there
 * (src/core/agents/access.ts): a line break as a space, anything else (a Citation, a footnote) as
 * one mark, so a change that drops it is a change outside the selection.
 */
const leafOf = (node: ProseMirrorNode) => (node.type.name === "hardBreak" ? " " : NODE_CHARACTER);

/**
 * The words selected in the Note, as a request's context: their text, and for each top-level
 * Block they are in its plain text before and after them, which a change inside leaves alone.
 * Null when nothing is selected.
 */
export function selectedForRequest(
  state: EditorState,
): { quote: string; selection: NoteSelectionBlock[] } | null {
  const { from, to, empty } = state.selection;
  if (empty) return null;
  const selection: NoteSelectionBlock[] = [];
  state.doc.forEach((node, offset) => {
    const start = offset + 1;
    const end = offset + node.nodeSize - 1;
    if (end <= from || start >= to) return;
    const blockId = node.attrs.id;
    if (typeof blockId !== "string" || blockId === "") return;
    selection.push({
      blockId,
      before: state.doc.textBetween(start, Math.max(start, from), " ", leafOf),
      after: state.doc.textBetween(Math.min(end, to), end, " ", leafOf),
    });
  });
  const quote = state.doc.textBetween(from, to, " ", "").trim();
  return quote !== "" && selection.length > 0 ? { quote, selection } : null;
}
