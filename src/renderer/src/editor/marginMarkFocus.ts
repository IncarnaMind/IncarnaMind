import { type RefObject, useLayoutEffect, useRef } from "react";
import { focusQuietly } from "./quietFocus";

export interface FocusedMarginMark {
  key: string;
  blockId: string | null;
}

export interface LiveMarginMark {
  key: string;
  blockId: string | null;
}

/**
 * When a focused check mark unmounts because a running check replaced its id or cleared it,
 * keeps keyboard focus from dropping to `document.body`: prefers a replacement mark on the
 * same block, else returns focus to the Note's editor.
 */
export function recoverMarginMarkFocus(
  layer: HTMLElement | null,
  focused: FocusedMarginMark | null,
  live: readonly LiveMarginMark[],
  returnToNote: () => void,
): FocusedMarginMark | null {
  if (!focused) return null;
  if (live.some((mark) => mark.key === focused.key)) return focused;
  if (typeof document === "undefined" || document.activeElement !== document.body) return null;
  if (focused.blockId && layer) {
    const replacement = live.find((mark) => mark.blockId === focused.blockId);
    if (replacement) {
      const button = layer.querySelector<HTMLButtonElement>(
        `button[data-mark-key="${CSS.escape(replacement.key)}"]`,
      );
      if (button) {
        focusQuietly(button);
        return replacement;
      }
    }
  }
  returnToNote();
  return null;
}

export function useMarginMarkFocus(
  layer: RefObject<HTMLDivElement | null>,
  marks: readonly { key: string; claim: { place?: { blockId?: string | null } | null } | null }[],
  returnToNote: () => void,
) {
  const focused = useRef<FocusedMarginMark | null>(null);
  useLayoutEffect(() => {
    const live = marks.flatMap((mark) =>
      mark.claim
        ? [{ key: mark.key.slice("claim:".length), blockId: mark.claim.place?.blockId ?? null }]
        : [],
    );
    focused.current = recoverMarginMarkFocus(layer.current, focused.current, live, returnToNote);
  }, [layer, marks, returnToNote]);
  return {
    noteFocus: (key: string, blockId: string | null) => {
      focused.current = { key, blockId };
    },
    noteBlur: (key: string, relatedTarget: EventTarget | null) => {
      if (relatedTarget !== null && focused.current?.key === key) focused.current = null;
    },
  };
}
