/**
 * Shared layout state and margin-room measurement for Change Cards (#3655).
 * Mirrors `CommentLayer`'s right-margin geometry (64px past the measure, 256px wide) so Change
 * Cards sit clear of `.margin-checks` and shift `.mind-measure` left only as far as needed.
 */
import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import { MIND_SETTINGS_FIELD } from "../../../core/api";
import {
  type AppliedChangeRecord,
  appliedChangeRecordOf,
} from "../../../shared/appliedChangeRecord";
import { move } from "../motion";

const CARD_GAP = 64;
const CARD_WIDTH = 256;
const CARD_EDGE = 12;
const CARD_MOST_SHIFT = 256;
const LEFT_EDGE = 40;

export interface ChangeCardsLayoutInfo {
  beside: boolean;
  waitingCardCount: number;
  hasApplied: boolean;
}

export const useChangeCardsLayout = create<{
  byMind: Readonly<Record<string, ChangeCardsLayoutInfo>>;
}>(() => ({ byMind: {} }));

export function setChangeCardsLayoutInfo(mindId: string, info: ChangeCardsLayoutInfo | null): void {
  useChangeCardsLayout.setState((state) => {
    const prev = state.byMind[mindId];
    if (
      info &&
      prev &&
      prev.beside === info.beside &&
      prev.waitingCardCount === info.waitingCardCount &&
      prev.hasApplied === info.hasApplied
    ) {
      return state;
    }
    const next = { ...state.byMind };
    if (info === null) delete next[mindId];
    else next[mindId] = info;
    return { byMind: next };
  });
}

/** Reactive read of `MIND_SETTINGS_FIELD.appliedChange` for `doc`. */
export function useAppliedChangeRecord(doc: Y.Doc): AppliedChangeRecord | null {
  const [record, setRecord] = useState<AppliedChangeRecord | null>(() =>
    appliedChangeRecordOf(doc),
  );
  useEffect(() => {
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    const read = () => setRecord(appliedChangeRecordOf(doc));
    read();
    settings.observe(read);
    return () => settings.unobserve(read);
  }, [doc]);
  return record;
}

/**
 * Where `element` stands in the page's layout, untouched by a spring's transform on it or an
 * ancestor: measured from the moving box, the text's own glide reads as more shortage (#4291).
 */
function laidOut(element: HTMLElement): { left: number; right: number } {
  let left = element.offsetLeft;
  for (let at = element.offsetParent; at instanceof HTMLElement; at = at.offsetParent) {
    left += at.offsetLeft + at.clientLeft;
  }
  return { left, right: left + element.offsetWidth };
}

/**
 * Measures whether the Note column has room for margin Change Cards clear of `.margin-checks`.
 * `glide`: the room comes for a card that arrived with none kept, so the text springs there once
 * (#4291); the first measure, a resize and a room kept are placed at once.
 */
export function useRoomBeside(editor: Editor, wanted: boolean, glide = false): boolean {
  const [room, setRoom] = useState(false);
  const glides = useRef(glide);
  glides.current = glide;
  const ran = useRef(false);
  useLayoutEffect(() => {
    const column = editor.view.dom.closest<HTMLElement>(".mind-column");
    const frame = editor.view.dom.closest<HTMLElement>(".mind-editor-frame");
    if (!column || !frame) return;
    const shifted = column.closest<HTMLElement>(".mind-tab-page") ?? column;
    const reset = () => {
      shifted.style.setProperty("--change-card-shift", "0px");
      delete frame.dataset.marginCards;
    };
    const after = ran.current;
    ran.current = true;
    if (!wanted) {
      reset();
      setRoom(false);
      return reset;
    }
    const needed = CARD_GAP + CARD_WIDTH + CARD_EDGE;
    const measure = (springs: boolean) => {
      const cardShift =
        Number.parseFloat(shifted.style.getPropertyValue("--change-card-shift") || "0") || 0;
      const commentShift =
        Number.parseFloat(shifted.style.getPropertyValue("--comment-shift") || "0") || 0;
      const applied = Math.max(cardShift, commentShift);
      const columnBox = laidOut(column);
      const frameBox = laidOut(frame);
      const natural = columnBox.right - frameBox.right - applied;
      const leftRoom = Math.max(0, frameBox.left - columnBox.left + applied - LEFT_EDGE);
      const shift = Math.max(0, Math.min(CARD_MOST_SHIFT, leftRoom, needed - natural));
      const fits = natural + shift >= needed - 0.5;
      const movers = springs ? [...shifted.querySelectorAll<HTMLElement>(".mind-measure")] : [];
      const from = movers.map((each) => each.getBoundingClientRect());
      shifted.style.setProperty("--change-card-shift", `${fits ? shift : 0}px`);
      movers.forEach((each, at) => {
        const was = from[at];
        if (was) move(each, was, each.getBoundingClientRect(), { spring: "smooth" });
      });
      if (fits) frame.dataset.marginCards = "true";
      else delete frame.dataset.marginCards;
      setRoom(fits);
    };
    measure(after && glides.current);
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(column);
    observer.observe(frame);
    return () => {
      observer.disconnect();
      reset();
    };
  }, [editor, wanted]);
  return room;
}
