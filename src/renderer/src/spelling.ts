import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { create } from "zustand";
import { files } from "./core";
import { asOneStep } from "./editor/editorUndo";
import { findMatches } from "./editor/findInMind";
import { focusNow } from "./editor/footnoteSchema";

/** As many corrections as a menu offers. */
const MOST_CORRECTIONS = 3;
/** The longest a word is looked for on each side of a place in the text. */
const REACH = 60;

export interface Misspelling {
  word: string;
  /** What the computer's own checker offers for it, best first. */
  corrections: readonly string[];
  /** Writes `to` in the word's place, as typed. */
  correct(to: string): void;
  /** Puts the keyboard back in the text the word is in. */
  focus(): void;
}

/** What a menu opened by a right-click or its key stands on, for the menu of that button. */
export const useSpellingOf = create<{
  button: HTMLButtonElement | null;
  spelling: Misspelling | null;
}>(() => ({ button: null, spelling: null }));

export function forgetSpellingOf(button: HTMLButtonElement | null): void {
  if (button !== null && useSpellingOf.getState().button === button)
    useSpellingOf.setState({ button: null, spelling: null });
}

const WORDS = new Intl.Segmenter("en", { granularity: "word" });

/** The word at `index` of `text`, or ending there. */
export function wordAt(text: string, index: number): { from: number; to: number } | null {
  const before = /\S*$/u.exec(text.slice(Math.max(0, index - REACH), index))?.[0].length ?? 0;
  const start = index - before;
  const stretch = /^\S*/u.exec(text.slice(start, index + REACH))?.[0] ?? "";
  const words = WORDS.segment(stretch);
  for (const at of [before, before - 1]) {
    const found = at < 0 ? undefined : words.containing(at);
    if (found?.isWordLike)
      return { from: start + found.index, to: start + found.index + found.segment.length };
  }
  return null;
}

type Point = { x: number; y: number };

const isField = (target: unknown): target is HTMLInputElement | HTMLTextAreaElement =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && ["text", "search"].includes(target.type));

function offered(
  text: string,
  index: number,
  edit: (from: number, to: number) => Pick<Misspelling, "correct" | "focus"> | null,
): Misspelling | null {
  const at = wordAt(text, index);
  if (!at) return null;
  const word = text.slice(at.from, at.to);
  const corrections = files.spellingOf(word);
  if (!corrections) return null;
  const edits = edit(at.from, at.to);
  return edits && { word, corrections: corrections.slice(0, MOST_CORRECTIONS), ...edits };
}

function inField(
  field: HTMLInputElement | HTMLTextAreaElement,
  point: Point | undefined,
): Misspelling | null {
  if (field.readOnly || field.disabled) return null;
  const pointed = point && document.caretPositionFromPoint(point.x, point.y);
  const index = pointed?.offsetNode === field ? pointed.offset : field.selectionStart;
  if (index === null || index === undefined) return null;
  return offered(field.value, index, (from, to) => {
    const word = field.value.slice(from, to);
    return {
      correct(corrected) {
        field.focus();
        if (field.value.slice(from, to) !== word) return;
        field.setSelectionRange(from, to);
        // As typed, so the field's own Undo takes it back in one step.
        document.execCommand("insertText", false, corrected);
      },
      focus: () => field.focus(),
    };
  });
}

/**
 * Writes `corrected` over the `word` nearest `near`, where words written above it since have moved
 * it, in the look it has and as one step of Undo.
 */
export function correctInNote(editor: Editor, word: string, near: number, corrected: string): void {
  focusNow(editor);
  const { doc, schema, tr } = editor.state;
  const [at] = findMatches(doc, word, {
    matchCase: true,
    wholeWord: true,
    exact: true,
    footnotes: false,
  }).sort((one, other) => Math.abs(one.from - near) - Math.abs(other.from - near));
  if (!at) return;
  const marks = doc.resolve(at.from).nodeAfter?.marks ?? [];
  tr.replaceWith(at.from, at.to, schema.text(corrected, marks));
  tr.setSelection(TextSelection.create(tr.doc, at.from + corrected.length));
  asOneStep(editor, () => editor.view.dispatch(tr));
}

/** Whether the place pointed at is on the word itself, not on the blank beside its line. */
function onWord(editor: Editor, from: number, to: number, point: Point): boolean {
  const range = document.createRange();
  const [start, end] = [editor.view.domAtPos(from, 1), editor.view.domAtPos(to, -1)];
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return [...range.getClientRects()].some((rect) => point.x >= rect.left && point.x <= rect.right);
}

function inNote(editor: Editor, point: Point | undefined): Misspelling | null {
  if (!editor.isEditable) return null;
  const { state, view } = editor;
  const pos = point ? view.posAtCoords({ left: point.x, top: point.y })?.pos : state.selection.head;
  if (pos === undefined) return null;
  const $pos = state.doc.resolve(pos);
  const { parent, parentOffset } = $pos;
  if (!parent.isTextblock) return null;
  // A Citation, or anything else in the line that isn't text, ends a word.
  const text = parent.textBetween(0, parent.content.size, null, (node) =>
    " ".repeat(node.nodeSize),
  );
  return offered(text, parentOffset, (first, last) => {
    const word = text.slice(first, last);
    const from = $pos.start() + first;
    if (point && !onWord(editor, from, from + word.length, point)) return null;
    return {
      correct: (corrected) => correctInNote(editor, word, from, corrected),
      focus: () => focusNow(editor),
    };
  });
}

/** The misspelled word the User right-clicked, or, with no `point`, the one the cursor is in. */
export function misspelledAt(target: EventTarget | null, point?: Point): Misspelling | null {
  if (!(target instanceof HTMLElement) || !target.spellcheck) return null;
  if (isField(target)) return inField(target, point);
  if (!target.isContentEditable) return null;
  const note = target.closest<HTMLElement & { editor?: Editor }>(".ProseMirror");
  return note?.editor ? inNote(note.editor, point) : null;
}
