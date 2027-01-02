/**
 * Matches an existing Block against replacement candidates when an AI returns a Block word-for-word
 * or with a small edit beside added Blocks, so the existing Block keeps its id, marks and comments.
 */
import * as Y from "yjs";
import { keyedMarkOf } from "../../shared/markKeys";
import { pendingProposals } from "../../shared/proposals";
import { type NodeJSON, nodeOf } from "../answers/blocks";
import { markdownToBlocks } from "../answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
  type ProposalRef,
} from "../api";
import { diffSteps } from "../proposals/diff";
import type { FormattingOldToken } from "./keptFormatting";

const WORD_RE = /[\p{L}\p{N}]/u;
const MIN_BLOCK_OVERLAP = 0.45;
const STRIPPED_NODE_ATTRS = new Set(["id", "proposal"]);

const wordKeysOf = (tokens: readonly { key: string; text?: string }[]): string[] =>
  tokens
    .filter((token) => token.text !== undefined && WORD_RE.test(token.text))
    .map((token) => token.key);

const sameKeyList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key, i) => key === b[i]);

const kindsCompatible = (oldKind: string, candidateKind: string | null): boolean =>
  candidateKind === null ||
  candidateKind === oldKind ||
  ((oldKind === "task" || oldKind === "task:done") &&
    (candidateKind === "task" || candidateKind === "task:done" || candidateKind === "bullet"));

/**
 * Picks the one candidate Block of the same type and level that best matches an existing Block
 * (`oldTokens`, `oldKind`): an exact word-for-word match first (earliest wins on ties), else the
 * closest small edit above `MIN_BLOCK_OVERLAP` (earliest wins on ties).
 */
export function bestMatchingBlockIndex(
  oldTokens: readonly { key: string; text?: string }[],
  oldKind: string,
  candidates: readonly {
    kind: string | null;
    tokens: readonly { key: string; text?: string }[];
    isTable?: boolean;
  }[],
): { index: number; exact: boolean } | null {
  const oldWords = wordKeysOf(oldTokens);
  if (oldWords.length === 0) return null;
  const oldExact = oldTokens.map((token) => token.key);
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!cand || cand.isTable || !kindsCompatible(oldKind, cand.kind)) continue;
    const candExact = cand.tokens.map((token) => token.key);
    if (sameKeyList(oldExact, candExact)) return { index: i, exact: true };
  }
  let bestIndex = -1;
  let bestScore = MIN_BLOCK_OVERLAP - 1e-9;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!cand || cand.isTable || !kindsCompatible(oldKind, cand.kind)) continue;
    const candWords = wordKeysOf(cand.tokens);
    if (candWords.length === 0) continue;
    const steps = diffSteps(oldWords, candWords);
    let equal = 0;
    for (const step of steps) if (step === "equal") equal += 1;
    const score = equal / Math.max(oldWords.length, candWords.length);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestIndex = i;
    }
  }
  return bestIndex >= 0 ? { index: bestIndex, exact: false } : null;
}

function normalizedInline(content: readonly NodeJSON[] | undefined): string {
  const pieces: { text?: string; marks?: string; node?: string }[] = [];
  for (const child of content ?? []) {
    if (child.type === "text" && child.text) {
      const marks = (child.marks ?? [])
        .filter((mark) => {
          const keyed = keyedMarkOf(mark.type);
          return (
            mark.type !== GENERATED_MARK &&
            keyed !== PROPOSAL_INSERT_MARK &&
            keyed !== PROPOSAL_DELETE_MARK &&
            keyed !== CLAIM_CHECK_MARK
          );
        })
        .sort((a, b) => a.type.localeCompare(b.type));
      const sig = JSON.stringify(marks);
      const prev = pieces.at(-1);
      if (prev?.text !== undefined && prev.marks === sig) prev.text += child.text;
      else pieces.push({ text: child.text, marks: sig });
    } else {
      const attrs = Object.fromEntries(
        Object.entries(child.attrs ?? {})
          .filter(([key, value]) => !STRIPPED_NODE_ATTRS.has(key) && value != null)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
      pieces.push({
        node: JSON.stringify({
          type: child.type,
          attrs,
          ...(child.content && { content: normalizedInline(child.content) }),
        }),
      });
    }
  }
  return JSON.stringify(pieces);
}

/**
 * Returns the earliest index in `candidates` of a Block of the same type and level whose words,
 * emphasis and inline nodes match `existing` word for word; -1 when none matches.
 */
export function exactBlockMatchIndex(existing: NodeJSON, candidates: readonly NodeJSON[]): number {
  if (existing.type !== "paragraph" && existing.type !== "heading") return -1;
  const target = normalizedInline(existing.content);
  const level = existing.type === "heading" ? Number(existing.attrs?.level ?? 1) : null;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (!cand || cand.type !== existing.type) continue;
    if (level !== null && Number(cand.attrs?.level ?? 1) !== level) continue;
    if (normalizedInline(cand.content) === target) return i;
  }
  return -1;
}

/** Whether Markdown holds a Block other than paragraphs, tables, or `element`'s own heading level. */
export function holdsOtherBlocksFor(written: string, element?: Y.XmlElement): boolean {
  const ownHeading =
    element?.nodeName === "heading" ? Number(element.getAttribute("level") ?? 1) : null;
  return markdownToBlocks(written).some(
    (block) =>
      block.type !== "paragraph" &&
      block.type !== "table" &&
      !(
        ownHeading !== null &&
        block.type === "heading" &&
        Number(block.attrs?.level ?? 1) === ownHeading
      ),
  );
}

/**
 * If `nodes` contains an exact word-for-word match to `element` among multiple Blocks, inserts the
 * surrounding Blocks before/after `element` untouched and returns true.
 */
export function insertAroundKept(
  blocks: Y.XmlFragment,
  element: Y.XmlElement,
  nodes: readonly NodeJSON[],
  makeBlocks: (slice: readonly NodeJSON[]) => Y.XmlElement[],
): boolean {
  if (nodes.length <= 1 || element.parent !== blocks) return false;
  const match = exactBlockMatchIndex(nodeOf(element), nodes);
  if (match < 0) return false;
  const before = nodes.slice(0, match);
  const after = nodes.slice(match + 1);
  if (after.length > 0) blocks.insert(blocks.toArray().indexOf(element) + 1, makeBlocks(after));
  if (before.length > 0) blocks.insert(blocks.toArray().indexOf(element), makeBlocks(before));
  return true;
}

/** Returns the ids of rewrite targets that actually received a proposal matching `mine`. */
export function touchedRewriteIds(
  blocks: Y.XmlFragment,
  placed: readonly { kind: string; at?: number }[],
  paragraphs: readonly { blockId: string }[],
  mine: (ref: ProposalRef) => boolean,
): Set<string> {
  const byId = new Map<string, Y.XmlElement>();
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string") byId.set(id, child);
      walk(child);
    }
  };
  walk(blocks);
  const touched = new Set<string>();
  for (const change of placed) {
    if (change.kind !== "rewrite" || change.at === undefined) continue;
    const id = paragraphs[change.at]?.blockId;
    if (!id) continue;
    const el = byId.get(id);
    if (!el || pendingProposals(el).some(mine)) touched.add(id);
  }
  return touched;
}

/** Collects old formatting tokens from a table's cells when replacing the table with prose. */
export function tableFormatTokens(
  cells: readonly { element: Y.XmlElement }[],
  readCell: (cell: Y.XmlElement, id: string) => readonly FormattingOldToken[],
): FormattingOldToken[] {
  return cells.flatMap(({ element }) => {
    const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
    return typeof id === "string" ? readCell(element, id) : [];
  });
}

/** Builds the `keeps` option for an addition after a removed paragraph so it carries kept formatting. */
export function additionKeepsFor<
  K extends { copies?: () => string; extraFormatTokens?: readonly FormattingOldToken[] },
>(
  keeps: K | undefined,
  fromRemoved: boolean,
  removedTokens: readonly FormattingOldToken[],
  newId: () => string,
  emptyKeeps: () => K,
): K | undefined {
  const base = keeps ?? (fromRemoved ? emptyKeeps() : undefined);
  return (
    base && {
      ...base,
      copies: newId,
      ...(fromRemoved && { extraFormatTokens: removedTokens }),
    }
  );
}

export const withoutProposal = (node: NodeJSON): NodeJSON => ({
  ...node,
  attrs: Object.fromEntries(
    Object.entries(node.attrs ?? {}).filter(([key]) => key !== PROPOSAL_ATTRIBUTE),
  ),
});

/** `node` with an id of its own, and each Citation and footnote in it one of its own too. */
export function withIdsOf(node: NodeJSON, newId: () => string): NodeJSON {
  const owned =
    node.type === CITATION_NODE ||
    node.type === FOOTNOTE_NODE ||
    node.type === CALCULATED_FIGURE_NODE;
  return {
    ...node,
    ...(owned && { attrs: { ...node.attrs, [BLOCK_ID_ATTRIBUTE]: newId() } }),
    ...(node.content && { content: node.content.map((each) => withIdsOf(each, newId)) }),
  };
}

/** Tags copied footnotes inside an inserted Block with its Proposal so Reject drops them without touching User-authored footnotes. */
export function markCopiedFootnotes(node: NodeJSON, proposal: ProposalAttribute): NodeJSON {
  const content = node.content?.map((child) => markCopiedFootnotes(child, proposal));
  if (node.type === FOOTNOTE_NODE) {
    return {
      ...node,
      attrs: { ...node.attrs, [PROPOSAL_ATTRIBUTE]: proposal },
      ...(content && { content }),
    };
  }
  return content ? { ...node, content } : node;
}
