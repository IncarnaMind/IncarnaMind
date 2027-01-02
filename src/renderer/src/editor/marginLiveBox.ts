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

/** Whether `claim.sentence.to` sits directly after a text node (not a Citation, footnote, or number chip). */
export function endsInText(editor: Pick<Editor, "state">, claim: ShownClaim): boolean {
  const { doc } = editor.state;
  const to = claim.sentence.to;
  if (to <= 0 || to > doc.content.size) return false;
  return doc.resolve(to).nodeBefore?.isText === true;
}

/** Whether `span` starts inside `claim.sentence` (guards against Enter-split leftovers excluded from `shownClaims`). */
export function spanInSentence(
  editor: Pick<Editor, "view">,
  span: HTMLElement,
  claim: ShownClaim,
): boolean {
  try {
    const pos = editor.view.posAtDOM(span, 0);
    return pos >= claim.sentence.from && pos < claim.sentence.to;
  } catch {
    return false;
  }
}

/**
 * Maps each check id inside `roots` to the `[data-claim-check]` span that measures its mark:
 * the last span in DOM order when `folded` (the end of the sentence, past inline Citations,
 * formatting, footnotes or number chips), and the first when unfolded. Spans inside `.footnote`
 * are skipped so a footnote's own checks never collide with outer sentence spans.
 */
export function collectClaimSpans(
  roots: readonly ParentNode[],
  folded: boolean,
): Map<string, HTMLElement> {
  const spansById = new Map<string, HTMLElement>();
  for (const root of roots) {
    for (const span of root.querySelectorAll<HTMLElement>("[data-claim-check]")) {
      if (span.closest(".footnote")) continue;
      const cid = span.dataset.claimCheck;
      if (cid && (folded || !spansById.has(cid))) spansById.set(cid, span);
    }
  }
  return spansById;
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
  return rect && rect.width > 0 ? drawnBox(rect.top, rect.bottom, rect.right) : null;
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
      const fromSpan =
        span?.isConnected &&
        claim.kind !== "chart" &&
        !claim.footnote &&
        claim.to === claim.sentence.to &&
        endsInText(editor, claim)
          ? spanEndBox(span)
          : null;
      const box = fromSpan ?? endOfSentence(editor, claim.sentence.to);
      return box
        ? {
            box: {
              top: box.top - rect.top,
              bottom: box.bottom - rect.top,
              at: Math.round(box.at - rect.left + inlineGap),
            },
            spanEl: fromSpan ? (span ?? null) : null,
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
