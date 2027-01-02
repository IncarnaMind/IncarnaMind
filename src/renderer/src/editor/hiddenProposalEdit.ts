/**
 * ProseMirror editing plugins enforcing zero-width hidden Proposal stretches across `beforeinput`
 * (using `getTargetRanges()`), `keydown`, `handleTextInput`, clipboard copy/cut/paste, IME
 * `compositionstart`, direction-aware selection clamping, and `filterTransaction`.
 */
import { isMacOS } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { syncDomSelection } from "./domObserver";
import {
  applyVisibleDelete,
  enterAtHidden,
  HIDDEN_EDIT_META,
  insertVisibleText,
  pasteIntoVisibleSelection,
} from "./hiddenProposalActions";
import {
  applyTargetRangeDelete,
  readTargetRange,
  visibleDeleteKeyDir,
} from "./hiddenProposalBeforeInput";
import { clampHiddenSelection } from "./hiddenProposalClamp";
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
function isHiddenDomNode(node: Node, root: HTMLElement): boolean {
  let el = node instanceof HTMLElement ? node : node.parentElement;
  while (el && el !== root) {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (el.hidden || style?.display === "none" || style?.visibility === "hidden") return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * ProseMirror's `domFromPos(pos, -1)` places a collapsed caret right after a hidden `<del>`
 * inside that `display: none` element. Move the page caret to the visible right side of the same
 * document position so the caret stays visible and typing does not target the hidden original.
 */
function revealCaretPastHidden(view: EditorView, hidden: readonly HiddenProposalRange[]): void {
  if (view.isDestroyed || view.composing || hidden.length === 0) return;
  const { selection } = view.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return;
  if (!hidden.some((h) => h.kind === "inline" && h.to === selection.from)) return;
  const domSel = view.dom.ownerDocument.getSelection();
  if (!domSel?.isCollapsed || !domSel.anchorNode || !view.dom.contains(domSel.anchorNode)) return;
  if (!isHiddenDomNode(domSel.anchorNode, view.dom)) return;
  const right = view.domAtPos(selection.from, 1);
  if (isHiddenDomNode(right.node, view.dom)) return;
  syncDomSelection(view, right.node, right.offset);
}

export function hiddenProposalEditPlugin(
  getHidden: (state: EditorState) => readonly HiddenProposalRange[],
  isRendered: () => boolean,
): Plugin {
  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  const clearFocusTimer = () => {
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
  };
  return new Plugin({
    key: KEY,
    view() {
      return {
        update(view) {
          revealCaretPastHidden(view, getHidden(view.state));
        },
        destroy() {
          clearFocusTimer();
        },
      };
    },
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
        const dir = visibleDeleteKeyDir(view.state, hidden, event, isMacOS());
        if (dir !== null) {
          if (!applyVisibleDelete(view, hidden, dir, "char", undefined, isRendered())) return false;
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
            if (!applyTargetRangeDelete(view, hidden, target, spec[0], spec[1], isRendered()))
              return false;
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
        focus(view) {
          const reveal = () => revealCaretPastHidden(view, getHidden(view.state));
          reveal();
          clearFocusTimer();
          focusTimer = setTimeout(() => {
            focusTimer = null;
            reveal();
          }, 25);
          return false;
        },
      },
    },
  });
}
