import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { PROPOSAL_ATTRIBUTE, PROPOSAL_INSERT_MARK } from "../../../core/api";
import { foldWithPositions, lowerExact } from "../../../shared/findFold";
import { SIMPLIFIED } from "../../../shared/hanVariants";
import { plainSpaces } from "../../../shared/plainSpaces";
import { readProposalAttribute } from "../../../shared/proposals";

/** Stands between text that has a node between it, so a match never runs across one. */
export const BREAK = "\u0000";

export type SearchMode = "folded" | "exactLower" | "exactRaw";

export interface TextCut {
  readonly offset: number;
  readonly end: number;
}

export interface BlockIndex {
  text: string;
  /** True when the block has one text run starting at offset 0 with 1:1 UTF-16 offsets. */
  simple: boolean;
  /** Relative offsets inside `block.content` (`null` when `simple` is true). */
  from: Int32Array | null;
  to: Int32Array | null;
  /** Text-node boundaries inside `block.content`, for splitting a match's `parts` across marks. */
  cuts: readonly TextCut[] | null;
}

const wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const HAN = /[\u3400-\u9fff]/g;
const simplified = (text: string) => text.replace(HAN, (char) => SIMPLIFIED.get(char) ?? char);

export interface RelativeRange {
  readonly from: number;
  readonly to: number;
}

const isHiddenOffset = (offset: number, end: number, hidden?: readonly RelativeRange[]): boolean =>
  !!hidden && hidden.some((range) => offset < range.to && end > range.from);

/**
 * Word-start positions in `index.text`, segmented on the unfolded block text so scripts whose
 * combining marks are folded away (such as Thai) keep the same boundaries as search.
 */
export function wordStartsOf(
  block: ProseMirrorNode,
  index: BlockIndex,
  skipProposed: boolean,
  hidden?: readonly RelativeRange[],
): Set<number> {
  const starts = new Set<number>();
  if (index.simple || !index.from) {
    for (const segment of wordSegmenter.segment(index.text)) starts.add(segment.index);
    return starts;
  }
  const pieces: string[] = [];
  const rawOffsets: number[] = [];
  let hasText = false;
  let broken = false;
  block.forEach((child, offset) => {
    const end = offset + child.nodeSize;
    if (isHiddenOffset(offset, end, hidden)) {
      broken = true;
      return;
    }
    if (!child.isText || !child.text) {
      if (!(skipProposed && isProposedInsertNode(child))) broken = true;
      return;
    }
    if (skipProposed && isProposedInsertText(child)) return;
    if (hasText && broken) {
      pieces.push(BREAK);
      rawOffsets.push(-1);
    }
    const raw = simplified(plainSpaces(child.text));
    pieces.push(raw);
    for (let i = 0; i < raw.length; i++) rawOffsets.push(offset + i);
    hasText = true;
    broken = false;
  });
  const rawStarts = new Set<number>();
  for (const segment of wordSegmenter.segment(pieces.join(""))) {
    const rawPos = rawOffsets[segment.index] ?? -1;
    if (rawPos >= 0) rawStarts.add(rawPos);
  }
  const fromArr = index.from;
  for (let i = 0; i < fromArr.length; i++) {
    const rawPos = fromArr[i] ?? -1;
    if (rawPos >= 0 && rawStarts.has(rawPos) && (i === 0 || fromArr[i - 1] !== rawPos)) {
      starts.add(i);
    }
  }
  return starts;
}

const isProposedInsertText = (node: ProseMirrorNode) =>
  node.marks.some((mark) => mark.type.name === PROPOSAL_INSERT_MARK);

export const isProposedInsertNode = (node: ProseMirrorNode) =>
  readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])?.kind === "insert";

/** Per-block caches (ProseMirror blocks are immutable), keeping raw/exact apart from folded. */
const blockFoldedCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactLowerCache = new WeakMap<ProseMirrorNode, BlockIndex>();
const blockExactRawCache = new WeakMap<ProseMirrorNode, BlockIndex>();

const EMPTY_INDEX: BlockIndex = { text: "", simple: true, from: null, to: null, cuts: null };

function buildBlockIndex(
  block: ProseMirrorNode,
  mode: SearchMode,
  skipProposed = false,
  hidden?: readonly RelativeRange[],
): BlockIndex {
  if (block.childCount === 0) return EMPTY_INDEX;
  const hasHidden = !!hidden && hidden.length > 0;
  if (!hasHidden && block.childCount === 1 && block.firstChild?.isText) {
    if (skipProposed && isProposedInsertText(block.firstChild)) return EMPTY_INDEX;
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
  const stretches: { start: number; raw: string; joinPrev: boolean }[] = [];
  const cuts: TextCut[] = [];
  let prevEnd = -1;
  let broken = false;
  block.forEach((child, offset) => {
    const end = offset + child.nodeSize;
    if (hasHidden && isHiddenOffset(offset, end, hidden)) {
      broken = true;
      return;
    }
    if (!child.isText || !child.text) {
      if (!(skipProposed && isProposedInsertNode(child))) broken = true;
      return;
    }
    if (skipProposed && isProposedInsertText(child)) return;
    const raw = plainSpaces(child.text);
    cuts.push({ offset, end });
    const current = stretches.at(-1);
    if (current && prevEnd === offset) current.raw += raw;
    else stretches.push({ start: offset, raw, joinPrev: stretches.length > 0 && !broken });
    prevEnd = end;
    broken = false;
  });

  if (stretches.length === 0) return EMPTY_INDEX;

  const chunks: { text: string; start: number; from: number[] | null; to: number[] | null }[] = [];
  let total = 0;
  for (let s = 0; s < stretches.length; s++) {
    const stretch = stretches[s] as (typeof stretches)[number];
    if (s > 0 && !stretch.joinPrev) {
      chunks.push({ text: BREAK, start: -1, from: null, to: null });
      total += 1;
    }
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

  if (total === 0) return EMPTY_INDEX;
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

export function blockIndexOf(
  block: ProseMirrorNode,
  mode: SearchMode,
  skipProposed: boolean,
  hidden?: readonly RelativeRange[],
): BlockIndex {
  if (skipProposed || (hidden && hidden.length > 0)) {
    return buildBlockIndex(block, mode, skipProposed, hidden);
  }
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
