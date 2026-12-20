import { type RefObject, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Sheet } from "../../../core/documents/formats/grid";
import { columnName } from "../../../shared/units";
import { drawnText, rangesOf } from "./drawnText";
import { clearFindHighlights, showFindHighlights } from "./findHighlights";
import { foldWorkbook, type SheetMatch, sheetMatches } from "./sheetMatches";
import { useFindBar } from "./useFindBar";

/** The grid's row of column letters, over the rows. */
const COLUMN_HEADER_HEIGHT = 24;

/**
 * Find in a spreadsheet (#1464). The grid draws only the cells in view, so the sheets' values are
 * searched, not the page: a match in a row or column not drawn yet is counted and scrolled to, and
 * one on another sheet opens that sheet. The drawn cells' words are washed as in other viewers.
 */
export function useSheetFind({
  sheets,
  active,
  box,
  show,
}: {
  sheets: readonly Sheet[];
  active: number;
  /** Holds the grid, its cells `td[data-ref]`. */
  box: RefObject<HTMLDivElement | null>;
  /** Opens the match's sheet and brings its cell into view, if it isn't. */
  show(match: SheetMatch): void;
}) {
  const owner = useId();
  const findBar = useFindBar({ focusAfter: box });
  const { open, searched, navSeq, navigate } = findBar;
  const folded = useMemo(() => (open ? foldWorkbook(sheets) : null), [open, sheets]);
  const matches = useMemo(
    () => (folded && searched.trim() !== "" ? sheetMatches(folded, searched) : []),
    [folded, searched],
  );
  // The cells holding a match on the sheet in front, once for each query: the washes go from the
  // cells drawn to these, not through every match on each frame the grid scrolls.
  const matchedCells = useMemo(() => {
    const cells = new Set<string>();
    for (const each of matches) {
      if (each.sheet === active) cells.add(cellRef(each));
    }
    return cells;
  }, [matches, active]);
  const [current, setCurrent] = useState(-1);
  const shownSeq = useRef(-1);
  const bounded = matches.length === 0 ? -1 : Math.min(Math.max(current, 0), matches.length - 1);

  // A new query starts at the first match on the sheet in front, at or below the top row in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed again only for a new query
  useEffect(() => {
    setCurrent(firstFrom(matches, active, topRowInView(box.current)));
    navigate();
  }, [matches]);

  const match = matches[bounded];
  useEffect(() => {
    if (!open || !match || shownSeq.current === navSeq) return;
    shownSeq.current = navSeq;
    show(match);
  }, [open, match, navSeq, show]);

  // The washes follow the cells the grid draws as it scrolls.
  useEffect(() => {
    const element = box.current;
    if (!open || !element || matches.length === 0) {
      clearFindHighlights(owner);
      return;
    }
    let frame = 0;
    const current = match?.sheet === active ? match : undefined;
    const wash = () => {
      frame = 0;
      const drawn = drawnMatches(element, matchedCells, current, searched);
      showFindHighlights(owner, drawn.all, drawn.current);
    };
    wash();
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(wash);
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [owner, open, matches.length, matchedCells, active, match, searched, box]);

  useEffect(() => () => clearFindHighlights(owner), [owner]);

  const onStep = useCallback(
    (delta: 1 | -1) => {
      if (matches.length === 0) return;
      setCurrent((at) => (Math.max(at, 0) + delta + matches.length) % matches.length);
      navigate();
    },
    [matches.length, navigate],
  );

  return {
    open,
    toggle: findBar.toggle,
    bar: findBar.bar(matches.length, bounded, onStep),
  };
}

/** The first row whose header is below the top of the grid's view, or 1. */
function topRowInView(box: HTMLElement | null): number {
  const scroller = box?.querySelector<HTMLElement>('[data-testid="viewer-grid"]');
  if (!scroller) return 1;
  const top = scroller.getBoundingClientRect().top + COLUMN_HEADER_HEIGHT;
  for (const header of scroller.querySelectorAll<HTMLElement>("th[data-row-header]")) {
    if (header.getBoundingClientRect().bottom > top + 1) {
      return Number(header.dataset.rowHeader) || 1;
    }
  }
  return 1;
}

function firstFrom(matches: readonly SheetMatch[], sheet: number, row: number): number {
  if (matches.length === 0) return -1;
  const below = matches.findIndex((match) => match.sheet === sheet && match.row >= row);
  if (below >= 0) return below;
  const onSheet = matches.findIndex((match) => match.sheet === sheet);
  return onSheet >= 0 ? onSheet : 0;
}

const cellRef = (match: SheetMatch) => `${columnName(match.column)}${match.row}`;

/** The washes of the matches in the cells drawn now, on the sheet in front. */
function drawnMatches(
  element: HTMLElement,
  matchedCells: ReadonlySet<string>,
  current: SheetMatch | undefined,
  query: string,
): { all: Range[]; current: Range | null } {
  const all: Range[] = [];
  let currentRange: Range | null = null;
  const currentRef = current ? cellRef(current) : null;
  for (const cell of element.querySelectorAll<HTMLElement>("td[data-ref]")) {
    const ref = cell.dataset.ref;
    if (!ref || !matchedCells.has(ref)) continue;
    const ranges = rangesOf(drawnText(cell), query);
    for (const range of ranges) all.push(range);
    if (current && ref === currentRef) currentRange = ranges[current.nth] ?? currentRange;
  }
  return { all, current: currentRange };
}
