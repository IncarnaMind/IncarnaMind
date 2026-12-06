/**
 * Narrow-window placement for Change Cards (#3655): anchors the active waiting Change Card inside
 * the text column below/above its words (clear of check marks, foot bar, and Note input), and docks
 * a persisted Applied Change Card above the Note input when no waiting cards are active.
 */
import { autoUpdate } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { drawnNoteAskBox, watchDrawnNoteAskBox } from "../components/noteAsk/noteAskBox";
import { type ChangeBarBox, changeBarPlace, footBarPlace } from "./changeBarPlace";
import type { ChangeCardGroup } from "./changeCards";

function rangeBox(editor: Editor, from: number, to: number): ChangeBarBox | null {
  try {
    const start = editor.view.domAtPos(from);
    const end = editor.view.domAtPos(to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    let box: ChangeBarBox | null = null;
    for (const rect of range.getClientRects()) {
      if (rect.width < 1 || rect.height < 1) continue;
      box = box
        ? {
            left: Math.min(box.left, rect.left),
            top: Math.min(box.top, rect.top),
            right: Math.max(box.right, rect.right),
            bottom: Math.max(box.bottom, rect.bottom),
          }
        : { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    }
    return box;
  } catch {
    return null;
  }
}

export function NarrowAnchoredCard({
  editor,
  card,
  children,
}: {
  editor: Editor;
  card: ChangeCardGroup;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || editor.isDestroyed) return;
    const place = () => {
      if (editor.isDestroyed) return;
      const box = rangeBox(editor, card.from, card.end);
      const pageOf = editor.view.dom.closest(".mind-tab-page");
      const page = pageOf?.getBoundingClientRect();
      if (!box || !page) return;
      const topBar = editor.view.dom
        .closest(".mind-editor-frame")
        ?.querySelector(".proposals-bar")
        ?.getBoundingClientRect();
      const footBar = pageOf?.querySelector(".changes-foot-bar")?.getBoundingClientRect();
      const input = pageOf ? drawnNoteAskBox(pageOf)?.getBoundingClientRect() : undefined;
      const textColumn =
        editor.view.dom.closest(".mind-measure")?.getBoundingClientRect() ??
        editor.view.dom.getBoundingClientRect();
      element.style.maxWidth = "";
      element.style.maxHeight = "";
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const pageBox: ChangeBarBox = {
        left: page.left,
        top: Math.max(page.top, topBar?.bottom ?? page.top),
        right: page.right,
        bottom: page.bottom,
      };
      const expectedFootTop =
        footBar && input ? input.top - 8 - footBar.height : (footBar?.top ?? page.bottom);
      const bottomLimit = Math.min(
        page.bottom,
        footBar ? Math.min(footBar.top, expectedFootTop) : page.bottom,
        input ? input.top : page.bottom,
      );
      const limits = {
        bottom: bottomLimit,
        textColumnLeft: textColumn.left,
        preferInline: true,
      };
      const at = changeBarPlace(box, box.right, textColumn.right, pageBox, size, 26, limits);
      element.style.maxWidth = `${at.maxWidth}px`;
      let fitted = { width: element.offsetWidth, height: element.offsetHeight };
      let final =
        fitted.width === size.width && fitted.height === size.height
          ? at
          : changeBarPlace(box, box.right, textColumn.right, pageBox, fitted, 26, limits);
      if (final.kind === "above") {
        const roomAbove = Math.floor(Math.min(box.top, bottomLimit) - pageBox.top - 12);
        if (roomAbove >= 72 && fitted.height > roomAbove) {
          element.style.maxHeight = `${roomAbove}px`;
          fitted = { width: element.offsetWidth, height: element.offsetHeight };
          final = changeBarPlace(box, box.right, textColumn.right, pageBox, fitted, 26, limits);
        }
      }
      element.dataset.place = final.kind;
      const inner = element.firstElementChild;
      if (inner instanceof HTMLElement) inner.dataset.place = final.kind;
      Object.assign(element.style, {
        left: `${final.x}px`,
        top: `${final.y}px`,
        visibility: "visible",
      });
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    return () => {
      stopFollowing();
      stopWatching?.();
    };
  }, [editor, card.from, card.end]);

  return (
    <div
      ref={ref}
      data-testid="change-card"
      className="change-card-narrow"
      style={{ visibility: "hidden" }}
    >
      {children}
    </div>
  );
}

export function NarrowAppliedDock({ editor, children }: { editor: Editor; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || editor.isDestroyed) return;
    const place = () => {
      if (editor.isDestroyed) return;
      const pageOf = editor.view.dom.closest(".mind-tab-page");
      const page = pageOf?.getBoundingClientRect();
      if (!page) return;
      const inputRect = pageOf ? drawnNoteAskBox(pageOf)?.getBoundingClientRect() : undefined;
      const inputBox: ChangeBarBox | null = inputRect
        ? {
            left: inputRect.left,
            top: inputRect.top,
            right: inputRect.right,
            bottom: inputRect.bottom,
          }
        : null;
      const pageBox: ChangeBarBox = {
        left: page.left,
        top: page.top,
        right: page.right,
        bottom: page.bottom,
      };
      element.style.maxWidth = "";
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const placed = footBarPlace(pageBox, inputBox, size, page.bottom);
      element.style.maxWidth = `${placed.maxWidth}px`;
      Object.assign(element.style, {
        left: `${placed.x}px`,
        top: `${placed.y}px`,
        visibility: "visible",
      });
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    return () => {
      stopFollowing();
      stopWatching?.();
    };
  }, [editor]);

  return (
    <div
      ref={ref}
      data-testid="applied-change-narrow"
      className="change-card-narrow"
      style={{ visibility: "hidden" }}
    >
      {children}
    </div>
  );
}
