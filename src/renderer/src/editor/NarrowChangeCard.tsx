/**
 * Narrow-window placement for Change Cards (#3655): anchors the active waiting Change Card inside
 * the text column below/above its words (clear of check marks, foot bar, and Note input), and docks
 * a persisted Applied Change Card above the Note input when no waiting cards are active.
 */
import { autoUpdate } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import {
  drawnNoteAskBox,
  noteFootTop,
  watchDrawnNoteAskBox,
} from "../components/noteAsk/noteAskBox";
import { type ChangeBarBox, footBarPlace, GAP_PX, narrowCardPlace } from "./changeBarPlace";
import type { ChangeCardGroup } from "./changeCards";
import { liveCardOf } from "./changeCardsMargin";
import { holdEndRoom, releaseEndRoom } from "./endRoom";
import { rangeBox, toBox, unionBox } from "./rangeBox";

function paragraphBoxOf(editor: Editor, from: number, to: number): ChangeBarBox | null {
  try {
    const { doc } = editor.state;
    const safeFrom = Math.max(0, Math.min(from, doc.content.size));
    const safeTo = Math.max(safeFrom, Math.min(to, doc.content.size));
    const startIdx = doc.resolve(safeFrom).index(0);
    const endIdx = doc.resolve(Math.max(safeFrom, safeTo - 1)).index(0);
    const children = editor.view.dom.children;
    let box: ChangeBarBox | null = null;
    for (let i = startIdx; i <= endIdx && i < children.length; i++) {
      const rect = children[i]?.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) continue;
      box = box ? unionBox(box, toBox(rect)) : toBox(rect);
    }
    return box;
  } catch {
    return null;
  }
}

function visibleBoxes(
  root: Element,
  selector: string,
  page: ChangeBarBox,
  byClientRects: boolean,
): ChangeBarBox[] {
  const boxes: ChangeBarBox[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const rects = byClientRects ? el.getClientRects() : [el.getBoundingClientRect()];
    for (const rect of rects) {
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.bottom <= page.top || rect.top >= page.bottom) continue;
      boxes.push(toBox(rect));
    }
  }
  return boxes;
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
      const live = liveCardOf(editor, card);
      const box = rangeBox(editor, live.from, live.end);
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
      const footTop = pageOf ? noteFootTop(pageOf) : page.bottom;
      const footCeiling = Math.min(input ? input.top : page.bottom, footTop);
      const expectedFootTop =
        footBar && footCeiling < page.bottom
          ? footCeiling - 8 - footBar.height
          : (footBar?.top ?? page.bottom);
      const bottomLimit = Math.min(
        page.bottom,
        footBar ? Math.min(footBar.top, expectedFootTop) : page.bottom,
        footCeiling,
      );
      const paragraph = paragraphBoxOf(editor, live.from, live.end) ?? box;
      const changedBoxes = [
        box,
        ...visibleBoxes(
          editor.view.dom,
          "[data-proposal-id], .change-was, .change-section",
          pageBox,
          true,
        ),
      ];
      const checkBoxes = pageOf
        ? visibleBoxes(pageOf, '.margin-checks [data-testid="claim-mark"]', pageBox, false)
        : [];
      const compute = (cardSize: { width: number; height: number }) =>
        narrowCardPlace({
          change: box,
          paragraph,
          changedBoxes,
          checkBoxes,
          textColumn: { left: textColumn.left, right: textColumn.right },
          page: pageBox,
          card: cardSize,
          bottomLimit,
        });
      const at = compute(size);
      element.style.maxWidth = `${at.maxWidth}px`;
      let fitted = { width: element.offsetWidth, height: element.offsetHeight };
      let final =
        fitted.width === size.width && fitted.height === size.height ? at : compute(fitted);
      const maxSpan = Math.floor(bottomLimit - pageBox.top - 16);
      const roomLimit =
        final.kind === "above"
          ? Math.min(maxSpan, Math.floor(Math.min(box.top, bottomLimit) - pageBox.top - 12))
          : maxSpan;
      if (roomLimit >= 72 && fitted.height > roomLimit) {
        element.style.maxHeight = `${roomLimit}px`;
        fitted = { width: element.offsetWidth, height: element.offsetHeight };
        final = compute(fitted);
      }
      element.dataset.place = final.kind;
      const inner = element.firstElementChild;
      if (inner instanceof HTMLElement) inner.dataset.place = final.kind;
      const overlapsInput = input !== undefined && final.y + fitted.height > input.top;
      Object.assign(element.style, {
        left: `${final.x}px`,
        top: `${final.y}px`,
        visibility: overlapsInput ? "hidden" : "visible",
        pointerEvents: overlapsInput ? "none" : "",
      });
      // Docked over the change's last lines: room at the Note's end for those lines to scroll up
      // and the card to take its place under the last one.
      if (final.kind === "under" && final.docked && scroller) {
        const floor = input ? input.top : scroller.getBoundingClientRect().bottom;
        holdEndRoom(scroller, floor - final.y + GAP_PX + 1);
      }
    };
    const page = editor.view.dom.closest(".mind-tab-page");
    const scroller = editor.view.dom.closest<HTMLElement>(".mind-scroller");
    const stopFollowing = autoUpdate(editor.view.dom, element, place);
    const stopWatching = page ? watchDrawnNoteAskBox(page, place) : undefined;
    editor.on("update", place);
    return () => {
      stopFollowing();
      stopWatching?.();
      if (scroller) releaseEndRoom(scroller);
      if (!editor.isDestroyed) editor.off("update", place);
    };
  }, [editor, card]);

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
      if (!pageOf) return;
      const page = pageOf.getBoundingClientRect();
      const inputRect = drawnNoteAskBox(pageOf)?.getBoundingClientRect();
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
      const placed = footBarPlace(pageBox, null, inputBox, size, noteFootTop(pageOf));
      element.style.maxWidth = `${placed.maxWidth}px`;
      Object.assign(element.style, {
        left: `${placed.x}px`,
        top: `${placed.y}px`,
        visibility: placed.fits ? "visible" : "hidden",
        pointerEvents: placed.fits ? "" : "none",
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
      data-page-foot=""
      className="change-card-narrow"
      style={{ visibility: "hidden" }}
    >
      {children}
    </div>
  );
}
