import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useViewerHandle } from "../commands/handles";
import { type LineAnchors, useLineAnchor } from "./lineAnchors";
import type { PartRow } from "./transcriptTurnRows";

export interface TranscriptFindMatch {
  lineId: string;
  start: number;
  end: number;
}

const FIND_ALL = "transcript-find";
const FIND_CURRENT = "transcript-find-current";
const activeHighlights = new Map<string, { all: Range[]; current: Range | null }>();

function syncHighlights(): void {
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  const all: Range[] = [];
  const current: Range[] = [];
  for (const entry of activeHighlights.values()) {
    for (const range of entry.all) all.push(range);
    if (entry.current) current.push(entry.current);
  }
  if (all.length > 0) highlights.set(FIND_ALL, new Highlight(...all));
  else highlights.delete(FIND_ALL);
  if (current.length > 0) highlights.set(FIND_CURRENT, new Highlight(...current));
  else highlights.delete(FIND_CURRENT);
}

/** Case-insensitive non-overlapping matches of `query` across a Transcript's lines. */
export function findTranscriptMatches(
  parts: readonly PartRow[],
  query: string,
): TranscriptFindMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === "") return [];
  const matches: TranscriptFindMatch[] = [];
  for (const row of parts) {
    const haystack = row.part.text.toLocaleLowerCase();
    let from = 0;
    while (from < haystack.length) {
      const index = haystack.indexOf(needle, from);
      if (index < 0) break;
      matches.push({ lineId: row.id, start: index, end: index + needle.length });
      from = index + needle.length;
    }
  }
  return matches;
}

function rangeInLine(line: HTMLElement, start: number, end: number): Range | null {
  const walker = line.ownerDocument.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    const next = offset + text.data.length;
    if (startNode === null && next > start) {
      startNode = text;
      startOffset = start - offset;
    }
    if (startNode !== null && next >= end) {
      endNode = text;
      endOffset = end - offset;
      break;
    }
    offset = next;
  }
  if (!startNode || !endNode) return null;
  const range = line.ownerDocument.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

/**
 * Find in Transcript (`⌘F` and the find button): matches live and saved lines, highlights them
 * with CSS Custom Highlights without mutating the line DOM, and scrolls the active match into view.
 */
export function useTranscriptFind({
  owner,
  container,
  list,
  parts,
  anchors,
  tabId,
  onNavigate,
}: {
  owner: string;
  container: RefObject<HTMLDivElement | null>;
  list: RefObject<HTMLOListElement | null>;
  parts: readonly PartRow[];
  anchors: LineAnchors;
  tabId?: string | null;
  onNavigate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const [current, setCurrent] = useState(0);
  const [navSeq, setNavSeq] = useState(0);
  const lastScrolled = useRef<number>(-1);

  const openFind = useCallback(() => {
    setOpen(true);
    setFocusRequest((count) => count + 1);
    setNavSeq((count) => count + 1);
  }, []);

  const closeFind = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => {
      container.current?.focus({ preventScroll: true });
    });
  }, [container]);

  const findCommand = useMemo(() => ({ open: openFind }), [openFind]);
  useViewerHandle("find", findCommand, tabId);

  const matches = useMemo(
    () => (open ? findTranscriptMatches(parts, query) : []),
    [open, parts, query],
  );

  const bounded = matches.length === 0 ? -1 : Math.min(current, matches.length - 1);

  const onQueryChange = useCallback((next: string) => {
    setQuery(next);
    setCurrent(0);
    setNavSeq((count) => count + 1);
  }, []);

  const step = useCallback(
    (delta: 1 | -1) => {
      if (matches.length === 0) return;
      setCurrent((prev) => {
        const base = prev < 0 || prev >= matches.length ? 0 : prev;
        return (base + delta + matches.length) % matches.length;
      });
      setNavSeq((count) => count + 1);
    },
    [matches.length],
  );

  const paint = useCallback(
    (
      isOpen: boolean,
      found: readonly TranscriptFindMatch[],
      at: number,
    ): { line: HTMLElement; range: Range } | null => {
      const body = list.current;
      for (const marked of body?.querySelectorAll("[data-find-current]") ?? []) {
        marked.removeAttribute("data-find-current");
      }
      if (!isOpen || !body || found.length === 0) {
        activeHighlights.delete(owner);
        syncHighlights();
        return null;
      }
      const lineEls = new Map<string, HTMLElement>();
      for (const el of body.querySelectorAll<HTMLElement>("[data-line]")) {
        if (el.dataset.line) lineEls.set(el.dataset.line, el);
      }
      const all: Range[] = [];
      let current: { line: HTMLElement; range: Range } | null = null;
      for (const [index, match] of found.entries()) {
        const el = lineEls.get(match.lineId);
        const range = el && rangeInLine(el, match.start, match.end);
        if (!el || !range) continue;
        all.push(range);
        if (index === at) current = { line: el, range };
      }
      activeHighlights.set(owner, { all, current: current?.range ?? null });
      syncHighlights();
      if (current) current.line.dataset.findCurrent = "true";
      return current;
    },
    [owner, list],
  );
  useLineAnchor(anchors, "ranges", () => paint(open, matches, bounded));

  useLayoutEffect(() => {
    const shown = paint(open, matches, bounded);
    if (!open || !list.current || matches.length === 0) {
      lastScrolled.current = navSeq;
      return;
    }
    if (!shown || lastScrolled.current === navSeq) return;
    lastScrolled.current = navSeq;
    const scroller = container.current;
    if (!scroller) return;
    onNavigate();
    const rect = shown.range.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (rect.top < view.top + 48 || rect.bottom > view.bottom - 48) {
      scroller.scrollTop += rect.top - view.top - view.height / 3;
    }
  }, [paint, open, matches, bounded, navSeq, list, container, onNavigate]);

  useEffect(
    () => () => {
      activeHighlights.delete(owner);
      syncHighlights();
    },
    [owner],
  );

  return {
    open,
    openFind,
    closeFind,
    barProps: {
      testIdPrefix: "transcript-find",
      tabId,
      query,
      count: matches.length,
      current: bounded,
      searching: false,
      focusRequest,
      onQueryChange,
      onStep: step,
      onClose: closeFind,
    },
  };
}
