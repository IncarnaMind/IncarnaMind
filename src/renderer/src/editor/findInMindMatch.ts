import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE } from "../../../core/api";
import { foldString, lowerExact } from "../../../shared/findFold";
import { plainSpaces } from "../../../shared/plainSpaces";
import {
  BREAK,
  blockIndexOf,
  isProposedInsertNode,
  type RelativeRange,
  type SearchMode,
  type TextCut,
  wordStartsOf,
} from "./findInMindBlockIndex";

/** How find matches, as the bar offers it (⌘F, ⌥⌘F): Word's Match case and Whole word. */
export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  /** Match only at the start of a word (as search does: "cat" matches "catapult", not "concatenate"). */
  wordStart?: boolean;
  /** Skip unaccepted proposed insertions, matching Note search's accepted text. */
  skipProposed?: boolean;
  /** Skip pending Proposal deletions (`PROPOSAL_DELETE_MARK` and removed Blocks); set when Replace is open. */
  skipDeletes?: boolean;
  /** Match as typed (accents, width and traditional/simplified count); set when Replace is open. */
  exact?: boolean;
  /** Search inside inline footnotes (default true; false for spelling correction). */
  footnotes?: boolean;
}

/** One match: the stretches of text it covers (more than one when marks split it). */
export interface FindMatch {
  from: number;
  to: number;
  parts: readonly { from: number; to: number }[];
}

/** A character a word is made of, for Whole word: Chinese characters are words of their own. */
const WORD_CHAR = /[\p{Script=Latin}\p{Nd}_]/u;
/** A combining mark: an exact match never splits a base letter from an accent that follows it. */
const COMBINING_MARK = /\p{M}/u;

/** A block or inline footnote that holds searchable text runs. */
export const isSearchable = (node: ProseMirrorNode) =>
  node.isTextblock || node.type.name === FOOTNOTE_NODE;

/** The footnote wrapping `pos`, if `pos` is inside one's content. */
export function footnoteAt(
  doc: ProseMirrorNode,
  pos: number,
): { pos: number; node: ProseMirrorNode; id: string | null } | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if ($pos.parent.type.name !== FOOTNOTE_NODE) return null;
  const id = $pos.parent.attrs[BLOCK_ID_ATTRIBUTE];
  return { pos: $pos.before(), node: $pos.parent, id: typeof id === "string" ? id : null };
}

function partsForSpan(
  cuts: readonly TextCut[] | null,
  startIndex: number,
  base: number,
  firstFrom: number,
  lastTo: number,
): { from: number; to: number }[] {
  if (!cuts || cuts.length <= 1) return [{ from: base + firstFrom, to: base + lastTo }];
  const parts: { from: number; to: number }[] = [];
  for (let i = startIndex; i < cuts.length; i++) {
    const cut = cuts[i] as TextCut;
    if (cut.end <= firstFrom) continue;
    if (cut.offset >= lastTo) break;
    const from = Math.max(firstFrom, cut.offset);
    const to = Math.min(lastTo, cut.end);
    if (to > from) parts.push({ from: base + from, to: base + to });
  }
  return parts.length > 0 ? parts : [{ from: base + firstFrom, to: base + lastTo }];
}

function searchBlock(
  block: ProseMirrorNode,
  blockPos: number,
  needle: string,
  needleHasBreak: boolean,
  mode: SearchMode,
  wholeWord: boolean,
  wordStart: boolean,
  skipProposed: boolean,
  matches: FindMatch[],
  hiddenInline?: readonly RelativeRange[],
): void {
  const index = blockIndexOf(block, mode, skipProposed, hiddenInline);
  const { text } = index;
  if (text.length < needle.length) return;
  const base = blockPos + 1;
  const nLen = needle.length;
  const firstWord = wholeWord && WORD_CHAR.test(needle[0] ?? "");
  const lastWord = wholeWord && WORD_CHAR.test(needle[nLen - 1] ?? "");
  let wordStarts: Set<number> | null = null;
  const atWordStart = (at: number): boolean => {
    if (!wordStart) return true;
    wordStarts ??= wordStartsOf(block, index, skipProposed, hiddenInline);
    return wordStarts.has(at);
  };

  if (index.simple) {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      const end = at + nLen;
      if (mode !== "folded" && end < text.length && COMBINING_MARK.test(text[end] ?? "")) continue;
      if (!atWordStart(at)) continue;
      if (wholeWord) {
        if (firstWord && at > 0 && WORD_CHAR.test(text[at - 1] ?? "")) continue;
        if (lastWord && end < text.length && WORD_CHAR.test(text[end] ?? "")) continue;
      }
      const from = base + at;
      const to = base + end;
      matches.push({ from, to, parts: [{ from, to }] });
    }
    return;
  }

  const fromArr = index.from as Int32Array;
  const toArr = index.to as Int32Array;
  const cuts = index.cuts;
  let cutAt = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const end = at + nLen;
    if (needleHasBreak) {
      let broken = false;
      for (let k = at; k < end; k++) {
        if ((fromArr[k] ?? -1) < 0) {
          broken = true;
          break;
        }
      }
      if (broken) continue;
    }
    if (mode !== "folded" && end < text.length && COMBINING_MARK.test(text[end] ?? "")) continue;
    const firstFrom = fromArr[at] ?? -1;
    const lastTo = toArr[end - 1] ?? -1;
    // Never start or end inside a single original character whose folding expanded (e.g. "ﬁ" -> "fi").
    if ((at > 0 && fromArr[at - 1] === firstFrom) || (end < text.length && toArr[end] === lastTo)) {
      continue;
    }
    if (!atWordStart(at)) continue;
    if (wholeWord) {
      if (firstWord && at > 0 && WORD_CHAR.test(text[at - 1] ?? "")) continue;
      if (lastWord && end < text.length && WORD_CHAR.test(text[end] ?? "")) continue;
    }
    if (cuts && cuts.length > 1) {
      while (cutAt < cuts.length && (cuts[cutAt]?.end ?? 0) <= firstFrom) cutAt++;
    }
    const parts = partsForSpan(cuts, cutAt, base, firstFrom, lastTo);
    matches.push({ from: base + firstFrom, to: base + lastTo, parts });
  }
}

function walkMatches(
  root: ProseMirrorNode,
  rootPos: number,
  query: string,
  options: FindOptions,
  hidden: readonly { from: number; to: number }[],
): FindMatch[] {
  const mode: SearchMode =
    options.matchCase === true ? "exactRaw" : options.exact === true ? "exactLower" : "folded";
  const spaced = plainSpaces(query);
  const needle =
    mode === "exactRaw" ? spaced : mode === "exactLower" ? lowerExact(spaced) : foldString(spaced);
  if (needle.length === 0) return [];
  const needleHasBreak = needle.includes(BREAK);
  const wholeWord = options.wholeWord === true;
  const wordStart = options.wordStart === true;
  const skipProposed = options.skipProposed === true;
  const includeFootnotes = options.footnotes !== false;
  const hasHidden = hidden.length > 0;
  const matches: FindMatch[] = [];
  let hasFootnoteMatch = false;

  const inlineHiddenFor = (pos: number, size: number): RelativeRange[] | undefined => {
    if (!hasHidden) return undefined;
    const start = pos + 1;
    const end = pos + size - 1;
    let out: RelativeRange[] | undefined;
    for (const range of hidden) {
      if (range.from >= end || range.to <= start) continue;
      out ??= [];
      out.push({ from: Math.max(range.from, start) - start, to: Math.min(range.to, end) - start });
    }
    return out;
  };

  const visit = (node: ProseMirrorNode, pos: number): boolean => {
    if (hasHidden && hidden.some((range) => pos >= range.from && pos < range.to)) return false;
    if (skipProposed && isProposedInsertNode(node)) return false;
    if (node.type.name === FOOTNOTE_NODE) {
      if (!includeFootnotes) return false;
      const before = matches.length;
      searchBlock(
        node,
        pos,
        needle,
        needleHasBreak,
        mode,
        wholeWord,
        wordStart,
        skipProposed,
        matches,
        inlineHiddenFor(pos, node.nodeSize),
      );
      if (matches.length > before) hasFootnoteMatch = true;
      return false;
    }
    if (!node.isTextblock) return true;
    searchBlock(
      node,
      pos,
      needle,
      needleHasBreak,
      mode,
      wholeWord,
      wordStart,
      skipProposed,
      matches,
      inlineHiddenFor(pos, node.nodeSize),
    );
    return includeFootnotes;
  };

  if (rootPos >= 0 && !visit(root, rootPos)) return matches;
  const childBase = rootPos >= 0 ? rootPos + 1 : 0;
  root.descendants((node, pos) => visit(node, childBase + pos));
  if (hasFootnoteMatch) matches.sort((a, b) => a.from - b.from || a.to - b.to);
  return matches;
}

/** Matches `query` inside one top-level Block (and any footnotes or nested textblocks in it). */
export function findMatchesInBlock(
  block: ProseMirrorNode,
  blockPos: number,
  query: string,
  options: FindOptions = {},
): FindMatch[] {
  return walkMatches(block, blockPos, query, options, []);
}

/**
 * Every place `query` occurs in the document's text (including inside footnotes unless `footnotes`
 * is false), in order. Find alone folds case, width, accents and traditional/simplified variants;
 * with `matchCase` or `exact` (Replace open, spelling), accents, width and traditional forms count
 * as typed. Any kind of space matches any other. A node in the text, a Citation among them, breaks
 * a match. What the page hides (My notes, `hidden`) isn't searched.
 */
export function findMatches(
  doc: ProseMirrorNode,
  query: string,
  options: FindOptions = {},
  hidden: readonly { from: number; to: number }[] = [],
): FindMatch[] {
  return walkMatches(doc, -1, query, options, hidden);
}
