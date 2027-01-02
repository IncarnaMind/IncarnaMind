/**
 * Preserves inline nodes (Document chips, inline pictures, Word atoms, page breaks) and
 * comments when an AI turns a paragraph into another block kind (`holdsOtherBlocks` / `replaces`).
 */
import { keyedMarkOf } from "../../shared/markKeys";
import { formattingOf, marksOfRun, type NodeJSON } from "../answers/blocks";
import { withoutEmphasisEscapes } from "../answers/markdown";
import { COMMENT_MARK, IMAGE_NODE, PROPOSAL_ATTRIBUTE } from "../api";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { splitWords } from "../proposals/diff";
import { keptComments } from "../proposals/newWordMarks";
import { carryKeptFormattingInBlocks } from "./keptFormattingBlocks";
import {
  afterOrAt,
  type BlockPos,
  collectTextblocks,
  findNode,
  hasCodeMark,
  prevPlacedPos,
  replaceEchoedInline,
} from "./replaceInlineEcho";
import { stayedLabelOf } from "./stayedInPlace";
import type { MovedBlockPool } from "./swappedBlocksFormat";

export interface ReplacedToken {
  key: string;
  text?: string;
  inlineShown?: string;
  keep?: true;
  attributes?: Record<string, unknown>;
  node?: { name: string; attributes: Record<string, unknown> };
}

export interface ReplacedSegment {
  tokens: readonly ReplacedToken[];
}

function inlineNodeJson(node: { name: string; attributes: Record<string, unknown> }): NodeJSON {
  const attrs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node.attributes)) {
    if (key !== PROPOSAL_ATTRIBUTE && value !== null && value !== undefined) {
      attrs[key] = value;
    }
  }
  return Object.keys(attrs).length > 0 ? { type: node.name, attrs } : { type: node.name };
}

const legacyPictureOf = (raw: string): string | null =>
  raw.endsWith(`(${PICTURE_IN_NOTE})`)
    ? `${raw.slice(0, -(PICTURE_IN_NOTE.length + 1))}${LEGACY_PICTURE_IN_NOTE})`
    : null;

/**
 * Replaces echoed inline picture Markdown from the replaced paragraph with kept handles before
 * `holdPictures` runs, so existing inline `IMAGE_NODE`s pass through intact instead of being refused.
 */
export function holdReplacedInlineImages(
  markdown: string,
  segments: readonly ReplacedSegment[],
  addHandle: (node: NodeJSON) => string,
): { markdown: string; heldKeys: Set<string> } {
  const heldKeys = new Set<string>();
  let out = markdown;
  for (const segment of segments) {
    for (const token of segment.tokens) {
      if (token.node?.name !== IMAGE_NODE || !token.inlineShown) continue;
      const candidates = [token.inlineShown];
      const legacy = legacyPictureOf(token.inlineShown);
      if (legacy !== null) candidates.push(legacy);
      for (const candidate of candidates) {
        const at = out.indexOf(candidate);
        if (at < 0) continue;
        const placeholder = addHandle(inlineNodeJson(token.node));
        out = `${out.slice(0, at)}${placeholder}${out.slice(at + candidate.length)}`;
        heldKeys.add(token.key);
        break;
      }
    }
  }
  return { markdown: out, heldKeys };
}

const cloneNodes = (nodes: readonly NodeJSON[]): NodeJSON[] =>
  nodes.map((node) => ({
    ...node,
    ...(node.content && { content: cloneNodes(node.content) }),
    ...(node.marks && { marks: node.marks.map((mark) => ({ ...mark })) }),
  }));

function restoreInlineNodes(
  nodes: NodeJSON[],
  oldTokens: readonly ReplacedToken[],
  heldKeys: ReadonlySet<string>,
): string[] {
  const hasCandidate = oldTokens.some(
    (token) =>
      token.node && (token.keep || token.inlineShown !== undefined) && !heldKeys.has(token.key),
  );
  if (!hasCandidate) return [];

  const echoTextblocks = collectTextblocks(nodes, true);
  const textblocks = collectTextblocks(nodes);
  const placedNodes = new Map<number, NodeJSON>();

  // Match longest labels first (tie-broken by original order) so a shorter label never eats a
  // longer one's prefix; prefer matching after the preceding placed piece, falling back to block 0.
  const candidates = oldTokens
    .flatMap((token, index) => {
      if (!token.node || token.inlineShown === undefined || heldKeys.has(token.key)) return [];
      const needle = withoutEmphasisEscapes(token.inlineShown).replaceAll("[\u2060", "[");
      return needle === "" ? [] : [{ index, needle, node: token.node }];
    })
    .sort((a, b) => b.needle.length - a.needle.length || a.index - b.index);
  const needleCounts = new Map<string, number>();
  for (const { needle } of candidates) {
    needleCounts.set(needle, (needleCounts.get(needle) ?? 0) + 1);
  }
  for (const { index, needle, node } of candidates) {
    const replacement = inlineNodeJson(node);
    // Identical labels pair in document order from Block 0 so attributes never swap across an anchor.
    const prev =
      (needleCounts.get(needle) ?? 0) === 1
        ? prevPlacedPos(echoTextblocks, placedNodes, index)
        : null;
    const matched = prev
      ? replaceEchoedInline(echoTextblocks, needle, replacement, [prev[0], prev[1] + 1]) ||
        replaceEchoedInline(echoTextblocks, needle, replacement)
      : replaceEchoedInline(echoTextblocks, needle, replacement);
    if (matched) placedNodes.set(index, replacement);
  }

  // Place unplaced `keep` tokens in non-decreasing document order so range pairs (bookmarks,
  // comments) never invert when placed anchors swapped Blocks.
  const leading: NodeJSON[] = [];
  const beforeAnchor = new Map<NodeJSON, NodeJSON[]>();
  const trailing: NodeJSON[] = [];
  const stayed: string[] = [];
  const placedEntries = [...placedNodes.entries()].sort(([a], [b]) => a - b);
  const firstIdx = textblocks[0] ? echoTextblocks.indexOf(textblocks[0]) : -1;
  const leadingPos: BlockPos = [firstIdx >= 0 ? firstIdx : echoTextblocks.length, -1];
  const lastBlock = textblocks[textblocks.length - 1];
  const lastIdx = lastBlock ? echoTextblocks.indexOf(lastBlock) : -1;
  const trailingPos: BlockPos = [
    lastIdx >= 0 ? lastIdx : echoTextblocks.length,
    Number.POSITIVE_INFINITY,
  ];
  let minPos: BlockPos = [0, -1];
  let inLeading = true;
  for (const [index, token] of oldTokens.entries()) {
    if (!token.node || token.keep !== true || heldKeys.has(token.key) || placedNodes.has(index)) {
      inLeading = false;
      continue;
    }
    const label = stayedLabelOf(token);
    if (label !== null) stayed.push(label);
    const json = inlineNodeJson(token.node);
    if (inLeading) {
      leading.push(json);
      if (afterOrAt(leadingPos, minPos)) minPos = leadingPos;
      continue;
    }
    const anchor = placedEntries.find(([placedIndex]) => placedIndex > index)?.[1];
    const pos = anchor ? findNode(echoTextblocks, anchor) : null;
    if (anchor && pos && afterOrAt(pos, minPos) && afterOrAt(trailingPos, pos)) {
      beforeAnchor.set(anchor, [...(beforeAnchor.get(anchor) ?? []), json]);
      minPos = pos;
    } else {
      trailing.push(json);
      minPos = trailingPos;
    }
  }
  if (leading.length === 0 && beforeAnchor.size === 0 && trailing.length === 0) return stayed;

  let first = textblocks[0];
  let last = textblocks[textblocks.length - 1];
  if (!first || !last) {
    first = { type: "paragraph", content: [] };
    last = first;
    nodes.push(first);
  }
  if (leading.length > 0) first.content = [...leading, ...(first.content ?? [])];
  for (const [anchor, group] of beforeAnchor) {
    const at = findNode(echoTextblocks, anchor);
    if (at) echoTextblocks[at[0]]?.content?.splice(at[1], 0, ...group);
    else trailing.unshift(...group);
  }
  if (trailing.length > 0) last.content = [...(last.content ?? []), ...trailing];
  return stayed;
}

interface FlatPiece {
  text?: string;
  marks?: Record<string, unknown>;
  blockIndex: number;
  origNode?: NodeJSON;
}

function restoreCommentsOnBlocks(
  textblocks: readonly NodeJSON[],
  oldTokens: readonly ReplacedToken[],
  skipComments: Set<string>,
  used?: Set<ReplacedToken>,
): void {
  const hasComment = oldTokens.some((token) =>
    Object.keys(token.attributes ?? {}).some(
      (key) => keyedMarkOf(key) === COMMENT_MARK && !skipComments.has(key),
    ),
  );
  if (!hasComment || textblocks.length === 0) return;

  const flat: FlatPiece[] = [];
  for (let b = 0; b < textblocks.length; b++) {
    if (b > 0) flat.push({ blockIndex: -1 });
    for (const child of textblocks[b]?.content ?? []) {
      if (child.type === "text" && child.text && !hasCodeMark(child.marks)) {
        flat.push({
          text: child.text,
          marks: formattingOf(child.marks) ?? {},
          blockIndex: b,
        });
      } else {
        flat.push({ blockIndex: b, origNode: child });
      }
    }
  }
  const [withComments] = keptComments(oldTokens, flat, {}, skipComments);
  const newlyRestored = new Set<string>();
  const byBlock: NodeJSON[][] = textblocks.map(() => []);
  for (const piece of withComments) {
    if (piece.blockIndex < 0) continue;
    const list = byBlock[piece.blockIndex];
    if (!list) continue;
    if (piece.origNode) {
      list.push(piece.origNode);
    } else if (piece.text !== undefined && piece.text !== "") {
      for (const key of Object.keys(piece.marks ?? {})) {
        if (keyedMarkOf(key) === COMMENT_MARK && !skipComments.has(key)) newlyRestored.add(key);
      }
      const marks = marksOfRun(piece.marks);
      list.push({ type: "text", text: piece.text, ...(marks.length > 0 && { marks }) });
    }
  }
  for (const key of newlyRestored) skipComments.add(key);
  if (used && newlyRestored.size > 0) {
    for (const token of oldTokens) {
      if (Object.keys(token.attributes ?? {}).some((key) => newlyRestored.has(key))) {
        used.add(token);
      }
    }
  }
  for (let b = 0; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (block) block.content = byBlock[b] ?? [];
  }
}

/**
 * Restores echoed Document chips, kept inline nodes (pictures, Word atoms, page breaks, withheld
 * chips), and comments from the replaced paragraph onto the replacement blocks.
 */
export function restoreReplacedInline(
  nodes: readonly NodeJSON[],
  segments: readonly ReplacedSegment[],
  heldKeys: ReadonlySet<string>,
  orderedFormatTokens?: readonly ReplacedToken[],
  used?: Set<ReplacedToken>,
  movedPool?: MovedBlockPool,
): { nodes: NodeJSON[]; stayed: string[] } {
  const oldTokens = segments.flatMap((segment) => segment.tokens);
  const formatTokens = orderedFormatTokens ?? oldTokens;
  if (formatTokens.length === 0 && !movedPool?.index.sources.length) {
    return { nodes: [...nodes], stayed: [] };
  }
  const cloned = cloneNodes(nodes);
  const stayed = oldTokens.length > 0 ? restoreInlineNodes(cloned, oldTokens, heldKeys) : [];
  const usedBefore = used ? new Set(used) : null;
  const movedBlocks = new Map<number, readonly ReplacedToken[]>();
  const restoredComments = carryKeptFormattingInBlocks(
    cloned,
    formatTokens,
    splitWords,
    used,
    movedPool,
    movedBlocks,
  );
  const unusedFormat = usedBefore ? formatTokens.filter((t) => !usedBefore.has(t)) : formatTokens;
  if (movedBlocks.size === 0) {
    restoreCommentsOnBlocks(collectTextblocks(cloned, true), unusedFormat, restoredComments, used);
  } else {
    const allBlocks = collectTextblocks(cloned, true);
    const unmoved = allBlocks.filter((_, index) => !movedBlocks.has(index));
    restoreCommentsOnBlocks(unmoved, unusedFormat, restoredComments, used);
    for (const [index, tokens] of movedBlocks) {
      const block = allBlocks[index];
      const unusedMoved = usedBefore ? tokens.filter((t) => !usedBefore.has(t)) : tokens;
      if (block) restoreCommentsOnBlocks([block], unusedMoved, restoredComments, used);
    }
  }
  return { nodes: cloned, stayed };
}
