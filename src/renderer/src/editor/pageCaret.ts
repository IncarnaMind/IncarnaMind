import { Extension, isMacOS } from "@tiptap/core";
import { AllSelection, NodeSelection, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { flushDomObserver } from "./domObserver";

const PROSEMIRROR_FOCUS_CHECK_MS = 20;

/**
 * Chromium can deliver a key before selectionchange after a click (#3414) or a native caret
 * move. Read the visible caret before commands such as opening a link or splitting a paragraph.
 */
export function caretFromPage(view: EditorView, reveal = false): boolean {
  const { selection } = view.state;
  if (view.composing || !(selection instanceof TextSelection || selection instanceof AllSelection))
    return false;
  const shown = view.dom.ownerDocument.getSelection();
  const node = shown?.focusNode;
  if (!shown?.isCollapsed || !node || !view.dom.contains(node) || !view.hasFocus()) return false;
  let at: number;
  try {
    at = view.posAtDOM(node, shown.focusOffset);
  } catch {
    return false;
  }
  if (at < 0 || at > view.state.doc.content.size) return false;
  if (selection.empty && selection.from === at) return true;
  const tr = view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at)));
  view.dispatch(reveal ? tr.scrollIntoView() : tr);
  return true;
}

function documentEdge(
  selection: EditorView["state"]["selection"],
  event: KeyboardEvent,
): "start" | "end" | null {
  if (event.shiftKey || event.altKey) return null;
  if (!selection.empty || selection instanceof NodeSelection) return null;
  const mac = isMacOS();
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return null;
  if (event.key === (mac ? "ArrowUp" : "Home")) return "start";
  if (event.key === (mac ? "ArrowDown" : "End")) return "end";
  return null;
}

/**
 * Picks the document-edge caret without selecting a non-text Block (`picture`, `chart`,
 * `blockMath`, `horizontalRule`, `tableOfContents`, `wordBlock`): if the edge Block holds text
 * (including a table cell, list, quote or code block) land inside it; otherwise place a gap cursor
 * outside it when valid, or fall back to the nearest text and never return a `NodeSelection`
 * (#4838).
 */
function documentEdgeTarget(view: EditorView, edge: "start" | "end"): Selection | null {
  const { doc } = view.state;
  const atEnd = edge === "end";
  const dir = atEnd ? -1 : 1;
  const $edge = doc.resolve(atEnd ? doc.content.size : 0);
  const edgeIndex = atEnd ? doc.childCount - 1 : 0;
  const text = Selection.findFrom($edge, dir, true);
  if (text && text.$from.index(0) === edgeIndex) return text;
  const gap = view.someProp("createSelectionBetween", (create) => create(view, $edge, $edge));
  if (gap && !(gap instanceof NodeSelection)) return gap;
  return text;
}

/**
 * Moves directly through ProseMirror rather than `Selection.modify(documentboundary)` + `posAtDOM`,
 * because Chromium lands on `.tableWrapper` after a trailing table where `posAtDOM` returns the
 * table's start (#4838).
 */
function moveToDocumentEdge(view: EditorView, edge: "start" | "end"): boolean {
  if (view.composing || !view.hasFocus()) return false;
  const target = documentEdgeTarget(view, edge);
  if (target && !target.eq(view.state.selection)) {
    view.dispatch(view.state.tr.setSelection(target).scrollIntoView());
  }
  return true;
}

function movement(
  selection: EditorView["state"]["selection"],
  event: KeyboardEvent,
): readonly [direction: string, granularity: string] | null {
  if (event.shiftKey || event.altKey) return null;
  if (selection instanceof AllSelection && !event.ctrlKey && !event.metaKey) {
    if (event.key === "ArrowLeft") return ["left", "character"];
    if (event.key === "ArrowRight") return ["right", "character"];
  }
  return null;
}

function moveOnKey(view: EditorView, event: KeyboardEvent): boolean {
  if (view.composing) return false;
  const move = movement(view.state.selection, event);
  if (!move || !view.hasFocus()) return false;
  const shown = view.dom.ownerDocument.getSelection();
  if (
    !shown ||
    shown.isCollapsed !== view.state.selection.empty ||
    !view.dom.contains(shown.anchorNode) ||
    !view.dom.contains(shown.focusNode) ||
    typeof shown.modify !== "function"
  )
    return false;
  // A focus redraw can restore the old selection before Chromium reports the native key's move.
  shown.modify("move", ...move);
  return shown.isCollapsed;
}

/**
 * Has ProseMirror read the page once the key's own move is done. Chromium runs a user-blocking
 * task before a timer that is already due, such as ProseMirror's focus check.
 */
function readPageAfterKey(view: EditorView): void {
  if (typeof scheduler === "undefined") return;
  void scheduler.postTask(
    () => {
      if (!view.isDestroyed) flushDomObserver(view);
    },
    { priority: "user-blocking" },
  );
}

export const PageCaret = Extension.create({
  name: "pageCaret",
  // Before every other key handler of the editor, and the window's shortcuts after it.
  priority: 10000,

  addProseMirrorPlugins() {
    let focusCheckDue = false;
    let pointerLeftNode = false;
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    let focusToken = 0;
    const cancelClear = () => {
      focusToken++;
      if (clearTimer !== null) {
        clearTimeout(clearTimer);
        clearTimer = null;
      }
    };
    return [
      new Plugin({
        view() {
          return {
            destroy() {
              cancelClear();
              focusCheckDue = false;
              pointerLeftNode = false;
            },
          };
        },
        props: {
          handleDOMEvents: {
            focus() {
              // ProseMirror puts its own selection back 20 ms after the focus where the page's
              // differs, and a busy Chromium reports a key's or click's move only after that check:
              // Shift+ArrowLeft or clicking into a Find match right after focus returns was undone (#1741).
              // Start the clearing timer in a microtask so it runs after ProseMirror sets its own
              // 20 ms timer, even when an earlier plugin's focus dispatch takes more than 1 ms.
              cancelClear();
              const token = focusToken;
              focusCheckDue = true;
              queueMicrotask(() => {
                if (token !== focusToken) return;
                clearTimer = setTimeout(() => {
                  clearTimer = null;
                  focusCheckDue = false;
                }, PROSEMIRROR_FOCUS_CHECK_MS + 1);
              });
              return false;
            },
            mouseup(view, event) {
              if (view.state.selection instanceof NodeSelection) {
                const selected = view.nodeDOM(view.state.selection.from);
                const target = event.target as Node | null;
                if (!selected || !target || !selected.contains(target)) {
                  pointerLeftNode = true;
                }
              }
              if (focusCheckDue) readPageAfterKey(view);
              return false;
            },
          },
          handleKeyDown(view, event) {
            if (event.isComposing) return false;
            if (pointerLeftNode) {
              pointerLeftNode = false;
              if (view.state.selection instanceof NodeSelection) flushDomObserver(view);
            }
            if (focusCheckDue) readPageAfterKey(view);
            const edge = documentEdge(view.state.selection, event);
            if (edge) return moveToDocumentEdge(view, edge);
            const moved = moveOnKey(view, event);
            return caretFromPage(view, moved) && moved;
          },
        },
      }),
    ];
  },
});
