import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type DrawnText, drawnText, rangesOf } from "./drawnText";
import { clearFindHighlights, showFindHighlights } from "./findHighlights";
import { stepMatch, useFindBar } from "./useFindBar";
import { bringIntoView } from "./viewScroll";

/** Room the bar takes over the top of the view: a match under it is out of view. */
const BAR_CLEARANCE = 56;
/** How long the words drawn must stay still before Find reads them again. */
const SETTLE_MS = 150;
/**
 * Up to this many matches, every one is washed. Beyond it only those near the view are, again as
 * it scrolls: Chromium takes seconds a frame to paint 100,000 washes as new lines come into view.
 */
const WASH_ALL_UP_TO = 2000;
/** How far above and below the view matches are still washed, in pixels. */
const WASH_MARGIN = 1000;

/**
 * The first of `ranges` for which `past` holds, by the box of the first one laid out from there
 * on (a match in a folded part has none); `ranges.length` when there is none.
 */
function firstPast(ranges: readonly Range[], past: (rect: DOMRect) => boolean): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    let probe = middle;
    let rect = ranges[probe]?.getBoundingClientRect();
    while (rect && rect.height === 0 && probe + 1 < high) {
      probe++;
      rect = ranges[probe]?.getBoundingClientRect();
    }
    if (!rect || rect.height === 0 || past(rect)) high = middle;
    else low = probe + 1;
  }
  return low;
}

/** The matches within `WASH_MARGIN` of the view of `scroller`, in order. */
function nearView(ranges: readonly Range[], scroller: HTMLElement): readonly Range[] {
  const view = scroller.getBoundingClientRect();
  const from = firstPast(ranges, (rect) => rect.bottom >= view.top - WASH_MARGIN);
  const to = firstPast(ranges, (rect) => rect.top > view.bottom + WASH_MARGIN);
  return ranges.slice(from, Math.max(from, to));
}

/** The first range at or below the top of the view, else the first; -1 when there are none. */
function firstInView(ranges: readonly Range[], scroller: HTMLElement | null): number {
  if (ranges.length === 0) return -1;
  if (!scroller) return 0;
  const top = scroller.getBoundingClientRect().top + BAR_CLEARANCE;
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const rect = ranges[middle]?.getBoundingClientRect();
    // A match not laid out, as in a slide's folded notes, is where its fold opens: not above.
    if (rect && rect.height > 0 && rect.bottom < top) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length ? low : 0;
}

/** Opens a folded part holding the match, as a slide's speaker notes, so it can be seen. */
function openFoldsAround(range: Range): void {
  let fold = range.startContainer.parentElement?.closest("details:not([open])");
  while (fold instanceof HTMLDetailsElement) {
    fold.open = true;
    fold = fold.parentElement?.closest("details:not([open])");
  }
}

interface DomFindResult {
  query: string;
  ranges: readonly Range[];
  current: number;
}

const EMPTY_DOM_RESULT: DomFindResult = { query: "", ranges: [], current: -1 };

export type DomFind = ReturnType<typeof useDomFind>;

/**
 * Find in Document for a viewer that draws the Document's words in the page (#1464): ⌘F and the
 * toolbar open the bar; every match is washed and the current one stands out, without changing
 * the Document's nodes; the view scrolls only to bring the current match into view. The words are
 * read again when what is drawn changes while the bar is open.
 */
export function useDomFind(
  given: {
    scroller?: RefObject<HTMLElement | null>;
    root?: RefObject<HTMLElement | null>;
    tabId?: string | null;
    /** False while the viewer shows no words of its own: ⌘F is left to what it shows instead. */
    active?: boolean;
  } = {},
) {
  const ownScroller = useRef<HTMLDivElement>(null);
  const ownRoot = useRef<HTMLDivElement>(null);
  const scroller = given.scroller ?? ownScroller;
  const root = given.root ?? ownRoot;
  const { tabId, active = true } = given;
  const owner = useId();
  const findBar = useFindBar({ tabId, active, focusAfter: scroller });
  const { open, query, searched, navSeq, navigate, steps } = findBar;
  const [drawnSeq, setDrawnSeq] = useState(0);
  const [result, setResult] = useState<DomFindResult>(EMPTY_DOM_RESULT);
  const drawn = useRef<{ seq: number; body: HTMLElement; text: DrawnText } | null>(null);
  const scrolledSeq = useRef(-1);
  const lastAsked = useRef<string | null>(null);
  // The element holding the words can be replaced, as when another cited place opens in the tab:
  // Find reads and watches the one drawn now.
  const [body, setBody] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (root.current !== body) setBody(root.current);
  });

  useEffect(() => {
    if (!open || !body) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setDrawnSeq((count) => count + 1), SETTLE_MS);
    });
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [open, body]);

  // A new query or a replaced root starts at the first match in view, plus any steps held while
  // the search was catching up; words drawn again keep the place. Closing drops the cached text,
  // since nothing watches it while the bar is closed.
  useLayoutEffect(() => {
    const asked = open && body ? searched : null;
    const replaced = drawn.current !== null && drawn.current.body !== body;
    const isNew = asked !== lastAsked.current || replaced;
    lastAsked.current = asked;
    if (!open || !body || replaced) drawn.current = null;
    if (!open || searched.trim() === "") {
      steps.reset();
      setResult(EMPTY_DOM_RESULT);
      return;
    }
    if (!body) {
      steps.unsettled();
      setResult(EMPTY_DOM_RESULT);
      return;
    }
    if (drawn.current?.seq !== drawnSeq) {
      drawn.current = { seq: drawnSeq, body, text: drawnText(body) };
    }
    const ranges = rangesOf(drawn.current.text, searched);
    const held = steps.settle(searched);
    if (isNew) {
      const start = firstInView(ranges, scroller.current);
      setResult({ query: searched, ranges, current: stepMatch(start, held, ranges.length) });
      navigate();
    } else {
      setResult((now) => ({
        query: searched,
        ranges,
        current: ranges.length === 0 ? -1 : Math.min(Math.max(now.current, 0), ranges.length - 1),
      }));
    }
  }, [open, searched, drawnSeq, body, scroller, navigate, steps]);

  const searching = open && query.trim() !== "" && result.query !== query;
  const { ranges: found, current: bounded } = result;

  useLayoutEffect(() => {
    if (!open || query.trim() === "" || found.length === 0) {
      clearFindHighlights(owner);
      return;
    }
    const range = found[bounded] ?? null;
    const view = scroller.current;
    if (!searching && range && view && scrolledSeq.current !== navSeq) {
      scrolledSeq.current = navSeq;
      openFoldsAround(range);
      bringIntoView(view, range, BAR_CLEARANCE);
    }
    if (found.length <= WASH_ALL_UP_TO || !view) {
      showFindHighlights(owner, found, range);
      return;
    }
    let frame = 0;
    const wash = () => {
      frame = 0;
      showFindHighlights(owner, nearView(found, view), range);
    };
    wash();
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(wash);
    };
    view.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      view.removeEventListener("scroll", onScroll);
    };
  }, [owner, open, query, searching, found, bounded, navSeq, scroller]);

  useEffect(() => () => clearFindHighlights(owner), [owner]);

  const onStep = useCallback(
    (delta: 1 | -1) => {
      if (steps.holdIfBehind(delta)) return;
      setResult((now) =>
        now.ranges.length === 0
          ? now
          : { ...now, current: stepMatch(now.current, delta, now.ranges.length) },
      );
      navigate();
    },
    [navigate, steps],
  );

  return {
    open,
    toggle: findBar.toggle,
    bar: findBar.bar(found.length, bounded, onStep, searching),
    /** For a viewer that gave none: the element that scrolls, and the one holding the words. */
    scroller: ownScroller,
    root: ownRoot,
  };
}
