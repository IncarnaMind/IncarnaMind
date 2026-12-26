import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE } from "../../../core/api";
import {
  type FoldedText,
  foldString,
  foldWithPositions,
  lowerExact,
} from "../../../shared/findFold";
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

/** Stands between text that has a node between it, so a match never runs across one. */
const BREAK = "\u0000";

type SearchMode = "folded" | "exactLower" | "exactRaw";

interface BlockIndex {
  text: string;
  /** True when the block has one text run starting at offset 0 with 1:1 UTF-16 offsets. */
  simple: boolean;
  /** Relative offsets inside `block.content` (`null` when `simple` is true). */
  from: Int32Array | null;
  to: Int32Array | null;
  run: Int32Array | null;
}

/** Per-text-node caches (ProseMirror nodes are immutable), keeping raw/exact apart from folded. */
const textFoldedCache = new WeakMap<ProseMirrorNode, FoldedText>();
const textExactLowerCache = new WeakMap<ProseMirrorNode, string>();
const textExactRawCache = new WeakMap<ProseMirrorNode, string>();

/** Per-block caches (ProseMirror blocks are immutable), keeping raw/exact apart from folded. */
const blockFoldedCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactLowerCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactRawCache = new WeakMap<ProseMirrorNode, BlockIndex>();

function foldedOfTextNode(node: ProseMirrorNode): FoldedText {
  const cached = textFoldedCache.get(node);
  if (cached) return cached;
  const folded = foldWithPositions(plainSpaces(node.text ?? ""));
  textFoldedCache.set(node, folded);
  return folded;
}

function exactRawOfTextNode(node: ProseMirrorNode): string {
  const cached = textExactRawCache.get(node);
  if (cached !== undefined) return cached;
  const raw = plainSpaces(node.text ?? "");
  textExactRawCache.set(node, raw);
  return raw;
}

function exactLowerOfTextNode(node: ProseMirrorNode): string {
  const cached = textExactLowerCache.get(node);
  if (cached !== undefined) return cached;
  const lower = lowerExact(exactRawOfTextNode(node));
  textExactLowerCache.set(node, lower);
  return lower;
}

function buildBlockIndex(block: ProseMirrorNode, mode: SearchMode): BlockIndex {
  if (block.childCount === 0) {
    return { text: "", simple: true, from: null, to: null, run: null };
  }
  if (block.childCount === 1 && block.firstChild?.isText) {
    const child = block.firstChild;
    if (mode === "exactRaw") {
      return { text: exactRawOfTextNode(child), simple: true, from: null, to: null, run: null };
    }
    if (mode === "exactLower") {
      return { text: exactLowerOfTextNode(child), simple: true, from: null, to: null, run: null };
    }
    const folded = foldedOfTextNode(child);
    if (folded.from === null || folded.to === null) {
      return { text: folded.text, simple: true, from: null, to: null, run: null };
    }
    return {
      text: folded.text,
      simple: false,
      from: Int32Array.from(folded.from),
      to: Int32Array.from(folded.to),
      run: new Int32Array(folded.text.length),
    };
  }

  const chunks: {
    text: string;
    offset: number;
    run: number;
    from: number[] | null;
    to: number[] | null;
  }[] = [];
  let prevEnd = -1;
  let run = 0;
  let total = 0;
  block.forEach((child, offset) => {
    if (!child.isText || !child.text) return;
    if (prevEnd >= 0 && offset !== prevEnd) {
      chunks.push({ text: BREAK, offset: -1, run: -1, from: null, to: null });
      total += 1;
    }
    if (mode === "exactRaw") {
      const text = exactRawOfTextNode(child);
      chunks.push({ text, offset, run, from: null, to: null });
      total += text.length;
    } else if (mode === "exactLower") {
      const text = exactLowerOfTextNode(child);
      chunks.push({ text, offset, run, from: null, to: null });
      total += text.length;
    } else {
      const folded = foldedOfTextNode(child);
      chunks.push({ text: folded.text, offset, run, from: folded.from, to: folded.to });
      total += folded.text.length;
    }
    run++;
    prevEnd = offset + child.nodeSize;
  });

  if (total === 0) return { text: "", simple: true, from: null, to: null, run: null };
  const from = new Int32Array(total);
  const to = new Int32Array(total);
  const runs = new Int32Array(total);
  const parts: string[] = new Array(chunks.length);
  let cursor = 0;
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c] as (typeof chunks)[number];
    parts[c] = chunk.text;
    const len = chunk.text.length;
    if (chunk.offset < 0) {
      from[cursor] = -1;
      to[cursor] = -1;
      runs[cursor] = -1;
      cursor += len;
    } else if (chunk.from !== null && chunk.to !== null) {
      for (let i = 0; i < len; i++) {
        from[cursor] = chunk.offset + (chunk.from[i] ?? 0);
        to[cursor] = chunk.offset + (chunk.to[i] ?? 0);
        runs[cursor] = chunk.run;
        cursor++;
      }
    } else {
      for (let i = 0; i < len; i++) {
        from[cursor] = chunk.offset + i;
        to[cursor] = chunk.offset + i + 1;
        runs[cursor] = chunk.run;
        cursor++;
      }
    }
  }
  return { text: parts.join(""), simple: false, from, to, run: runs };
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
  const runArr = index.run as Int32Array;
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
    if (runArr[at] === runArr[end - 1]) {
      const from = base + firstFrom;
      const to = base + lastTo;
      matches.push({ from, to, parts: [{ from, to }] });
      continue;
    }
    const parts: { from: number; to: number }[] = [];
    let partFrom = base + firstFrom;
    let partTo = base + (toArr[at] ?? firstFrom);
    let partRun = runArr[at] ?? 0;
    for (let k = at + 1; k < end; k++) {
      const r = runArr[k] ?? 0;
      const uFrom = base + (fromArr[k] ?? 0);
      const uTo = base + (toArr[k] ?? 0);
      if (r === partRun) {
        if (uTo > partTo) partTo = uTo;
      } else {
        parts.push({ from: partFrom, to: partTo });
        partFrom = uFrom;
        partTo = uTo;
        partRun = r;
      }
    }
    parts.push({ from: partFrom, to: partTo });
    const from = parts[0]?.from;
    const to = parts.at(-1)?.to;
    if (from !== undefined && to !== undefined) matches.push({ from, to, parts });
  }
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
  const mode: SearchMode =
    options.matchCase === true ? "exactRaw" : options.exact === true ? "exactLower" : "folded";
  const spaced = plainSpaces(query);
  const needle =
    mode === "exactRaw" ? spaced : mode === "exactLower" ? lowerExact(spaced) : foldString(spaced);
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
