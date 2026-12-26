import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Sheet } from "../../../core/documents/formats/grid";
import type { WorkedCellMap } from "../../../core/documents/formats/xlsxChartSource";
import { columnName } from "../../../shared/units";
import { drawnText, rangesOf } from "./drawnText";
import { clearFindHighlights, showFindHighlights } from "./findHighlights";
import { foldWorkbook, type SheetMatch, sheetMatches } from "./sheetMatches";
import { stepMatch, useFindBar } from "./useFindBar";

/** The grid's row of column letters, over the rows. */
const COLUMN_HEADER_HEIGHT = 24;

interface SheetFindResult {
  query: string;
  matches: readonly SheetMatch[];
  current: number;
}

const EMPTY_SHEET_RESULT: SheetFindResult = { query: "", matches: [], current: -1 };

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
  worked,
}: {
  sheets: readonly Sheet[];
  active: number;
  /** Holds the grid, its cells `td[data-ref]`. */
  box: RefObject<HTMLDivElement | null>;
  /** Opens the match's sheet and brings its cell into view, if it isn't. */
  show(match: SheetMatch): void;
  /** Values worked out for formulas the file saved no result for (#3963). */
  worked?: WorkedCellMap | null;
}) {
  const owner = useId();
  const findBar = useFindBar({ focusAfter: box });
  const { open, query, searched, navSeq, navigate, steps } = findBar;
  const folded = useMemo(
    () => (open ? foldWorkbook(sheets, worked) : null),
    [open, sheets, worked],
  );
  const [result, setResult] = useState<SheetFindResult>(EMPTY_SHEET_RESULT);
  const resultRef = useRef(result);
  resultRef.current = result;
  const lastAsked = useRef<string | null>(null);
  const shownSeq = useRef(-1);

  // A new query, or the first matches arriving for one, starts at the first match on the sheet in
  // front, at or below the top row in view, plus any steps held while the search was catching up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: placed from the sheet in front only for a new query or when the first matches arrive
  useLayoutEffect(() => {
    const asked = open ? searched : null;
    const isNew = asked !== lastAsked.current;
    lastAsked.current = asked;
    if (!open || !folded || searched.trim() === "") {
      steps.reset();
      setResult(EMPTY_SHEET_RESULT);
      return;
    }
    const nextMatches = sheetMatches(folded, searched);
    const held = steps.settle(searched);
    const now = resultRef.current;
    if (isNew || (now.matches.length === 0 && nextMatches.length > 0)) {
      const start = firstFrom(nextMatches, active, topRowInView(box.current));
      setResult({
        query: searched,
        matches: nextMatches,
        current: stepMatch(start, held, nextMatches.length),
      });
      navigate();
    } else if (nextMatches.length === 0) {
      setResult({ query: searched, matches: nextMatches, current: -1 });
    } else {
      const previous = now.matches[now.current];
      const kept = previous ? nextMatches.findIndex((each) => sameMatch(each, previous)) : -1;
      setResult({
        query: searched,
        matches: nextMatches,
        current: kept >= 0 ? kept : Math.min(Math.max(now.current, 0), nextMatches.length - 1),
      });
    }
  }, [open, folded, searched, navigate, steps]);

  const searching = open && query.trim() !== "" && result.query !== query;
  const { matches, current: bounded } = result;
  // The cells holding a match on the sheet in front, once for each query: the washes go from the
  // cells drawn to these, not through every match on each frame the grid scrolls.
  const matchedCells = useMemo(() => {
    const cells = new Set<string>();
    for (const each of matches) {
      if (each.sheet === active) cells.add(cellRef(each));
    }
    return cells;
  }, [matches, active]);

  const match = matches[bounded];
  useEffect(() => {
    if (!open || searching || !match || shownSeq.current === navSeq) return;
    shownSeq.current = navSeq;
    show(match);
  }, [open, searching, match, navSeq, show]);

  // The washes follow the cells the grid draws as it scrolls.
  useEffect(() => {
    const element = box.current;
    if (!open || query.trim() === "" || !element || matches.length === 0) {
      clearFindHighlights(owner);
      return;
    }
    let frame = 0;
    const current = match?.sheet === active ? match : undefined;
    const wash = () => {
      frame = 0;
      const drawn = drawnMatches(element, matchedCells, current, result.query);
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
  }, [owner, open, query, matches.length, matchedCells, active, match, result.query, box]);

  useEffect(() => () => clearFindHighlights(owner), [owner]);

  const onStep = useCallback(
    (delta: 1 | -1) => {
      if (steps.holdIfBehind(delta)) return;
      setResult((now) =>
        now.matches.length === 0
          ? now
          : { ...now, current: stepMatch(now.current, delta, now.matches.length) },
      );
      navigate();
    },
    [navigate, steps],
  );

  return {
    open,
    toggle: findBar.toggle,
    bar: findBar.bar(matches.length, bounded, onStep, searching),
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

function sameMatch(a: SheetMatch, b: SheetMatch): boolean {
  return a.sheet === b.sheet && a.row === b.row && a.column === b.column && a.nth === b.nth;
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
