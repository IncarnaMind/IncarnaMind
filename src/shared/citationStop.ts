/**
 * Where a Citation goes in its sentence: before the sentence's closing punctuation, after the
 * Citations already there ("…in the quarter[1][2]."). Every way a Citation enters a Note asks
 * here: the card's adds, a pick, a fix, a check's own landing, replies, answers, and Markdown an
 * AI wrote, where a Citation put after the stop ("…in the quarter.[1]") is that sentence's, as
 * `sentenceSpans` reads it, and stands before the stop. Pure: the core and the window share it.
 */
import {
  CITATION_NODE,
  type CitationCheck,
  type CitationLocation,
  type CitedArea,
} from "../core/api";
import type { NodeJSON } from "./blockJson";
import { sameContent } from "./citationOverlap";
import { citationAttributesOf } from "./citations";
import { INLINE_NODE, sentenceSpans } from "./sentences";
import { isCjk, normaliseText } from "./text";

const CLOSING = /[\s.!?。！？…;；:："'”’)）\]】」』]+$/u;
const CLOSING_AFTER_CHIPS = /["'”’)）\]】」』]/u;
const TAIL = new RegExp(
  `[\\s${INLINE_NODE}]*${INLINE_NODE}[\\s${INLINE_NODE}"'”’)）\\]】」』]*$`,
  "u",
);
const SENTENCE_STOP = /[.!?。！？…]/u;
const STOP_ABBREVIATION =
  /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|sr|jr|vs|etc|fig|no|inc|ltd|co|corp|p|pp|e\.g|i\.e|u\.s)\.$/iu;
const LIST_NUMBER_STOP = /^\s*\d+\.$/u;
const NEXT_SENTENCE_NUMBER = /^[([“"'-]?\d/u;
const CITATION_LIST_COMMA = /^[,，、]$/u;
const HORIZONTAL_SPACE = /[^\S\r\n]/u;
/** A space between a Citation and the punctuation after it is not kept (#612). */
const PUNCTUATION_AFTER_CITATION = /^[.,;:!?)\]。，、；：！？）”’】」』]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

const PENDING_CHECKS: ReadonlySet<CitationCheck> = new Set(["checking", "not-checked"]);
const WARNING_CHECKS: ReadonlySet<CitationCheck> = new Set([
  "not-found",
  "unsupported",
  "contradicted",
  "cant-check",
]);

interface CitedTarget {
  documentId: string | null;
  contentHash: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  location: CitationLocation | null;
  quote: string | null;
}

function placeOf(attributes: Record<string, unknown> | undefined): CitedTarget {
  const { documentId, contentHash, pageFrom, pageTo, location, quote } = citationAttributesOf(
    attributes ?? {},
  );
  return {
    documentId: documentId ?? null,
    contentHash: contentHash ?? null,
    pageFrom: pageFrom ?? null,
    pageTo: pageTo ?? null,
    location: location ?? null,
    quote: quote ?? null,
  };
}

function normaliseQuote(quote: string | null): string {
  return normaliseText(quote ?? "")
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function containsWholeQuote(wider: string, narrower: string): boolean {
  if (wider === narrower) return true;
  if (narrower.length === 0 || narrower.length > wider.length) return false;
  let from = 0;
  while (from <= wider.length - narrower.length) {
    const at = wider.indexOf(narrower, from);
    if (at === -1) return false;
    const before = at > 0 ? wider.charAt(at - 1) : "";
    const after = at + narrower.length < wider.length ? wider.charAt(at + narrower.length) : "";
    const first = narrower.charAt(0);
    const last = narrower.charAt(narrower.length - 1);
    const leftOk = !before || !WORD_CHAR.test(before) || isCjk(before) || isCjk(first);
    const rightOk = !after || !WORD_CHAR.test(after) || isCjk(after) || isCjk(last);
    if (leftOk && rightOk) return true;
    from = at + 1;
  }
  return false;
}

function coversPages(cover: CitedTarget, target: CitedTarget): boolean {
  if (cover.pageFrom === null && target.pageFrom === null) return true;
  if (cover.pageFrom === null || target.pageFrom === null) return false;
  const coverTo = cover.pageTo ?? cover.pageFrom;
  const targetTo = target.pageTo ?? target.pageFrom;
  return cover.pageFrom <= target.pageFrom && coverTo >= targetTo;
}

function areaOf(location: CitationLocation): CitedArea | undefined {
  return "area" in location ? location.area : undefined;
}

function sameArea(a: CitedArea | undefined, b: CitedArea | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function coversSpan(
  cover: { from: number; to: number } | undefined,
  target: { from: number; to: number } | undefined,
): boolean {
  if (cover === undefined) return true;
  if (target === undefined) return false;
  return cover.from <= target.from && cover.to >= target.to;
}

function coversLocation(cover: CitationLocation | null, target: CitationLocation | null): boolean {
  // No stored Location means the whole Document (e.g. a plain file or pre-Location Citation),
  // which covers any specific Location in it; a specific Location never drops a whole-Document one.
  if (cover === null) return true;
  if (target === null) return false;
  if (cover.kind !== target.kind) return false;
  if (!sameArea(areaOf(cover), areaOf(target))) return false;
  switch (cover.kind) {
    case "page":
      return (
        target.kind === "page" &&
        cover.from <= target.from &&
        cover.to >= target.to &&
        coversSpan(cover.lines, target.lines)
      );
    case "slide":
      return target.kind === "slide" && cover.from <= target.from && cover.to >= target.to;
    case "lines":
      return target.kind === "lines" && cover.from <= target.from && cover.to >= target.to;
    case "time":
      return (
        target.kind === "time" &&
        cover.from <= target.from &&
        cover.to >= target.to &&
        (cover.speaker ?? "") === (target.speaker ?? "")
      );
    case "screen":
      return (
        target.kind === "screen" &&
        cover.at === target.at &&
        cover.screen === target.screen &&
        cover.from <= target.from &&
        cover.to >= target.to
      );
    case "rows":
      return (
        target.kind === "rows" &&
        (cover.sheet ?? null) === (target.sheet ?? null) &&
        cover.from <= target.from &&
        cover.to >= target.to
      );
    case "section":
      return (
        target.kind === "section" &&
        (cover.heading ?? null) === (target.heading ?? null) &&
        Boolean(cover.start) === Boolean(target.start) &&
        Boolean(cover.notes) === Boolean(target.notes) &&
        (cover.figure ?? null) === (target.figure ?? null) &&
        (cover.comment === undefined) === (target.comment === undefined) &&
        (cover.comment?.author ?? null) === (target.comment?.author ?? null) &&
        coversSpan(cover.paragraphs, target.paragraphs)
      );
    case "properties":
      return (
        target.kind === "properties" &&
        cover.property === target.property &&
        cover.value === target.value
      );
    case "library":
      return (
        target.kind === "library" &&
        JSON.stringify(cover.source) === JSON.stringify(target.source) &&
        JSON.stringify(cover.fact) === JSON.stringify(target.fact)
      );
  }
}

function checkCovers(
  cover: Record<string, unknown> | undefined,
  target: Record<string, unknown> | undefined,
): boolean {
  const coverAttrs = citationAttributesOf(cover ?? {});
  const targetAttrs = citationAttributesOf(target ?? {});
  const coverCheck: CitationCheck = coverAttrs.check ?? "not-checked";
  const targetCheck: CitationCheck = targetAttrs.check ?? "not-checked";
  if (WARNING_CHECKS.has(targetCheck)) return false;
  const targetPending = PENDING_CHECKS.has(targetCheck);
  const coverSettled = !PENDING_CHECKS.has(coverCheck);
  if (coverCheck !== targetCheck && !(targetPending && coverSettled)) return false;
  const targetUnsure = targetAttrs.unsure ?? [];
  if (targetUnsure.length > 0) {
    const coverUnsure = new Set(coverAttrs.unsure ?? []);
    if (targetUnsure.some((word) => !coverUnsure.has(word))) return false;
  }
  const targetVerdict = (targetAttrs.verdict ?? "").trim();
  if (targetVerdict !== "" && (coverAttrs.verdict ?? "").trim() !== targetVerdict) return false;
  const targetVerdictDocs = targetAttrs.verdictDocuments ?? [];
  if (targetVerdictDocs.length > 0) {
    const coverVerdictDocs = new Set(coverAttrs.verdictDocuments ?? []);
    if (targetVerdictDocs.some((id) => !coverVerdictDocs.has(id))) return false;
  }
  return true;
}

/**
 * Whether `cover` strictly covers `target`: same Document content and version (including a
 * byte-for-byte copy with matching `contentHash`), same or wider place and Location, same or
 * wider quote, and matching check state (or `target` is still pending and `cover` has settled),
 * without dropping any warning state, `unsure` words, `verdict`, or `verdictDocuments` that
 * `cover` does not carry. Two different quotes from the same page, or distinct Locations (e.g.
 * timestamps), never cover each other.
 */
export function citedAttributesCover(
  cover: Record<string, unknown> | undefined,
  target: Record<string, unknown> | undefined,
): boolean {
  const a = placeOf(cover);
  const b = placeOf(target);
  if (!sameContent(a, b)) return false;
  if (b.contentHash !== null && a.contentHash !== b.contentHash) return false;
  if (!coversPages(a, b)) return false;
  if (!coversLocation(a.location, b.location)) return false;
  const quoteA = normaliseQuote(a.quote);
  const quoteB = normaliseQuote(b.quote);
  if (quoteA === "" || quoteB === "") {
    if (quoteA !== quoteB) return false;
  } else if (!containsWholeQuote(quoteA, quoteB)) {
    return false;
  }
  return checkCovers(cover, target);
}

/**
 * Drops every item in `items` that another item in `items` strictly covers (keeping the earlier
 * or wider/settled one), using the same strict-coverage dominance rule as `citationsBeforeTheStop`.
 */
export function dedupeCoveredCitations<T>(
  items: readonly T[],
  covers: (cover: T, target: T) => boolean,
): T[] {
  const dropped = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    const target = items[i];
    if (target === undefined) continue;
    for (let j = 0; j < items.length; j++) {
      if (j === i || dropped.has(j)) continue;
      const cover = items[j];
      if (cover === undefined) continue;
      if (covers(cover, target) && (!covers(target, cover) || j < i)) {
        dropped.add(i);
        break;
      }
    }
  }
  return items.filter((_, index) => !dropped.has(index));
}

/** How many characters at the end of `words` are closing punctuation, with the spaces among and after it. */
const citationClosingLength = (words: string): number => CLOSING.exec(words)?.[0].length ?? 0;

/**
 * Where the closing punctuation of a sentence's `words` (an inline node being one U+FFFC) starts,
 * and where the inline nodes after it start; null when none stands after its stop. Closing quotes
 * and brackets after those inline nodes are allowed. Inline nodes at the end of a sentence with
 * no stop ("a total of 5[=1]", "Note: [1]") are its own words, not after anything.
 */
function stopOf(words: string): { stop: number; after: number } | null {
  const tail = TAIL.exec(words)?.[0] ?? "";
  if (!tail.includes(INLINE_NODE)) return null;
  const head = words.slice(0, words.length - tail.length);
  if (LIST_NUMBER_STOP.test(head)) return null;
  const closing = citationClosingLength(head);
  if (!SENTENCE_STOP.test(head.slice(head.length - closing))) return null;
  return { stop: head.length - closing, after: head.length };
}

/**
 * How many characters back from the end of a sentence's `words` (an inline node being one
 * U+FFFC) a Citation of it goes: before its closing punctuation, and before the spaces at its end.
 * A Citation already after the stop ("…quarter. [1]") stays where it is, and the new one goes
 * before the stop, not after that one.
 */
export function citationBackstep(words: string): number {
  const found = stopOf(words);
  return found ? words.length - found.stop : citationClosingLength(words);
}

/** One character of a text node, or one inline node, of a Block's content. */
type Unit = { char: string; marks: string; code: boolean } | { node: NodeJSON };

const isNode = (unit: Unit | undefined): unit is { node: NodeJSON } =>
  unit !== undefined && "node" in unit;

const isCitation = (unit: Unit | undefined): unit is { node: NodeJSON } =>
  isNode(unit) && unit.node.type === CITATION_NODE;

/** What `citationsBeforeTheStop` leaves alone, and what it takes for a repeat. */
export interface CitationPlacing {
  /** Whether a Citation may move: the new ones. Every one, when it isn't given. */
  moves?: (citation: NodeJSON) => boolean;
  /**
   * Whether the Note already held this Citation before this write: a new Citation covered by one
   * goes wherever it stands, while two of the Note's own never drop each other. Defaults to
   * `!moves(citation)`.
   */
  own?: (citation: NodeJSON) => boolean;
  /** Whether `held`, a Citation the sentence has, strictly covers `moved`. */
  repeats?: (moved: NodeJSON, held: NodeJSON) => boolean;
}

/**
 * A Block's inline content with the Citations that stand after a sentence's stop put before it,
 * after those there, a Citation taken out (`dropped`) wherever another Citation in its sentence
 * strictly covers it (before or after the stop, keeping the earlier or wider/stronger one), and
 * spaces between side-by-side Citations or between a Citation and closing punctuation closed up.
 * A Citation right after the stop, with spaces or closing quotes/brackets around it, is that
 * sentence's, as `sentenceSpans` reads it. One inside the next sentence is the next sentence's,
 * and isn't touched; nor is a Citation `moves` doesn't name, the words, or anything past a line
 * break.
 */
export function citationsBeforeTheStop(
  content: readonly NodeJSON[],
  placing: CitationPlacing = {},
): { content: NodeJSON[]; dropped: NodeJSON[]; moved: NodeJSON[] } {
  if (!content.some((node) => node.type === CITATION_NODE)) {
    return { content: [...content], dropped: [], moved: [] };
  }
  const units: Unit[] = [];
  let text = "";
  for (const node of content) {
    if (node.type !== "text") {
      units.push({ node });
      text += node.type === "hardBreak" ? "\n" : INLINE_NODE;
      continue;
    }
    const marks = JSON.stringify(node.marks ?? []);
    // Code is no sentence: its stops end nothing.
    const code = node.marks?.some((mark) => mark.type === "code") ?? false;
    const words = node.text ?? "";
    for (let at = 0; at < words.length; at++) {
      const char = words.charAt(at);
      units.push({ char, marks, code });
      text += code ? "x" : char;
    }
  }
  const dropped: NodeJSON[] = [];
  const moved: NodeJSON[] = [];
  const moves = placing.moves ?? (() => true);
  const isOwn = placing.own ?? ((node: NodeJSON) => !moves(node));
  // Include any leading Citations before the first word, and handle Citation-only blocks (e.g. a
  // table's Source cell) where `sentenceSpans` finds no prose sentences. Also split spans where
  // `Intl.Segmenter` merges two sentences because the next one starts with a number/symbol
  // followed by lowercase words ("…air-locks. [1] 46 legacy probes.").
  const rawSpans = sentenceSpans(text);
  const baseSpans =
    rawSpans.length === 0
      ? [{ from: 0, to: text.length }]
      : rawSpans.map((span, index) => (index === 0 ? { from: 0, to: span.to } : span));
  const spans: { from: number; to: number }[] = [];
  for (const span of baseSpans) {
    let segmentStart = span.from;
    for (let at = span.from; at < span.to; at++) {
      if (isNode(units[at]) || !SENTENCE_STOP.test(text.charAt(at))) continue;
      const lineStart = Math.max(segmentStart, text.lastIndexOf("\n", at - 1) + 1);
      const beforeStop = text.slice(lineStart, at + 1);
      if (
        !WORD_CHAR.test(beforeStop) ||
        STOP_ABBREVIATION.test(beforeStop) ||
        LIST_NUMBER_STOP.test(beforeStop)
      ) {
        continue;
      }
      let scan = at + 1;
      while (
        scan < span.to &&
        !isNode(units[scan]) &&
        CLOSING_AFTER_CHIPS.test(text.charAt(scan))
      ) {
        scan++;
      }
      let lastCiteEnd = -1;
      let cursor = scan;
      while (cursor < span.to) {
        if (isCitation(units[cursor])) {
          lastCiteEnd = cursor + 1;
          cursor++;
          continue;
        }
        if (!isNode(units[cursor]) && HORIZONTAL_SPACE.test(text.charAt(cursor))) {
          cursor++;
          continue;
        }
        break;
      }
      if (lastCiteEnd === -1) continue;
      let endOfRun = lastCiteEnd;
      while (
        endOfRun < span.to &&
        !isNode(units[endOfRun]) &&
        CLOSING_AFTER_CHIPS.test(text.charAt(endOfRun))
      ) {
        endOfRun++;
      }
      let nextStart = endOfRun;
      while (
        nextStart < span.to &&
        !isNode(units[nextStart]) &&
        HORIZONTAL_SPACE.test(text.charAt(nextStart))
      ) {
        nextStart++;
      }
      if (
        nextStart === endOfRun ||
        nextStart >= span.to ||
        text.charAt(nextStart) === "\n" ||
        !NEXT_SENTENCE_NUMBER.test(text.slice(nextStart, span.to))
      ) {
        continue;
      }
      spans.push({ from: segmentStart, to: endOfRun });
      segmentStart = nextStart;
      at = nextStart - 1;
    }
    if (segmentStart < span.to) spans.push({ from: segmentStart, to: span.to });
  }
  // The last sentence first, so what is taken out and put in leaves the places of the earlier ones.
  for (const span of spans.reverse()) {
    const found = stopOf(text.slice(span.from, span.to));
    const run = found ? span.from + found.after : span.to;
    const positions: number[] = [];
    for (let at = span.from; at < span.to; at++) {
      if (isCitation(units[at])) positions.push(at);
    }
    if (positions.length === 0) continue;

    const coveredBy = (targetAt: number, coverAt: number): boolean => {
      if (text.slice(Math.min(targetAt, coverAt), Math.max(targetAt, coverAt)).includes("\n")) {
        return false;
      }
      const target = units[targetAt];
      const cover = units[coverAt];
      if (!isCitation(target) || !isCitation(cover)) return false;
      return placing.repeats?.(target.node, cover.node) ?? false;
    };

    const droppedPositions = new Set<number>();
    if (placing.repeats) {
      // Pass 1: a non-own Citation covered by any of the Note's own Citations in this sentence goes.
      for (const at of positions) {
        const unit = units[at];
        if (!isCitation(unit) || isOwn(unit.node)) continue;
        const hitsOwn = positions.some((other) => {
          if (other === at) return false;
          const each = units[other];
          return isCitation(each) && isOwn(each.node) && coveredBy(at, other);
        });
        if (hitsOwn) droppedPositions.add(at);
      }
      // Pass 2: among remaining non-own Citations (before or after the stop), drop any strictly
      // covered by a wider/settled or earlier surviving Citation.
      for (const at of positions) {
        if (droppedPositions.has(at)) continue;
        const unit = units[at];
        if (!isCitation(unit) || isOwn(unit.node)) continue;
        const dominated = positions.some((other) => {
          if (other === at || droppedPositions.has(other)) return false;
          const each = units[other];
          if (!isCitation(each) || isOwn(each.node)) return false;
          return coveredBy(at, other) && (!coveredBy(other, at) || other < at);
        });
        if (dominated) droppedPositions.add(at);
      }
    }

    const put: NodeJSON[] = [];
    const gone = new Set<number>();
    const takeOut = (at: number, isDropped: boolean) => {
      gone.add(at);
      // The spaces before it go with it, or the stop, or the words after it, would be set apart.
      const limit = at >= run ? run : span.from;
      let before = at - 1;
      for (; before >= limit; before--) {
        if (isNode(units[before]) || !/\s/u.test(text.charAt(before))) break;
        gone.add(before);
      }
      // Dropping a repeat from a comma-separated Citation list ("[1], [1], [1]") removes its
      // separator comma too rather than leaving orphaned commas ("[1],,,.").
      if (isDropped) {
        const commaUnit = units[before];
        if (
          before >= limit &&
          commaUnit &&
          !isNode(commaUnit) &&
          !commaUnit.code &&
          CITATION_LIST_COMMA.test(commaUnit.char)
        ) {
          let prevNonSpace = before - 1;
          while (
            prevNonSpace >= limit &&
            !isNode(units[prevNonSpace]) &&
            HORIZONTAL_SPACE.test(text.charAt(prevNonSpace))
          ) {
            prevNonSpace--;
          }
          if (isCitation(units[prevNonSpace])) {
            gone.add(before);
            for (let space = before - 1; space > prevNonSpace; space--) gone.add(space);
          }
        } else if (before < limit || !isCitation(units[before])) {
          let afterComma = at + 1;
          while (
            afterComma < span.to &&
            !isNode(units[afterComma]) &&
            HORIZONTAL_SPACE.test(text.charAt(afterComma))
          ) {
            afterComma++;
          }
          const trailingComma = units[afterComma];
          if (
            trailingComma &&
            !isNode(trailingComma) &&
            !trailingComma.code &&
            CITATION_LIST_COMMA.test(trailingComma.char)
          ) {
            let afterSpace = afterComma + 1;
            while (
              afterSpace < span.to &&
              !isNode(units[afterSpace]) &&
              HORIZONTAL_SPACE.test(text.charAt(afterSpace))
            ) {
              afterSpace++;
            }
            if (isCitation(units[afterSpace])) {
              for (let idx = at + 1; idx <= afterComma; idx++) gone.add(idx);
            }
          }
        }
      }
      // Dropping at the start of the sentence leaves no leading spaces.
      if (at === span.from) {
        for (let after = at + 1; after < span.to; after++) {
          if (isNode(units[after]) || !HORIZONTAL_SPACE.test(text.charAt(after))) break;
          gone.add(after);
        }
      }
      // Moving/dropping a chip after the stop leaves no stray spaces before a closing quote/bracket.
      if (at >= run) {
        let after = at + 1;
        while (
          after < span.to &&
          !isNode(units[after]) &&
          HORIZONTAL_SPACE.test(text.charAt(after))
        ) {
          after++;
        }
        if (
          after > at + 1 &&
          after < span.to &&
          !isNode(units[after]) &&
          CLOSING_AFTER_CHIPS.test(text.charAt(after))
        ) {
          for (let space = at + 1; space < after; space++) gone.add(space);
        }
      }
    };

    for (const at of positions) {
      const unit = units[at];
      if (!isCitation(unit)) continue;
      if (droppedPositions.has(at)) {
        dropped.push(unit.node);
        takeOut(at, true);
        continue;
      }
      if (!moves(unit.node)) continue;
      const afterStop = found !== null && at >= run && !text.slice(run, at).includes("\n");
      if (!afterStop) continue;
      put.push(unit.node);
      takeOut(at, false);
    }

    if (put.length === 0 && gone.size === 0) continue;
    moved.push(...put);
    const stop = found ? span.from + found.stop : -1;
    const rest: Unit[] = [];
    for (let at = span.from; at < units.length; at++) {
      if (at === stop) rest.push(...put.map((node): Unit => ({ node })));
      const unit = units[at];
      if (unit && !gone.has(at)) rest.push(unit);
    }
    units.splice(span.from, units.length - span.from, ...rest);
  }

  // Citations side by side stand together, punctuation touches a movable Citation before it
  // (#612), and repeated spaces right before a movable Citation collapse to one.
  const closed: Unit[] = [];
  for (let at = 0; at < units.length; at++) {
    const unit = units[at];
    if (!unit) continue;
    const prev = closed.at(-1);
    if (!isNode(unit) && !unit.code && HORIZONTAL_SPACE.test(unit.char)) {
      let end = at;
      while (end < units.length) {
        const next = units[end];
        if (!next || isNode(next) || next.code || !HORIZONTAL_SPACE.test(next.char)) break;
        end++;
      }
      const after = units[end];
      if (isCitation(prev)) {
        const betweenCitations = isCitation(after) && (moves(prev.node) || moves(after.node));
        const beforePunctuation =
          moves(prev.node) &&
          after !== undefined &&
          !isNode(after) &&
          !after.code &&
          PUNCTUATION_AFTER_CITATION.test(after.char);
        if (betweenCitations || beforePunctuation) {
          at = end - 1;
          continue;
        }
      } else if (
        end - at > 1 &&
        prev !== undefined &&
        (isNode(prev) ? prev.node.type !== "hardBreak" : prev.char !== "\n") &&
        isCitation(after) &&
        moves(after.node)
      ) {
        closed.push(unit);
        at = end - 1;
        continue;
      }
    }
    closed.push(unit);
  }

  const merged: NodeJSON[] = [];
  let open: { marks: string; text: string } | null = null;
  const flush = () => {
    if (!open) return;
    const marks = JSON.parse(open.marks) as NodeJSON["marks"];
    merged.push({ type: "text", text: open.text, ...(marks && marks.length > 0 ? { marks } : {}) });
    open = null;
  };
  for (const unit of closed) {
    if (isNode(unit)) {
      flush();
      merged.push(unit.node);
    } else if (open && open.marks === unit.marks) open.text += unit.char;
    else {
      flush();
      open = { marks: unit.marks, text: unit.char };
    }
  }
  flush();
  return { content: merged, dropped, moved };
}

const defaultRepeats = (moved: NodeJSON, held: NodeJSON): boolean =>
  held.type === CITATION_NODE && citedAttributesCover(held.attrs, moved.attrs);

/**
 * Applies `citationsBeforeTheStop` through every Block in `blocks` (lists, tables, headings,
 * block quotes and paragraphs, skipping code blocks), dropping strictly covered repeats by
 * default.
 */
export function placeCitationsInBlocks(
  blocks: readonly NodeJSON[],
  placing: CitationPlacing = {},
): { blocks: NodeJSON[]; dropped: NodeJSON[] } {
  const options: CitationPlacing = { repeats: defaultRepeats, ...placing };
  const dropped: NodeJSON[] = [];
  const visit = (node: NodeJSON): NodeJSON => {
    if (!node.content || node.type === "codeBlock") return node;
    const placed = citationsBeforeTheStop(node.content, options);
    dropped.push(...placed.dropped);
    return { ...node, content: placed.content.map(visit) };
  };
  return { blocks: blocks.map(visit), dropped };
}
