/**
 * ProseMirror editing plugin enforcing zero-width hidden Proposal stretches across `beforeinput`,
 * `keydown`, `handleTextInput`, IME `compositionstart`, selection clamping, and `filterTransaction`.
 */
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  applyVisibleDelete,
  enterAtHidden,
  HIDDEN_EDIT_META,
  insertVisibleText,
} from "./hiddenProposalActions";
import type { DeleteUnit, HiddenProposalRange } from "./hiddenProposalRanges";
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

function touchesHiddenStep(tr: Transaction, hidden: readonly HiddenProposalRange[]): boolean {
  const beforeDoc = tr.docs[0];
  if (!beforeDoc) return false;
  for (const step of tr.steps) {
    let hit = false;
    step.getMap().forEach((oldStart, oldEnd) => {
      if (hit || oldEnd <= oldStart) return;
      for (const h of hidden) {
        if (oldStart >= h.to || oldEnd <= h.from) continue;
        if (h.kind === "block") {
          if (!(oldStart < h.from && oldEnd > h.to)) {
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
  }
  return false;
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
