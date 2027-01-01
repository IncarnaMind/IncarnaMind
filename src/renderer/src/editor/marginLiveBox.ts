import type { Editor } from "@tiptap/core";
import type { ShownClaim } from "./claimChecks";
import { endOfSentence, type SentenceBox, startOfSentence } from "./marginMarks";

function drawnBox(top: number, bottom: number, at: number): SentenceBox | null {
  return bottom > top ? { top, bottom, at } : null;
}

/** Last non-empty text node inside `root`, for measuring a folded sentence's final glyph without `domAtPos`. */
function lastTextNode(root: Node): Text | null {
  for (let child = root.lastChild; child; child = child.previousSibling) {
    if (child.nodeType === 3) {
      if ((child.textContent?.length ?? 0) > 0) return child as Text;
    } else {
      const found = lastTextNode(child);
      if (found) return found;
    }
  }
  return null;
}

/** Last character's box inside a `[data-claim-check]` span (excludes `.claim-inline-room` padding). */
export function spanEndBox(span: HTMLElement): SentenceBox | null {
  const text = lastTextNode(span);
  if (!text || text.length === 0) return null;
  const range = document.createRange();
  range.setStart(text, text.length - 1);
  range.setEnd(text, text.length);
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1];
  return rect ? drawnBox(rect.top, rect.bottom, rect.right) : null;
}

/** Reads a single claim's live line box relative to the margin layer, for shift verification. */
export function readClaimLiveBox(
  editor: Editor,
  folded: boolean,
  inlineGap: number,
  rect: { top: number; left: number },
  claim: ShownClaim,
  span: HTMLElement | null | undefined,
): { box: { top: number; bottom: number; at: number }; spanEl: HTMLElement | null } | null {
  try {
    if (folded) {
      const box =
        (span?.isConnected &&
          claim.kind !== "chart" &&
          !claim.footnote &&
          claim.to === claim.sentence.to &&
          spanEndBox(span)) ||
        endOfSentence(editor, claim.sentence.to);
      return box
        ? {
            box: {
              top: box.top - rect.top,
              bottom: box.bottom - rect.top,
              at: Math.round(box.at - rect.left + inlineGap),
            },
            spanEl: span?.isConnected ? span : null,
          }
        : null;
    }
    if (span?.isConnected) {
      const first = span.getClientRects()[0];
      if (first && first.width > 1 && first.height > 1) {
        return {
          box: { top: first.top - rect.top, bottom: first.bottom - rect.top, at: first.left },
          spanEl: span,
        };
      }
    }
    const coords = startOfSentence(editor, claim.sentence.from, claim.sentence.to);
    return coords
      ? {
          box: { top: coords.top - rect.top, bottom: coords.bottom - rect.top, at: coords.at },
          spanEl: null,
        }
      : null;
  } catch {
    return null;
  }
}
