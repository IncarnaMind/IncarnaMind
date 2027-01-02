/**
 * ProseMirror editing plugins enforcing zero-width hidden Proposal stretches across `beforeinput`
 * (using `getTargetRanges()`), `keydown`, `handleTextInput`, clipboard copy/cut/paste, IME
 * `compositionstart`, direction-aware selection clamping, and `filterTransaction`.
 */
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  applyTargetRangeDelete,
  applyVisibleDelete,
  enterAtHidden,
  HIDDEN_EDIT_META,
  insertVisibleText,
  pasteIntoVisibleSelection,
} from "./hiddenProposalActions";
import { moveVisibleSelection } from "./hiddenProposalDrag";
import {
  type DeleteUnit,
  type HiddenProposalRange,
  inlineIn,
  textblockAt,
} from "./hiddenProposalRanges";
import { isLocalEdit } from "./proposalTyping";

const KEY = new PluginKey("hiddenProposalEdit");
const CUT_KEY = new PluginKey("hiddenProposalCut");

const INPUT_DELETES: Readonly<Record<string, readonly [-1 | 1, DeleteUnit]>> = {
  deleteContentBackward: [-1, "char"],
  deleteContent: [-1, "char"],
  deleteByCut: [-1, "char"],
  deleteByDrag: [-1, "char"],
  deleteContentForward: [1, "char"],
  deleteWordBackward: [-1, "word"],
  deleteWordForward: [1, "word"],
  deleteSoftLineBackward: [-1, "line"],
  deleteHardLineBackward: [-1, "line"],
  deleteSoftLineForward: [1, "line"],
  deleteHardLineForward: [1, "line"],
};

function readTargetRange(view: EditorView, event: InputEvent): { from: number; to: number } | null {
  const range = event.getTargetRanges?.()[0];
  if (!range) return null;
  try {
    const a = view.posAtDOM(range.startContainer, range.startOffset);
    const b = view.posAtDOM(range.endContainer, range.endOffset);
    return { from: Math.min(a, b), to: Math.max(a, b) };
  } catch {
    return null;
  }
}

function touchesHiddenStep(tr: Transaction, hidden: readonly HiddenProposalRange[]): boolean {
  let current: HiddenProposalRange[] = [...hidden];
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    const beforeDoc = tr.docs[i];
    if (!step || !beforeDoc) continue;
    const map = step.getMap();
    let hit = false;
    map.forEach((oldStart, oldEnd) => {
      if (hit || oldEnd <= oldStart) return;
      for (const h of current) {
        if (oldStart >= h.to || oldEnd <= h.from) continue;
        if (h.kind === "block") {
          const wholeBlock =
            (oldStart <= h.from && oldEnd >= h.to) ||
            (oldStart <= h.from + 1 && oldEnd >= h.to - 1 && (oldStart < h.from || oldEnd > h.to));
          if (!wholeBlock) {
            hit = true;
            return;
          }
          continue;
        }
        const $h = beforeDoc.resolve(h.from);
        const wholeTextblock =
          $h.depth > 0 &&
          ((oldStart <= $h.before() && oldEnd >= $h.after()) ||
            (oldStart <= $h.start() &&
              oldEnd >= $h.end() &&
              (oldStart < $h.before() || oldEnd > $h.after())));
        if (!wholeTextblock) {
          hit = true;
          return;
        }
      }
    });
    if (hit) return true;
    current = current
      .map((h) => ({ from: map.map(h.from, 1), to: map.map(h.to, -1), kind: h.kind }))
      .filter((h) => h.to > h.from);
  }
  return false;
}

function clampHiddenSelection(
  before: EditorState,
  state: EditorState,
  hidden: readonly HiddenProposalRange[],
  isUndoRedo = false,
): Transaction | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) return null;
  if (!selection.empty && !isUndoRedo) return null;
  const movingLeft =
    !isUndoRedo && before.selection.empty && before.selection.from > selection.from;
  const inlineHit = hidden.find((h) => {
    if (h.kind !== "inline") return false;
    if (selection.from > h.from && selection.from < h.to) return true;
    if (selection.from !== h.from) return false;
    const cur = textblockAt(doc, h.from);
    return cur !== null && h.from === cur.start;
  });
  if (inlineHit) {
    if (movingLeft) {
      const cur = textblockAt(doc, inlineHit.from);
      if (cur && inlineHit.from === cur.start) {
        const prev = Selection.findFrom(doc.resolve(cur.pos), -1, true);
        if (prev) return state.tr.setSelection(prev).setMeta("addToHistory", false);
      } else {
        return state.tr
          .setSelection(TextSelection.create(doc, inlineHit.from))
          .setMeta("addToHistory", false);
      }
    }
    return state.tr
      .setSelection(TextSelection.create(doc, inlineHit.to))
      .setMeta("addToHistory", false);
  }
  const blockHit = hidden.find(
    (h) =>
      h.kind === "block" &&
      (selection.empty
        ? selection.from >= h.from && selection.from <= h.to
        : selection.from < h.to && selection.to > h.from),
  );
  if (!blockHit) return null;
  const scan = (start: number, dir: -1 | 1): Selection | null => {
    let at = start;
    while (at >= 0 && at <= doc.content.size) {
      const found = Selection.findFrom(doc.resolve(at), dir, true);
      if (!found) return null;
      const hit = hidden.find(
        (h) => h.kind === "block" && found.from >= h.from && found.from <= h.to,
      );
      if (!hit) return found;
      const nextAt = dir === -1 ? hit.from : hit.to;
      if (nextAt === at) return null;
      at = nextAt;
    }
    return null;
  };
  const next = movingLeft
    ? (scan(blockHit.from, -1) ?? scan(blockHit.to, 1))
    : (scan(blockHit.to, 1) ?? scan(blockHit.from, -1));
  return next ? state.tr.setSelection(next).setMeta("addToHistory", false) : null;
}

/**
 * Runs after `CopyCitations` (priority 102) and before `NoteClipboard` (priority 1) so Cut puts
 * the exact same serialized HTML, formatting, Citations, and plain text on the clipboard as Copy,
 * then deletes only visible words.
 */
export function cutVisibleSelectionPlugin(
  getHidden: (state: EditorState) => readonly HiddenProposalRange[],
): Plugin {
  return new Plugin({
    key: CUT_KEY,
    props: {
      handleDOMEvents: {
        cut(view, event) {
          const hidden = getHidden(view.state);
          if (hidden.length === 0) return false;
          const { selection, doc } = view.state;
          if (
            !(selection instanceof TextSelection) ||
            selection.empty ||
            !selection.$from.sameParent(selection.$to)
          ) {
            return false;
          }
          const cur = textblockAt(doc, selection.from);
          if (!cur) return false;
          const inline = inlineIn(hidden, cur.start, cur.end);
          if (!inline.some((h) => h.from < selection.to && h.to > selection.from)) return false;
          const data = event.clipboardData;
          const { dom, text } = view.serializeForClipboard(selection.content());
          if (data) {
            event.preventDefault();
            data.clearData();
            data.setData("text/html", dom.innerHTML);
            data.setData("text/plain", text);
          }
          applyVisibleDelete(view, hidden, -1, "char", "cut");
          return true;
        },
      },
    },
  });
}

/** Plugin enforcing zero-width hidden Proposal editing across `beforeinput`, `keydown`, and IME. */
export function hiddenProposalEditPlugin(
  getHidden: (state: EditorState) => readonly HiddenProposalRange[],
): Plugin {
  return new Plugin({
    key: KEY,
    filterTransaction(tr, state) {
      if (
        !isLocalEdit(tr) ||
        tr.getMeta(HIDDEN_EDIT_META) ||
        tr.getMeta(ySyncPluginKey) !== undefined
      ) {
        return true;
      }
      const hidden = getHidden(state);
      return hidden.length === 0 || !touchesHiddenStep(tr, hidden);
    },
    appendTransaction(trs, before, state) {
      const hidden = getHidden(state);
      if (hidden.length === 0) return null;
      const isUndoRedo = trs.some((tr) => tr.getMeta(ySyncPluginKey)?.isUndoRedoOperation === true);
      return clampHiddenSelection(before, state, hidden, isUndoRedo);
    },
    props: {
      handleDrop(view, event, slice, moved) {
        if (!moved) return false;
        const hidden = getHidden(view.state);
        return hidden.length > 0 && moveVisibleSelection(view, event, slice, hidden);
      },
      handleTextInput(view, from, to, text) {
        const hidden = getHidden(view.state);
        return hidden.length > 0 && insertVisibleText(view, hidden, text, from, to);
      },
      handlePaste(view, _event, slice) {
        const hidden = getHidden(view.state);
        return hidden.length > 0 && pasteIntoVisibleSelection(view, hidden, slice);
      },
      handleKeyDown(view, event) {
        if (event.isComposing || event.keyCode === 229) return false;
        const hidden = getHidden(view.state);
        if (hidden.length === 0) return false;
        if (
          event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "h"
        ) {
          if (!applyVisibleDelete(view, hidden, -1, "char")) return false;
          event.preventDefault();
          return true;
        }
        if (event.key === "Backspace" || event.key === "Delete") {
          const dir: -1 | 1 = event.key === "Backspace" ? -1 : 1;
          const modified = event.altKey || event.ctrlKey || event.metaKey;
          // Collapsed word/line deletes fall through to beforeinput for getTargetRanges();
          // nonempty overlapping selections run here before Tiptap's Mod-Backspace keymap.
          if (modified && view.state.selection.empty) return false;
          if (!applyVisibleDelete(view, hidden, dir, "char")) return false;
          event.preventDefault();
          return true;
        }
        if (
          event.key === "Enter" &&
          !event.shiftKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          if (!enterAtHidden(view, hidden)) return false;
          event.preventDefault();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        beforeinput(view, event) {
          if (view.composing) return false;
          const hidden = getHidden(view.state);
          if (hidden.length === 0) return false;
          const spec = INPUT_DELETES[event.inputType];
          if (spec) {
            const target = readTargetRange(view, event);
            if (!applyTargetRangeDelete(view, hidden, target, spec[0], spec[1])) return false;
            event.preventDefault();
            return true;
          }
          if (event.inputType === "insertParagraph") {
            if (!enterAtHidden(view, hidden)) return false;
            event.preventDefault();
            return true;
          }
          if (event.inputType === "insertText" || event.inputType === "insertReplacementText") {
            if (!insertVisibleText(view, hidden, event.data ?? "")) return false;
            event.preventDefault();
            return true;
          }
          return false;
        },
        compositionstart(view) {
          const hidden = getHidden(view.state);
          if (hidden.length > 0) insertVisibleText(view, hidden, "");
          return false;
        },
      },
    },
  });
}
