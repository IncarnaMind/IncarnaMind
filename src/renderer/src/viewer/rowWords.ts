/**
 * What a row of a file's check card shows of a sentence (#5040): two lines at most, cut around the
 * words its result is about, so that the wrong figure is always among them.
 */
import type { ClaimChange, ClaimCheckAttributes } from "../../../core/api";
import { readClaimChange } from "../../../shared/claimChange";
import { askedWords } from "../../../shared/raisedWords";
import { cellChange } from "../../../shared/rowChange";

interface Stretch {
  start: number;
  end: number;
}

/** What fits on two lines of the card, a Chinese character as wide as two others. */
const ROOM = 78;
/** How much of what stands before those words is kept, where it can't all be. */
const LEAD = 30;

const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uff60]/u;
const FIGURE = /\p{Nd}(?:[\p{Nd}.,]*\p{Nd})?/gu;

const widthOf = (text: string): number =>
  [...text].reduce((width, character) => width + (WIDE.test(character) ? 2 : 1), 0);

const stretchOf = (words: string, part: string | undefined): Stretch | null => {
  const start = part ? words.indexOf(part) : -1;
  return part && start >= 0 ? { start, end: start + part.length } : null;
};

/** Where a change takes words out, without those it writes again before and after them. */
function changedPart(replace: string, written: string): Stretch {
  let start = 0;
  while (start < replace.length && replace[start] === written[start]) start++;
  let end = replace.length;
  let last = written.length;
  while (end > start && last > start && replace[end - 1] === written[last - 1]) {
    end--;
    last--;
  }
  return end > start ? { start, end } : { start: 0, end: replace.length };
}

/** What parts a row's cells on the card. */
export const BETWEEN_CELLS = " · ";

const stretchInCells = (cells: readonly string[], change: ClaimChange): Stretch | null => {
  const found = cellChange(cells, change);
  const at = found && stretchOf(found.cell, found.change.replace);
  if (!at) return null;
  const before = cells.slice(0, found.at).reduce((sum, cell) => sum + cell.length, 0);
  const start = before + found.at * BETWEEN_CELLS.length;
  return { start: start + at.start, end: start + at.end };
};

/**
 * Where `words` say what the check's result is about, `cells` where they are a table row's; null
 * where it is about all of them.
 */
export function lookedAt(
  words: string,
  check: ClaimCheckAttributes,
  cells?: readonly string[] | null,
): Stretch | null {
  const change = readClaimChange(check.change);
  const replaced =
    change && (cells ? stretchInCells(cells, change) : stretchOf(words, change.replace));
  if (change && replaced) {
    const part = changedPart(change.replace, change.with);
    return { start: replaced.start + part.start, end: replaced.start + part.end };
  }
  const parts = check.parts ?? [];
  const wrong =
    parts.length > 1
      ? (parts.find((part) => part.verdict === "contradicted") ??
        parts.find((part) => part.kind === "fact" && part.verdict === "unsupported"))
      : undefined;
  const inPart =
    wrong && stretchOf(words, askedWords(check).slice(wrong.span.start, wrong.span.end));
  if (inPart) return inPart;
  const quotes = [check.evidence, ...parts.flatMap((part) => part.evidence)]
    .flatMap((each) => each?.quote ?? [])
    .join("\n");
  if (quotes === "") return null;
  const figure = [...words.matchAll(FIGURE)].find(([each]) => !quotes.includes(each));
  return figure ? { start: figure.index, end: figure.index + figure[0].length } : null;
}

const WORDS = new Intl.Segmenter(undefined, { granularity: "word" });

/** `words` from near enough to `at` that two lines show it; whole where they show it anyway. */
export function rowWords(words: string, at: Stretch | null): string {
  if (at === null || widthOf(words.slice(0, at.end)) <= ROOM) return words;
  const starts = [...WORDS.segment(words)]
    .filter(({ segment, index }) => index <= at.start && segment.trim() !== "")
    .map(({ index }) => index);
  const from = starts.find((index) => widthOf(words.slice(index, at.start)) <= LEAD) ?? at.start;
  return from === 0 ? words : `…${words.slice(from)}`;
}
