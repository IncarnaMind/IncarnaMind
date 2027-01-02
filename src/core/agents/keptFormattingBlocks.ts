/**
 * Block-tree formatting carry and source-token ordering helpers for rewrites that build new
 * `NodeJSON` Blocks (tables, lists, quotes, headings, merges, and additions after removals).
 */
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { keyedMarkOf } from "../../shared/markKeys";
import { plainSpaces } from "../../shared/plainSpaces";
import { formattingOf, marksOfRun, type NodeJSON } from "../answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
} from "../api";
import {
  carryKeptFormattingInTokens,
  EMPHASIS_MARKS,
  type FormattingNewToken,
  type FormattingOldToken,
  type GroupSlot,
  hasEmphasis,
  isWordText,
  matchWordSlots,
  resolveGroupMatches,
  sameVal,
  wordsOf,
} from "./keptFormatting";
import { collectTextblocks } from "./replaceInlineEcho";

type Attributes = Record<string, unknown>;

/** Formatting carry options threaded through `proposeRewrite` and `createRewriteStream`. */
export interface RewriteFormatOptions {
  /** Tokens of sibling paragraphs removed in the same call, for carrying kept formatting on merges. */
  extraOldTokens?: readonly FormattingOldToken[];
  /** Combined target + removed sibling tokens in ascending Note order, for multi-block `oneForOne`. */
  orderedOldTokens?: readonly FormattingOldToken[];
  /** Shared set tracking consumed source tokens so no word lends ownership/formatting twice. */
  usedOldTokens?: Set<FormattingOldToken>;
}

interface BlockWordPiece {
  block: number;
  slotIndex: number;
  key: string;
  text?: string;
  marks?: Attributes;
  origNode?: NodeJSON;
}

/**
 * Carries kept marks and User ownership from `oldTokens` onto unchanged words across every
 * textblock of `nodes` (including table cells). Returns the comment mark keys restored.
 */
export function carryKeptFormattingInBlocks(
  nodes: NodeJSON[],
  oldTokens: readonly FormattingOldToken[],
  splitWords: (text: string) => string[],
  used?: Set<FormattingOldToken>,
): Set<string> {
  const restoredComments = new Set<string>();
  const available = used ? oldTokens.filter((t) => !used.has(t)) : oldTokens;
  if (available.length === 0) return restoredComments;
  const textblocks = collectTextblocks(nodes, true);
  if (textblocks.length === 0) return restoredComments;

  const flat: BlockWordPiece[] = [];
  const perBlock: GroupSlot[][] = textblocks.map(() => []);
  for (let b = 0; b < textblocks.length; b++) {
    const slots = perBlock[b] ?? [];
    for (const child of textblocks[b]?.content ?? []) {
      if (child.type === "text" && child.text) {
        const attrs = formattingOf(child.marks) ?? {};
        for (const word of wordsOf(child.text, splitWords)) {
          const slotIndex = slots.length;
          const key = plainSpaces(word);
          slots.push({ key, text: word, isWord: isWordText(word), keptUser: false });
          flat.push({ block: b, slotIndex, key, text: word, marks: attrs });
        }
      } else {
        const slotIndex = slots.length;
        slots.push({ isWord: false, keptUser: false });
        flat.push({ block: b, slotIndex, key: `\u0000node:${child.type}`, origNode: child });
      }
    }
  }

  matchWordSlots(available, perBlock);
  const resolvedByBlock = perBlock.map((slots) =>
    resolveGroupMatches(slots, available, false, false, used),
  );
  const byBlock: NodeJSON[][] = textblocks.map(() => []);
  for (const piece of flat) {
    if (piece.block < 0) continue;
    const list = byBlock[piece.block];
    if (!list) continue;
    if (piece.origNode) {
      list.push(piece.origNode);
      continue;
    }
    if (piece.text === undefined || piece.text === "") continue;
    const carried = resolvedByBlock[piece.block]?.[piece.slotIndex];
    let finalMarks = piece.marks ?? {};
    if (carried) {
      const aiMarks = piece.marks ?? {};
      const merged: Attributes = { ...carried };
      if (!(INLINE_CODE_MARK in merged)) {
        if (INLINE_CODE_MARK in aiMarks) merged[INLINE_CODE_MARK] = aiMarks[INLINE_CODE_MARK];
        else for (const em of EMPHASIS_MARKS) if (em in aiMarks) merged[em] = aiMarks[em];
      }
      for (const key of Object.keys(carried)) {
        if (keyedMarkOf(key) === COMMENT_MARK) restoredComments.add(key);
      }
      finalMarks = merged;
    }
    const marks = marksOfRun(finalMarks);
    const prev = list.at(-1);
    if (prev?.type === "text" && prev.text !== undefined && sameVal(prev.marks ?? [], marks)) {
      prev.text += piece.text;
    } else {
      list.push({ type: "text", text: piece.text, ...(marks.length > 0 && { marks }) });
    }
  }
  for (let b = 0; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (block) block.content = byBlock[b] ?? [];
  }
  return restoredComments;
}

const SKIP_COMMON_MARKS: ReadonlySet<string> = new Set([
  "link",
  INLINE_CODE_MARK,
  GENERATED_MARK,
  KEPT_USER_MARK,
]);

/** Marks shared identically by every word token in `tokens`, excluding span-specific marks. */
export function commonMarksOf(tokens: readonly FormattingOldToken[]): Attributes {
  const wordTokens = tokens.filter((t) => isWordText(t.text));
  const checkTokens =
    wordTokens.length > 0 ? wordTokens : tokens.filter((t) => t.text !== undefined);
  const first = checkTokens[0];
  if (!first) return {};
  const out: Attributes = {};
  for (const [key, value] of Object.entries(first.attributes ?? {})) {
    const keyed = keyedMarkOf(key);
    if (
      SKIP_COMMON_MARKS.has(key) ||
      keyed === PROPOSAL_INSERT_MARK ||
      keyed === PROPOSAL_DELETE_MARK ||
      keyed === COMMENT_MARK
    )
      continue;
    const serialized = JSON.stringify(value);
    if (
      checkTokens.every(
        (t) =>
          t.attributes && key in t.attributes && JSON.stringify(t.attributes[key]) === serialized,
      )
    ) {
      out[key] = value;
    }
  }
  return out;
}

const hasCheckAttr = (attrs: Attributes | undefined): boolean =>
  Boolean(attrs && Object.keys(attrs).some((key) => keyedMarkOf(key) === CLAIM_CHECK_MARK));

/** Fallback marks for unmatched tokens in a collapsed hunk, preserving check marks when none matched. */
export function collapsedMarksOf(
  removed: readonly FormattingOldToken[],
  added: readonly FormattingNewToken[],
): Attributes {
  const out = commonMarksOf(removed);
  if (hasCheckAttr(out) || added.some((token) => hasCheckAttr(token.marks))) return out;
  const checked = removed.find(
    (token) => token.text !== undefined && hasCheckAttr(token.attributes),
  );
  for (const [key, value] of Object.entries(checked?.attributes ?? {})) {
    if (keyedMarkOf(key) === CLAIM_CHECK_MARK) out[key] = value;
  }
  return out;
}

/** Clears emphasis when `aligned` has identical words to `oldTokens` and no emphasis of its own. */
export function clearEmphasisOnly<
  T extends { key: string; look?: { bold?: true; italic?: true; strike?: true }; node?: unknown },
>(
  oldTokens: readonly { key: string; attributes?: Attributes; keep?: true; inlineShown?: string }[],
  aligned: readonly T[],
  allow: boolean,
): T[] | null {
  if (!allow) return null;
  const visibleOld = oldTokens.filter((t) => !(t.keep && t.inlineShown === undefined));
  if (aligned.length !== visibleOld.length) return null;
  if (!aligned.every((t, i) => t.key === visibleOld[i]?.key)) return null;
  if (!visibleOld.some((t) => hasEmphasis(t.attributes))) return null;
  return aligned.map((t, i) =>
    t.node || (visibleOld[i]?.attributes && INLINE_CODE_MARK in visibleOld[i].attributes)
      ? t
      : { ...t, look: {} },
  );
}

/** Carries kept formatting onto unchanged words inside a hunk and from removed sibling paragraphs. */
export function carryHunkFormatting<T extends FormattingNewToken>(
  removed: readonly FormattingOldToken[],
  added: readonly T[],
  keepEmphasis: boolean,
  extraOldTokens?: readonly FormattingOldToken[],
  used?: Set<FormattingOldToken>,
): T[] {
  if (added.length === 0) return [...added];
  let out =
    removed.length > 0
      ? (carryKeptFormattingInTokens(removed, [added], keepEmphasis, {
          keepChecks: true,
          used,
        })[0] ?? [...added])
      : [...added];
  if (!extraOldTokens?.length) return out;
  const idx: number[] = [];
  const unmatched: T[] = [];
  for (let i = 0; i < out.length; i++) {
    const tok = out[i];
    if (tok && !tok.kept && !tok.node) {
      idx.push(i);
      unmatched.push(tok);
    }
  }
  if (unmatched.length === 0) return out;
  const carried =
    carryKeptFormattingInTokens(extraOldTokens, [unmatched], false, { used })[0] ?? unmatched;
  out = [...out];
  for (let i = 0; i < idx.length; i++) {
    const at = idx[i];
    const tok = carried[i];
    if (at !== undefined && tok) out[at] = tok;
  }
  return out;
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

/**
 * Picks the split offset inside `[hunk.newFrom, hunk.newTo]` around an omitted `keep` token at
 * `oldTokens[k]` by comparing word matches before vs after `k`, so kept text after an omitted
 * inline picture or page break stays paired with its own side instead of being dumped before `k`.
 */
export function keptHunkSplitPoint(
  oldTokens: readonly { key: string; text?: string }[],
  newTokens: readonly { key: string; text?: string }[],
  hunk: { oldFrom: number; oldTo: number; newFrom: number; newTo: number },
  k: number,
): number {
  if (hunk.newFrom >= hunk.newTo || k + 1 >= hunk.oldTo) return hunk.newTo;
  const leftKeys = new Set<string>();
  for (let i = hunk.oldFrom; i < k; i++) {
    const t = oldTokens[i];
    if (t && isWordText(t.text)) leftKeys.add(t.key);
  }
  const rightKeys = new Set<string>();
  for (let i = k + 1; i < hunk.oldTo; i++) {
    const t = oldTokens[i];
    if (t && isWordText(t.text)) rightKeys.add(t.key);
  }
  const n = hunk.newTo - hunk.newFrom;
  const prefLeft = new Array<number>(n + 1).fill(0);
  const suffRight = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    const t = newTokens[hunk.newFrom + i];
    prefLeft[i + 1] = (prefLeft[i] ?? 0) + (t && isWordText(t.text) && leftKeys.has(t.key) ? 1 : 0);
  }
  for (let i = n - 1; i >= 0; i--) {
    const t = newTokens[hunk.newFrom + i];
    suffRight[i] =
      (suffRight[i + 1] ?? 0) + (t && isWordText(t.text) && rightKeys.has(t.key) ? 1 : 0);
  }
  let bestCut = n;
  let bestScore = (prefLeft[n] ?? 0) + (suffRight[n] ?? 0);
  for (let i = 0; i < n; i++) {
    const score = (prefLeft[i] ?? 0) + (suffRight[i] ?? 0);
    if (score > bestScore) {
      bestScore = score;
      bestCut = i;
    }
  }
  return hunk.newFrom + bestCut;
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
