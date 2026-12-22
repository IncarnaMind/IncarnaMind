/**
 * A deck's check on its slides (#4972): each sentence that needs a look is washed where the slide
 * draws it, with the Note's own mark beside it, and its card opens there, as on a Word file. The
 * check is held in an editor nobody sees (`useCheckEditor`).
 */
import type { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import type { Document } from "../../../../core/api";
import type { SlideOutline } from "../../../../core/documents/formats/pptx";
import type { SlideDrawing } from "../../../../core/documents/formats/pptxDrawing";
import { setClaimFocus, setOpenClaim, setPeekingClaim, useChecks } from "../../checks";
import { ClaimMark } from "../../editor/ClaimCheckCard";
import { useCardPlace } from "../../editor/checkPlace";
import { markOf, markShown, type ShownClaim, shownClaims } from "../../editor/claimChecks";
import { type FileCard, FileCardContext } from "../../editor/fileCardContext";
import { layoutFileMarks, MARK_GAP, MARK_HEIGHT } from "../../editor/marginMarks";
import { InReplyContext, MindIdContext } from "../../editor/mindContext";
import { type FileCheckMark, useFileCheck } from "../../fileCheck";
import { useT } from "../../i18n";
import { useCheckEditor, useDocumentFolder } from "../checkEditor";
import { placeShown, useAskedPlaces, useFileCard } from "../fileClaims";
import { useVersionContentHash } from "../useDocumentFile";
import { type SlideCheckPlace, type SlideCheckRanges, slideCheckRanges } from "./slidePlaces";

/** How far left of its line a mark stands, and how far apart two on one line stand. */
const MARK_ROOM = 22;
/** What a mark stands left of. */
const BLOCKS = "p, li, td, h2";
const NO_MARKS: readonly FileCheckMark[] = [];

export interface DeckCheck {
  tab: string;
  targetId: string;
  editor: Editor;
  doc: Y.Doc;
  claims: ReadonlyMap<string, ShownClaim>;
  everyResult: boolean;
  slides: ReadonlyMap<number, SlideCheckRanges>;
  places: ReadonlyMap<string, SlideCheckPlace>;
  card: FileCard;
}

/**
 * The check of the deck whose slides are drawn, and the editor that holds it, to be mounted;
 * the check is null while there is none, and where what is drawn isn't the version it read.
 */
export function useDeckCheck(
  document: Document,
  shownHash: string,
  outlines: readonly SlideOutline[],
  drawingOf: (slide: number) => SlideDrawing | null,
): { check: DeckCheck | null; holder: ReactNode } {
  const t = useT();
  const version = useVersionContentHash();
  const file = useFileCheck(document.id, version);
  const { editor, doc, blocks, targetId, everyResult } = useCheckEditor(file, {
    item: {
      kind: "file",
      documentId: document.id,
      ...(version !== null && { contentHash: version }),
    },
    folderId: useDocumentFolder(document.id),
  });
  const tab = useCardPlace(targetId ?? document.id);
  const [claims, setClaims] = useState<ReadonlyMap<string, ShownClaim>>(new Map());
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again whenever the editor is given its content again
  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    setClaims(new Map(shownClaims(editor.state).map((claim) => [claim.check.id, claim])));
  }, [editor, blocks, everyResult]);

  const marks = file?.marks ?? NO_MARKS;
  const { slides, places } = useMemo(() => {
    const bySlide = new Map<number, FileCheckMark[]>();
    for (const mark of marks) {
      if (mark.page !== null) bySlide.set(mark.page, [...(bySlide.get(mark.page) ?? []), mark]);
    }
    const ranges = new Map<number, SlideCheckRanges>();
    for (const outline of outlines) {
      const own = bySlide.get(outline.number);
      if (own)
        ranges.set(outline.number, slideCheckRanges(outline, drawingOf(outline.number), own));
    }
    const at = new Map<string, SlideCheckPlace>();
    for (const each of ranges.values()) {
      for (const { mark, place } of each.marks) at.set(mark.checkId, place);
    }
    return { slides: ranges, places: at };
  }, [marks, outlines, drawingOf]);
  const placeOf = useCallback(
    (id: string) => {
      const where = places.get(id)?.where;
      return where === "notes" || where === "chart" ? t(`viewer.slide.${where}`) : null;
    },
    [places, t],
  );
  const card = useFileCard(document, tab, marks, placeOf);
  const current = shownHash === (version ?? document.contentHash);
  const check = useMemo(
    () =>
      current && doc && targetId && marks.length > 0
        ? { tab, targetId, editor, doc, claims, everyResult, slides, places, card }
        : null,
    [current, doc, targetId, marks, tab, editor, claims, everyResult, slides, places, card],
  );
  return {
    check,
    holder: (
      <div hidden>
        <EditorContent editor={editor} />
      </div>
    ),
  };
}

/** Calls `show` for each result asked for (`showClaim`); false says it isn't drawn yet. */
export function useAskedSlide(
  check: DeckCheck | null,
  show: (checkId: string, place: SlideCheckPlace) => boolean,
) {
  const asked = useAskedPlaces((state) => (check ? state.byTab[check.tab] : undefined));
  useLayoutEffect(() => {
    if (!check || !asked?.checkId) return;
    const place = check.places.get(asked.checkId);
    if (!place || show(asked.checkId, place)) placeShown(check.tab);
  }, [check, asked, show]);
}

/** Closes the sentence's card as a text of the deck opens for typing, and keeps it closed. */
export function useCardClearOfTyping(check: DeckCheck | null, typing: boolean) {
  const tab = check?.tab;
  useEffect(() => {
    if (!typing || tab === undefined) return;
    setOpenClaim(tab, null);
    setPeekingClaim(tab, null);
  }, [typing, tab]);
}

/** Tells the slide a card opens on: an ask from there is about that slide, wherever the deck is scrolled. */
export function useCardSlide(check: DeckCheck | null, onSlide: (slide: number) => void) {
  const slide = useChecks((state) => {
    const checkId = check && state.openClaim[check.tab];
    return checkId ? check.places.get(checkId)?.slide : undefined;
  });
  useEffect(() => {
    if (slide !== undefined) onSlide(slide);
  }, [slide, onSlide]);
}

export const checkedWords = (checkId: string): string =>
  `[data-file-check~="${CSS.escape(checkId)}"]`;

interface PlacedMark {
  claim: ShownClaim;
  shown: boolean;
  top: number;
  left: number;
}

/** Where each mark stands in `frame`: left of its line, a chart's down its side, and a folded note's after the word "Speaker notes". */
function placeMarks(
  frame: HTMLElement,
  check: DeckCheck,
  slide: SlideCheckRanges,
  edge: number,
): PlacedMark[] {
  const origin = frame.getBoundingClientRect();
  const onLines: { item: { claim: ShownClaim; shown: boolean }; top: number; blockLeft: number }[] =
    [];
  const apart: PlacedMark[] = [];
  const stacks = new Map<Element, number>();
  for (const { mark, place } of slide.marks) {
    const claim = check.claims.get(mark.checkId);
    if (!claim) continue;
    const item = { claim, shown: markShown(claim, check.everyResult) };
    const words = frame.querySelector(checkedWords(mark.checkId));
    const line = words?.getClientRects()[0];
    if (words && line) {
      const block = words.closest(BLOCKS) ?? words;
      onLines.push({
        item,
        top: Math.round((line.top + line.bottom) / 2 - origin.top - MARK_HEIGHT / 2),
        blockLeft: block.getBoundingClientRect().left - origin.left,
      });
      continue;
    }
    const folded = place.where === "notes" ? frame.querySelector("summary") : null;
    const beside =
      folded ??
      (place.chart !== undefined &&
        frame.querySelector(`[data-chart-path="${CSS.escape(place.chart)}"]`)) ??
      null;
    const box = (beside || frame.querySelector("[data-slide-sheet]") || frame) as Element;
    const at = box.getBoundingClientRect();
    const before = stacks.get(box) ?? 0;
    if (item.shown) stacks.set(box, before + 1);
    if (folded) {
      const words = window.document.createRange();
      words.selectNodeContents(folded);
      const end = words.getBoundingClientRect().right;
      apart.push({
        ...item,
        top: Math.round((at.top + at.bottom) / 2 - origin.top - MARK_HEIGHT / 2),
        left: Math.round(end - origin.left) + 8 + before * MARK_ROOM,
      });
    } else {
      apart.push({
        ...item,
        top: Math.round(at.top - origin.top) + 4 + before * (MARK_HEIGHT + MARK_GAP),
        left: Math.round(at.left - origin.left) - MARK_ROOM,
      });
    }
  }
  // A result with no mark takes no room beside those that have one.
  onLines.sort((a, b) => Number(b.item.shown) - Number(a.item.shown));
  const placed = layoutFileMarks(onLines, MARK_ROOM, edge).map(({ item, top, left }) => ({
    ...item,
    top,
    left,
  }));
  return [...placed, ...apart].map((mark) => ({ ...mark, left: Math.max(mark.left, edge) }));
}

/** The marks beside one slide's sentences, over the slide. */
export function SlideCheckMarks({
  check,
  slide,
  frame,
  drawn,
  edge,
  editable,
  inert,
}: {
  check: DeckCheck;
  slide: SlideCheckRanges;
  /** The slide with its notes, which the marks are placed in. */
  frame: HTMLElement | null;
  /** Changes whenever the slide draws its text again. */
  drawn: unknown;
  /** The furthest left a mark goes: the backdrop's padding. */
  edge: number;
  /** A press on the slide's own words picks their text box, and only the marks open cards there. */
  editable: boolean;
  /** A text of the deck is being typed in: no mark opens a card over it. */
  inert: boolean;
}) {
  const [marks, setMarks] = useState<readonly PlacedMark[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again whenever the slide draws its text again
  useLayoutEffect(() => {
    if (!frame) return;
    const place = () => setMarks(placeMarks(frame, check, slide, edge));
    place();
    const resizes = new ResizeObserver(place);
    resizes.observe(frame);
    return () => resizes.disconnect();
  }, [check, slide, frame, drawn, edge]);
  const { tab } = check;
  useEffect(() => {
    if (!frame || inert) return;
    const press = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !window.getSelection()?.isCollapsed) return;
      const words = event.target.closest<HTMLElement>("[data-file-check]");
      const id = words?.dataset.fileCheck?.split(" ")[0];
      if (!id || (editable && words?.closest("[data-slide-sheet]"))) return;
      setClaimFocus(tab, null);
      setOpenClaim(tab, id);
    };
    frame.addEventListener("click", press);
    return () => frame.removeEventListener("click", press);
  }, [frame, tab, editable, inert]);
  return (
    <FileCardContext.Provider value={check.card}>
      <InReplyContext.Provider value={true}>
        <MindIdContext.Provider value={check.targetId}>
          <div
            data-testid="file-check-marks"
            data-quote-skip=""
            className="file-check-marks slide-check-marks"
            inert={inert}
          >
            {marks.map((mark) => (
              <ClaimMark
                key={`${mark.claim.check.id}:${markOf(mark.claim)}`}
                claim={mark.claim}
                editor={check.editor}
                mindId={check.targetId}
                doc={check.doc}
                inline
                shown={mark.shown}
                reveal={false}
                onRevealed={() => undefined}
                style={{ top: mark.top, left: mark.left }}
              />
            ))}
          </div>
        </MindIdContext.Provider>
      </InReplyContext.Provider>
    </FileCardContext.Provider>
  );
}
