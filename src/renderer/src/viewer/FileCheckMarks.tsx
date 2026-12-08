/**
 * A file's check beside its text (#4170): each sentence the check read is underlined where the
 * file's page shows it, with the Note's own mark beside it, and pressing the mark opens the Note's
 * card for the sentence, read only. The check's document is held in an editor nobody sees, as a
 * reply's is (`Reply`), so the marks and cards are exactly a Note's.
 */
import { EditorContent } from "@tiptap/react";
import { type RefObject, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ClaimMark } from "../editor/ClaimCheckCard";
import { claimWash, markOf, markShown, type ShownClaim, shownClaims } from "../editor/claimChecks";
import { MARK_HEIGHT } from "../editor/marginMarks";
import { InReplyContext, MindIdContext } from "../editor/mindContext";
import { useFileCheck } from "../fileCheck";
import { useCheckEditor, useDocumentFolder } from "./checkEditor";
import { markTexts, textNodes } from "./domQuote";
import { useVersionContentHash } from "./useDocumentFile";

/** How far left of its line a mark stands, and how far apart two on one line stand. */
const MARK_ROOM = 22;
/** What a mark stands left of: the sentence's paragraph, or a PDF's page, whose runs are loose. */
const BLOCKS =
  "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, [data-page-number]";

interface PlacedMark {
  claim: ShownClaim;
  shown: boolean;
  top: number;
  left: number;
}

/** Takes the check's underlines out of `root`, leaving the file's text as it was. */
export function unmarkChecksInDom(root: Element): void {
  const parents = new Set<Node>();
  for (const mark of root.querySelectorAll("mark[data-file-check]")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parents.add(parent);
  }
  for (const parent of parents) parent.normalize();
}

/**
 * Marks each claim's sentence in `root`, washed as the Note washes it; returns the first piece of
 * each, by check id.
 */
export function markChecksInDom(
  root: Element,
  claims: readonly ShownClaim[],
  everyResult: boolean,
): Map<string, HTMLElement> {
  const first = new Map<string, HTMLElement>();
  const unique: ShownClaim[] = [];
  const seen = new Set<string>();
  for (const claim of claims) {
    if (seen.has(claim.check.id)) continue;
    seen.add(claim.check.id);
    unique.push(claim);
  }
  if (unique.length === 0) return first;
  const marked = markTexts(
    textNodes(root),
    unique.map((claim) => {
      const wash = claimWash(claim.shown, claim.check, everyResult);
      return {
        quote: claim.sentence.text,
        style: {
          className: wash ? `file-check-text claim-wash claim-wash--${wash}` : "file-check-text",
          data: { fileCheck: claim.check.id },
        },
      };
    }),
  );
  for (let index = 0; index < unique.length; index++) {
    const at = marked[index]?.[0];
    const claim = unique[index];
    if (at && claim) first.set(claim.check.id, at);
  }
  return first;
}

/** Where each mark stands in `layer`: left of its sentence's line, apart from one already there. */
function placeMarks(
  layer: HTMLElement,
  claims: readonly { claim: ShownClaim; shown: boolean }[],
  first: ReadonlyMap<string, HTMLElement>,
): PlacedMark[] {
  const origin = layer.getBoundingClientRect();
  const taken = new Map<number, number>();
  const placed: PlacedMark[] = [];
  for (const { claim, shown } of claims) {
    const at = first.get(claim.check.id);
    if (!at) continue;
    const line = at.getClientRects()[0] ?? at.getBoundingClientRect();
    const block = at.closest(BLOCKS) ?? at.parentElement ?? at;
    const top = Math.round((line.top + line.bottom) / 2 - origin.top - MARK_HEIGHT / 2);
    const besides = taken.get(top) ?? 0;
    taken.set(top, besides + 1);
    const left = Math.round(
      block.getBoundingClientRect().left - origin.left - MARK_ROOM * (besides + 1),
    );
    placed.push({ claim, shown, top, left });
  }
  return placed;
}

export function FileCheckMarks({
  documentId,
  contentHash,
  root,
  layer,
  drawn,
}: {
  documentId: string;
  /** The version shown on screen; omits to follow the active historical version (or null for current). */
  contentHash?: string | null;
  /** Where the file's text is drawn. */
  root: RefObject<HTMLElement | null>;
  /** The positioned box the marks stand in, around `root`. */
  layer: RefObject<HTMLElement | null>;
  /** Changes whenever the view draws its text again: a page, a zoom, a language. */
  drawn: unknown;
}) {
  const versionHash = useVersionContentHash();
  const activeHash = contentHash === undefined ? versionHash : contentHash;
  const item = {
    kind: "file" as const,
    documentId,
    ...(activeHash !== null && { contentHash: activeHash }),
  };
  const { editor, doc, blocks, targetId, everyResult } = useCheckEditor(
    useFileCheck(documentId, activeHash),
    { item, folderId: useDocumentFolder(documentId) },
  );
  const [marks, setMarks] = useState<PlacedMark[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: marked again whenever the view draws its text again
  useLayoutEffect(() => {
    const text = root.current;
    const box = layer.current;
    if (!text || !box || editor.isDestroyed || !blocks) {
      setMarks((was) => (was.length === 0 ? was : []));
      return;
    }
    const claims = shownClaims(editor.state).map((claim) => ({
      claim,
      shown: markShown(claim, everyResult),
    }));
    unmarkChecksInDom(text);
    const first = markChecksInDom(
      text,
      claims.map(({ claim }) => claim),
      everyResult,
    );
    const place = () => setMarks(placeMarks(box, claims, first));
    place();
    const resizes = new ResizeObserver(place);
    resizes.observe(box);
    return () => {
      resizes.disconnect();
      unmarkChecksInDom(text);
    };
  }, [editor, blocks, everyResult, drawn]);

  if (!doc || !targetId) return null;
  const box = layer.current;
  return (
    <InReplyContext.Provider value={true}>
      <MindIdContext.Provider value={targetId}>
        <div hidden>
          <EditorContent editor={editor} />
        </div>
        {box &&
          createPortal(
            <div data-testid="file-check-marks" className="file-check-marks">
              {marks.map((mark) => (
                <ClaimMark
                  key={`${mark.claim.check.id}:${markOf(mark.claim)}`}
                  claim={mark.claim}
                  editor={editor}
                  mindId={targetId}
                  doc={doc}
                  inline
                  shown={mark.shown}
                  reveal={false}
                  onRevealed={() => undefined}
                  style={{ top: mark.top, left: mark.left }}
                />
              ))}
            </div>,
            box,
          )}
      </MindIdContext.Provider>
    </InReplyContext.Provider>
  );
}
