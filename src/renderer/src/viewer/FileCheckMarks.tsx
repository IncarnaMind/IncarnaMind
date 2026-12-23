/**
 * A file's check beside its text (#4170): each sentence the check read is underlined where the
 * file's page shows it, with the Note's own mark beside it, and pressing the mark opens the Note's
 * card for the sentence, read only, with Next to go on to the next one that needs a look (#4972).
 * The check's document is held in an editor nobody sees, as a reply's is (`Reply`), so the marks and
 * cards are exactly a Note's.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorContent } from "@tiptap/react";
import { type RefObject, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Document } from "../../../core/api";
import { ClaimMark } from "../editor/ClaimCheckCard";
import { useCardPlace } from "../editor/checkPlace";
import { markOf, markShown, type ShownClaim, shownClaims } from "../editor/claimChecks";
import { FileCardContext } from "../editor/fileCardContext";
import { layoutFileMarks, MARK_HEIGHT } from "../editor/marginMarks";
import { InReplyContext, MindIdContext } from "../editor/mindContext";
import { checkedRowCells } from "../editor/rowResults";
import { type FileCheckMark, useFileCheck } from "../fileCheck";
import { useCheckEditor, useDocumentFolder } from "./checkEditor";
import { markChecksInDom, type SentenceStand, unmarkChecksInDom } from "./checkMarksInDom";
import { nextToLook, placeShown, showClaim, useAskedPlaces, useFileCard } from "./fileClaims";
import { columnLeft, type RunBox } from "./pageColumn";
import { useVersionContentHash } from "./useDocumentFile";

/** How far left of its line a mark stands, and how far apart two on one line stand. */
const MARK_ROOM = 22;
/**
 * What a mark stands left of: the sentence's paragraph, or a PDF's page, whose runs are loose; in a
 * page's second column, that column.
 */
const BLOCKS =
  "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, [data-page-number]";

const NO_MARKS: readonly FileCheckMark[] = [];
const beside = () => null;

/** What the view shows of the check: each sentence it draws, and those its drawn text doesn't hold. */
interface Drawn {
  first: ReadonlyMap<string, HTMLElement>;
  missing: ReadonlySet<string>;
}
const NOTHING_DRAWN: Drawn = { first: new Map(), missing: new Set() };

/** The sentences not found in `text`, of a PDF only those whose page has drawn its words. */
function missingOf(
  text: HTMLElement,
  marks: readonly FileCheckMark[],
  first: ReadonlyMap<string, HTMLElement>,
  paged: boolean,
): Set<string> {
  const drawn = (page: number | null) =>
    !paged ||
    page === null ||
    Boolean(text.querySelector(`[data-page-number="${page}"] .textLayer`)?.textContent);
  return new Set(
    marks
      .filter((mark) => !first.has(mark.checkId) && drawn(mark.page))
      .map((mark) => mark.checkId),
  );
}

interface PlacedMark {
  claim: ShownClaim;
  shown: boolean;
  top: number;
  left: number;
}

/** Where a claim's sentence stands in the document the check read. */
const standOf = (doc: ProseMirrorNode, claim: ShownClaim): SentenceStand => {
  if (claim.footnote) return "note";
  const at = doc.resolve(claim.sentence.from);
  for (let depth = at.depth; depth > 0; depth--) {
    const { name } = at.node(depth).type;
    if (name === "tableCell" || name === "tableHeader") return "cell";
  }
  return "text";
};

/** How much of a sentence that runs over its page's end is on that page; null for any other. */
function onItsPage(
  { place }: ShownClaim,
  overPages: Readonly<Record<string, number>> | undefined,
): number | null {
  const first = place && overPages?.[place.blockId];
  return place && first && place.from < first && first < place.to ? first - place.from : null;
}

const PAGE = "[data-page-number]";

/** Where each mark stands in `layer`: left of its sentence's line, staggered when marks would overlap. */
function placeMarks(
  layer: HTMLElement,
  claims: readonly { claim: ShownClaim; shown: boolean }[],
  first: ReadonlyMap<string, HTMLElement>,
): PlacedMark[] {
  const origin = layer.getBoundingClientRect();
  const view = layer.closest(".viewer-backdrop");
  const leftEdge = view
    ? view.getBoundingClientRect().left - view.scrollLeft - origin.left
    : Number.NEGATIVE_INFINITY;
  const entries: {
    item: { claim: ShownClaim; shown: boolean };
    top: number;
    blockLeft: number;
  }[] = [];
  const runs = new Map<Element, RunBox[]>();
  const runsOf = (page: Element) => {
    const known =
      runs.get(page) ??
      [...page.querySelectorAll("span:not(:has(span))")].map((run) => run.getBoundingClientRect());
    runs.set(page, known);
    return known;
  };
  for (const entry of claims) {
    const at = first.get(entry.claim.check.id);
    if (!at) continue;
    const line = at.getClientRects()[0] ?? at.getBoundingClientRect();
    const block = at.closest(BLOCKS) ?? at.parentElement ?? at;
    const box = block.getBoundingClientRect();
    const column = block.matches(PAGE) ? columnLeft(line, runsOf(block), box) : null;
    const top = Math.round((line.top + line.bottom) / 2 - origin.top - MARK_HEIGHT / 2);
    entries.push({
      item: entry,
      top,
      blockLeft: (column ?? box.left) - origin.left,
    });
  }
  return layoutFileMarks(entries, MARK_ROOM, leftEdge).map(({ item, top, left }) => ({
    ...item,
    top,
    left,
  }));
}

export function FileCheckMarks({
  document,
  contentHash,
  root,
  layer,
  drawn,
  goToPage,
}: {
  document: Document;
  /** The version shown on screen; omits to follow the active historical version (or null for current). */
  contentHash?: string | null;
  /** Where the file's text is drawn. */
  root: RefObject<HTMLElement | null>;
  /** The positioned box the marks stand in, around `root`. */
  layer: RefObject<HTMLElement | null>;
  /** Changes whenever the view draws its text again: a page, a zoom, a language. */
  drawn: unknown;
  /** Brings a page into view, where the view draws only those near it. */
  goToPage?(page: number): void;
}) {
  const documentId = document.id;
  const versionHash = useVersionContentHash();
  const activeHash = contentHash === undefined ? versionHash : contentHash;
  const item = {
    kind: "file" as const,
    documentId,
    ...(activeHash !== null && { contentHash: activeHash }),
  };
  const file = useFileCheck(documentId, activeHash);
  const { editor, doc, blocks, targetId, everyResult } = useCheckEditor(file, {
    item,
    folderId: useDocumentFolder(documentId),
  });
  const pages = file?.verification?.pages;
  const overPages = file?.verification?.overPages;
  const [marks, setMarks] = useState<PlacedMark[]>([]);
  const [found, setFound] = useState<Drawn>(NOTHING_DRAWN);
  const results = file?.marks ?? NO_MARKS;
  const paged = goToPage !== undefined;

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
      (claim) => ({
        stand: standOf(editor.state.doc, claim),
        row: checkedRowCells(editor.state.doc, claim.sentence.from)?.join(" ") ?? null,
        page: (claim.place && pages?.[claim.place.blockId]) ?? null,
        onPage: onItsPage(claim, overPages),
      }),
    );
    setFound({ first, missing: missingOf(text, results, first, paged) });
    const place = () => setMarks(placeMarks(box, claims, first));
    place();
    const resizes = new ResizeObserver(place);
    resizes.observe(box);
    return () => {
      resizes.disconnect();
      unmarkChecksInDom(text);
    };
  }, [editor, blocks, everyResult, drawn]);

  const tab = useCardPlace(targetId ?? documentId);
  const reachable = useMemo(
    () => results.filter((mark) => !found.missing.has(mark.checkId)),
    [results, found],
  );
  const card = useFileCard(document, tab, reachable, beside);
  const asked = useAskedPlaces((state) => state.byTab[tab]);
  const wentFor = useRef<typeof asked>(undefined);
  useLayoutEffect(() => {
    if (!asked) return;
    const { checkId } = asked;
    const at = found.first.get(checkId);
    if (at) {
      at.scrollIntoView({ block: "center", inline: "nearest" });
      placeShown(tab);
    } else if (found.missing.has(checkId)) {
      const next = nextToLook(
        results.filter((mark) => mark.checkId === checkId || !found.missing.has(mark.checkId)),
        checkId,
      );
      if (next) showClaim(tab, next.checkId);
      else placeShown(tab);
    } else if (wentFor.current !== asked) {
      wentFor.current = asked;
      const page = results.find((mark) => mark.checkId === checkId)?.page;
      if (page) goToPage?.(page);
    }
  }, [asked, found, results, tab, goToPage]);

  if (!doc || !targetId) return null;
  const box = layer.current;
  return (
    <FileCardContext.Provider value={card}>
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
    </FileCardContext.Provider>
  );
}
