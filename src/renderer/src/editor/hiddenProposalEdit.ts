/**
 * ProseMirror editing plugin enforcing zero-width hidden Proposal stretches across `beforeinput`,
 * `keydown`, `handleTextInput`, clipboard cut/paste, IME `compositionstart`, selection clamping,
 * and `filterTransaction`.
 */
import type { Fragment, Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  applyVisibleDelete,
  enterAtHidden,
  HIDDEN_EDIT_META,
  insertVisibleText,
} from "./hiddenProposalActions";
import {
  type DeleteUnit,
  deleteVisibleBetween,
  type HiddenProposalRange,
  inlineIn,
  textblockAt,
  visibleMap,
} from "./hiddenProposalRanges";
import { isLocalEdit } from "./proposalTyping";

const KEY = new PluginKey("hiddenProposalEdit");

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

function fragmentContained(haystack: Fragment, needle: Fragment): boolean {
  if (needle.childCount === 0) return true;
  for (let i = 0; i <= haystack.childCount - needle.childCount; i++) {
    let ok = true;
    for (let j = 0; j < needle.childCount; j++) {
      if (!haystack.child(i + j).eq(needle.child(j))) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function preservedInOutput(
  beforeDoc: ProseMirrorNode,
  afterDoc: ProseMirrorNode,
  h: HiddenProposalRange,
  newStart: number,
  newEnd: number,
): boolean {
  if (newEnd <= newStart) return false;
  const expected = beforeDoc.slice(h.from, h.to).content;
  if (expected.size === 0) return true;
  const from = Math.max(0, Math.min(newStart, afterDoc.content.size));
  const to = Math.max(from, Math.min(newEnd, afterDoc.content.size));
  let found = false;
  afterDoc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (h.kind === "inline") {
      if (!node.isTextblock) return true;
      if (fragmentContained(node.content, expected)) found = true;
      return false;
    }
    if (fragmentContained(node.content, expected)) {
      found = true;
      return false;
    }
    return true;
  });
  return found || fragmentContained(afterDoc.content, expected);
}

function touchesHiddenStep(tr: Transaction, hidden: readonly HiddenProposalRange[]): boolean {
  let current: HiddenProposalRange[] = [...hidden];
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    const beforeDoc = tr.docs[i];
    const afterDoc = tr.docs[i + 1] ?? tr.doc;
    if (!step || !beforeDoc) continue;
    const map = step.getMap();
    let hit = false;
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (hit || oldEnd <= oldStart) return;
      for (const h of current) {
        if (oldStart >= h.to || oldEnd <= h.from) continue;
        if (preservedInOutput(beforeDoc, afterDoc, h, newStart, newEnd)) continue;
        if (h.kind === "block") {
          const wholeMulti =
            oldStart <= h.from + 1 && oldEnd >= h.to - 1 && (oldStart < h.from || oldEnd > h.to);
          if (!wholeMulti) {
            hit = true;
            return;
          }
          continue;
        }
        const $h = beforeDoc.resolve(h.from);
        const wholeMulti =
          $h.depth > 0 &&
          oldStart <= $h.start() &&
          oldEnd >= $h.end() &&
          (oldStart < $h.before() || oldEnd > $h.after());
        if (!wholeMulti) {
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

function pasteIntoVisibleSelection(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  slice: Slice,
): boolean {
  const { state } = view;
  const { selection, doc } = state;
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
  const tr = state.tr;
  deleteVisibleBetween(tr, selection.from, selection.to, inline);
  const insertPos =
    inline.find((h) => h.from <= selection.from && h.to > selection.from)?.to ?? selection.from;
  const at = tr.mapping.map(insertPos);
  tr.setSelection(TextSelection.create(tr.doc, at));
  tr.replaceSelection(slice).setMeta(HIDDEN_EDIT_META, true);
  view.dispatch(tr.scrollIntoView());
  return true;
}

function cutVisibleSelection(
  view: EditorView,
  hidden: readonly HiddenProposalRange[],
  event: ClipboardEvent,
): boolean {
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
  const map = visibleMap(cur, inline);
  const copied = map.text.slice(map.indexAt(selection.from), map.indexAt(selection.to));
  event.clipboardData?.setData("text/plain", copied);
  applyVisibleDelete(view, hidden, -1, "char");
  event.preventDefault();
  return true;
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
    appendTransaction(_trs, _before, state) {
      const { selection } = state;
      if (!(selection instanceof TextSelection) || !selection.empty) return null;
      const hit = getHidden(state).find(
        (h) => h.kind === "inline" && selection.from > h.from && selection.from < h.to,
      );
      return hit
        ? state.tr
            .setSelection(TextSelection.create(state.doc, hit.to))
            .setMeta("addToHistory", false)
        : null;
    },
    props: {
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
          const unit: DeleteUnit = event.metaKey
            ? "line"
            : event.altKey || event.ctrlKey
              ? "word"
              : "char";
          if (!applyVisibleDelete(view, hidden, dir, unit)) return false;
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
        cut(view, event) {
          const hidden = getHidden(view.state);
          return hidden.length > 0 && cutVisibleSelection(view, hidden, event);
        },
        beforeinput(view, event) {
          if (view.composing) return false;
          const hidden = getHidden(view.state);
          if (hidden.length === 0) return false;
          const spec = INPUT_DELETES[event.inputType];
          if (spec) {
            if (!applyVisibleDelete(view, hidden, spec[0], spec[1])) return false;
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
