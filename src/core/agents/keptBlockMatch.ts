/**
 * Matches an existing Block against replacement candidates when an AI returns a Block word-for-word
 * or with a small edit beside added Blocks, so the existing Block keeps its id, marks and comments.
 */
import * as Y from "yjs";
import { keyedMarkOf } from "../../shared/markKeys";
import { pendingProposals, readProposalAttribute } from "../../shared/proposals";
import { type NodeJSON, nodeOf } from "../answers/blocks";
import { markdownToBlocks } from "../answers/markdown";
import {
  BLOCK_ID_ATTRIBUTE,
  CLAIM_CHECK_MARK,
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRef,
} from "../api";
import { diffSteps } from "../proposals/diff";
import type { FormattingOldToken } from "./keptFormatting";
import type { RewriteFormatOptions } from "./keptFormattingBlocks";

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
            mark.type !== KEPT_USER_MARK &&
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
  const hasBlockProposal = (el: Y.XmlElement): boolean => {
    for (let cur: unknown = el; cur instanceof Y.XmlElement; cur = cur.parent) {
      const attr = readProposalAttribute(cur.getAttribute(PROPOSAL_ATTRIBUTE));
      if (attr && mine(attr)) return true;
    }
    return false;
  };
  const touched = new Set<string>();
  for (const change of placed) {
    if (change.kind !== "rewrite" || change.at === undefined) continue;
    const id = paragraphs[change.at]?.blockId;
    if (!id) continue;
    const el = byId.get(id);
    if (!el || hasBlockProposal(el) || pendingProposals(el).some(mine)) touched.add(id);
  }
  return touched;
}

function orderedFormatTokens(
  targetAt: number,
  targetTokens: readonly FormattingOldToken[],
  removedByIndex: readonly { at: number; tokens: readonly FormattingOldToken[] }[],
): FormattingOldToken[] {
  if (removedByIndex.length === 0) return [...targetTokens];
  const out: FormattingOldToken[] = [];
  let placed = false;
  for (const entry of removedByIndex) {
    if (!placed && entry.at > targetAt) {
      out.push(...targetTokens);
      placed = true;
    }
    out.push(...entry.tokens);
  }
  if (!placed) out.push(...targetTokens);
  return out;
}

/** Tracks removed source tokens in Note order and single-use consumption across one `writeChanges` call. */
export function createFormatTracker() {
  const removedAt = new Set<number>();
  const removedByIndex: { at: number; tokens: readonly FormattingOldToken[] }[] = [];
  const used = new Set<FormattingOldToken>();
  let removedTokens: FormattingOldToken[] = [];
  return {
    noteRemoved(at: number, segments: readonly { tokens: readonly FormattingOldToken[] }[]) {
      const tokens = segments.flatMap((s) => s.tokens);
      if (tokens.length === 0) return;
      removedAt.add(at);
      removedByIndex.push({ at, tokens });
    },
    withTableTokens<K extends { extraFormatTokens?: readonly FormattingOldToken[] }>(
      at: number,
      remove: boolean,
      keeps: K | undefined,
      cells: readonly { element: Y.XmlElement }[],
      readCell: (cell: Y.XmlElement, id: string) => readonly FormattingOldToken[],
    ): K | undefined {
      const tokens = cells.flatMap(({ element }) => {
        const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
        return typeof id === "string" ? readCell(element, id) : [];
      });
      if (remove && tokens.length > 0) {
        removedAt.add(at);
        removedByIndex.push({ at, tokens });
      }
      return keeps && tokens.length > 0 ? { ...keeps, extraFormatTokens: tokens } : keeps;
    },
    finishRemovals() {
      removedByIndex.sort((a, b) => a.at - b.at);
      removedTokens = removedByIndex.flatMap((entry) => entry.tokens);
    },
    forRewrite(
      at: number,
      text: string,
      segments: readonly { tokens: readonly FormattingOldToken[] }[],
    ): RewriteFormatOptions {
      if (text === "" || removedTokens.length === 0) return { usedOldTokens: used };
      return {
        usedOldTokens: used,
        extraOldTokens: removedTokens,
        orderedOldTokens: orderedFormatTokens(
          at,
          segments.flatMap((s) => s.tokens),
          removedByIndex,
        ),
      };
    },
    forReplace<
      K extends {
        selection: { segments?: readonly { tokens: readonly FormattingOldToken[] }[] };
        replace?: boolean;
        extraFormatTokens?: readonly FormattingOldToken[];
        usedOldTokens?: Set<FormattingOldToken>;
      },
    >(keeps: K | undefined, at: number): K | undefined {
      if (!keeps) return undefined;
      const own =
        keeps.extraFormatTokens ?? keeps.selection.segments?.flatMap((s) => s.tokens) ?? [];
      const formatTokens =
        removedByIndex.length > 0
          ? orderedFormatTokens(at, own, removedByIndex)
          : keeps.extraFormatTokens;
      return {
        ...keeps,
        replace: true,
        usedOldTokens: used,
        ...(formatTokens?.length ? { extraFormatTokens: formatTokens } : {}),
      };
    },
    forAddition<
      K extends {
        copies?: () => string;
        extraFormatTokens?: readonly FormattingOldToken[];
        usedOldTokens?: Set<FormattingOldToken>;
      },
    >(
      keeps: K | undefined,
      after: number | null,
      copies: () => string,
      empty: () => K,
    ): K | undefined {
      const fromRemoved = removedTokens.length > 0;
      const ownRemoved = after !== null && removedAt.has(after);
      const base = keeps ?? (fromRemoved ? empty() : undefined);
      return (
        base && {
          ...base,
          ...(ownRemoved ? {} : { copies }),
          usedOldTokens: used,
          ...(fromRemoved && { extraFormatTokens: removedTokens }),
        }
      );
    },
  };
}
