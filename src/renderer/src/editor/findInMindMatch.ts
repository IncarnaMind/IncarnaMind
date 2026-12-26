import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE } from "../../../core/api";
import { foldString, foldWithPositions, lowerExact } from "../../../shared/findFold";
import { plainSpaces } from "../../../shared/plainSpaces";

/** How find matches, as the bar offers it (⌘F, ⌥⌘F): Word's Match case and Whole word. */
export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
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

/** Stands between text that has a node between it, so a match never runs across one. */
const BREAK = "\u0000";

type SearchMode = "folded" | "exactLower" | "exactRaw";

interface TextCut {
  readonly offset: number;
  readonly end: number;
}

interface BlockIndex {
  text: string;
  /** True when the block has one text run starting at offset 0 with 1:1 UTF-16 offsets. */
  simple: boolean;
  /** Relative offsets inside `block.content` (`null` when `simple` is true). */
  from: Int32Array | null;
  to: Int32Array | null;
  /** Text-node boundaries inside `block.content`, for splitting a match's `parts` across marks. */
  cuts: readonly TextCut[] | null;
}

/** Per-block caches (ProseMirror blocks are immutable), keeping raw/exact apart from folded. */
const blockFoldedCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactLowerCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactRawCache = new WeakMap<ProseMirrorNode, BlockIndex>();

function buildBlockIndex(block: ProseMirrorNode, mode: SearchMode): BlockIndex {
  if (block.childCount === 0) {
    return { text: "", simple: true, from: null, to: null, cuts: null };
  }
  if (block.childCount === 1 && block.firstChild?.isText) {
    const raw = plainSpaces(block.firstChild.text ?? "");
    if (mode === "exactRaw") return { text: raw, simple: true, from: null, to: null, cuts: null };
    if (mode === "exactLower") {
      return { text: lowerExact(raw), simple: true, from: null, to: null, cuts: null };
    }
    const folded = foldWithPositions(raw);
    if (folded.from === null || folded.to === null) {
      return { text: folded.text, simple: true, from: null, to: null, cuts: null };
    }
    return {
      text: folded.text,
      simple: false,
      from: Int32Array.from(folded.from),
      to: Int32Array.from(folded.to),
      cuts: null,
    };
  }

  // Group contiguous text runs (no inline node between them) before folding so a combining accent
  // in a styled run after a plain letter folds with its base letter (#5248).
  const stretches: { start: number; raw: string }[] = [];
  const cuts: TextCut[] = [];
  let prevEnd = -1;
  block.forEach((child, offset) => {
    if (!child.isText || !child.text) return;
    const raw = plainSpaces(child.text);
    const end = offset + child.nodeSize;
    cuts.push({ offset, end });
    const current = stretches.at(-1);
    if (current && prevEnd === offset) current.raw += raw;
    else stretches.push({ start: offset, raw });
    prevEnd = end;
  });

  if (stretches.length === 0) return { text: "", simple: true, from: null, to: null, cuts: null };

  const chunks: { text: string; start: number; from: number[] | null; to: number[] | null }[] = [];
  let total = 0;
  for (let s = 0; s < stretches.length; s++) {
    if (s > 0) {
      chunks.push({ text: BREAK, start: -1, from: null, to: null });
      total += 1;
    }
    const stretch = stretches[s] as (typeof stretches)[number];
    if (mode === "exactRaw") {
      chunks.push({ text: stretch.raw, start: stretch.start, from: null, to: null });
      total += stretch.raw.length;
    } else if (mode === "exactLower") {
      const text = lowerExact(stretch.raw);
      chunks.push({ text, start: stretch.start, from: null, to: null });
      total += text.length;
    } else {
      const folded = foldWithPositions(stretch.raw);
      chunks.push({ text: folded.text, start: stretch.start, from: folded.from, to: folded.to });
      total += folded.text.length;
    }
  }

  if (total === 0) return { text: "", simple: true, from: null, to: null, cuts: null };
  const from = new Int32Array(total);
  const to = new Int32Array(total);
  const parts: string[] = new Array(chunks.length);
  let cursor = 0;
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c] as (typeof chunks)[number];
    parts[c] = chunk.text;
    const len = chunk.text.length;
    if (chunk.start < 0) {
      from[cursor] = -1;
      to[cursor] = -1;
      cursor += len;
    } else if (chunk.from !== null && chunk.to !== null) {
      for (let i = 0; i < len; i++) {
        from[cursor] = chunk.start + (chunk.from[i] ?? 0);
        to[cursor] = chunk.start + (chunk.to[i] ?? 0);
        cursor++;
      }
    } else {
      for (let i = 0; i < len; i++) {
        from[cursor] = chunk.start + i;
        to[cursor] = chunk.start + i + 1;
        cursor++;
      }
    }
  }
  return { text: parts.join(""), simple: false, from, to, cuts };
}

function blockIndexOf(block: ProseMirrorNode, mode: SearchMode): BlockIndex {
  const cache =
    mode === "exactRaw"
      ? blockExactRawCache
      : mode === "exactLower"
        ? blockExactLowerCache
        : blockFoldedCache;
  const cached = cache.get(block);
  if (cached) return cached;
  const built = buildBlockIndex(block, mode);
  cache.set(block, built);
  return built;
}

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
  base: number,
  firstFrom: number,
  lastTo: number,
): { from: number; to: number }[] {
  if (!cuts || cuts.length <= 1) return [{ from: base + firstFrom, to: base + lastTo }];
  const parts: { from: number; to: number }[] = [];
  for (const cut of cuts) {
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
  matches: FindMatch[],
): void {
  const index = blockIndexOf(block, mode);
  const { text } = index;
  if (text.length < needle.length) return;
  const base = blockPos + 1;
  const nLen = needle.length;
  const firstWord = wholeWord && WORD_CHAR.test(needle[0] ?? "");
  const lastWord = wholeWord && WORD_CHAR.test(needle[nLen - 1] ?? "");

  if (index.simple) {
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
      const end = at + nLen;
      if (mode !== "folded" && end < text.length && COMBINING_MARK.test(text[end] ?? "")) continue;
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
    if (wholeWord) {
      if (firstWord && at > 0 && WORD_CHAR.test(text[at - 1] ?? "")) continue;
      if (lastWord && end < text.length && WORD_CHAR.test(text[end] ?? "")) continue;
    }
    const parts = partsForSpan(index.cuts, base, firstFrom, lastTo);
    matches.push({ from: base + firstFrom, to: base + lastTo, parts });
  }
}

function searchQuery(query: string, options: FindOptions): { mode: SearchMode; needle: string } {
  const mode: SearchMode =
    options.matchCase === true ? "exactRaw" : options.exact === true ? "exactLower" : "folded";
  const spaced = plainSpaces(query);
  const needle =
    mode === "exactRaw" ? spaced : mode === "exactLower" ? lowerExact(spaced) : foldString(spaced);
  return { mode, needle };
}

/** Matches `query` inside one top-level Block (and any footnotes or nested textblocks in it). */
export function findMatchesInBlock(
  block: ProseMirrorNode,
  blockPos: number,
  query: string,
  options: FindOptions = {},
): FindMatch[] {
  const { mode, needle } = searchQuery(query, options);
  if (needle.length === 0) return [];
  const needleHasBreak = needle.includes(BREAK);
  const wholeWord = options.wholeWord === true;
  const includeFootnotes = options.footnotes !== false;
  const matches: FindMatch[] = [];
  let hasFootnoteMatch = false;
  if (block.isTextblock) {
    searchBlock(block, blockPos, needle, needleHasBreak, mode, wholeWord, matches);
    if (!includeFootnotes) return matches;
  }
  block.descendants((node, pos) => {
    const absPos = blockPos + 1 + pos;
    if (node.type.name === FOOTNOTE_NODE) {
      if (!includeFootnotes) return false;
      const before = matches.length;
      searchBlock(node, absPos, needle, needleHasBreak, mode, wholeWord, matches);
      if (matches.length > before) hasFootnoteMatch = true;
      return false;
    }
    if (!node.isTextblock) return true;
    searchBlock(node, absPos, needle, needleHasBreak, mode, wholeWord, matches);
    return includeFootnotes;
  });
  if (hasFootnoteMatch) matches.sort((a, b) => a.from - b.from || a.to - b.to);
  return matches;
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
  const { mode, needle } = searchQuery(query, options);
  if (needle.length === 0) return [];
  const needleHasBreak = needle.includes(BREAK);
  const wholeWord = options.wholeWord === true;
  const includeFootnotes = options.footnotes !== false;
  const hasHidden = hidden.length > 0;
  const matches: FindMatch[] = [];
  let hasFootnoteMatch = false;

  doc.descendants((block, blockPos) => {
    if (hasHidden && hidden.some((range) => blockPos >= range.from && blockPos < range.to)) {
      return false;
    }
    if (block.type.name === FOOTNOTE_NODE) {
      if (!includeFootnotes) return false;
      const before = matches.length;
      searchBlock(block, blockPos, needle, needleHasBreak, mode, wholeWord, matches);
      if (matches.length > before) hasFootnoteMatch = true;
      return false;
    }
    if (!block.isTextblock) return true;
    searchBlock(block, blockPos, needle, needleHasBreak, mode, wholeWord, matches);
    return includeFootnotes;
  });

  if (hasFootnoteMatch) matches.sort((a, b) => a.from - b.from || a.to - b.to);
  return matches;
}
