/**
 * Write-path preservation for Document chips and inline/floating Word pictures (#4936):
 * - lets existing inline pictures in a paragraph past `holdsVisual` (matched by alt, src, order)
 * - aligns echoed chip/picture text in a rewrite back to its original `OldToken` node
 * - keeps omitted pictures and withheld chips untouched beside the words they stood next to
 */
import * as Y from "yjs";
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { plainSpaces } from "../../shared/plainSpaces";
import { emphasisOf, withoutEmphasisEscapes } from "../answers/markdown";
import { agentImageMarkdown } from "../exports/markdown";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { readImage } from "../mindText";
import { alignRunBoundaries } from "../proposals/inlineFormula";
import { diffWithHeldPairs, type HeldPair, resolveInlineMatches } from "./heldInlineDiff";
import { clearEmphasisOnly } from "./inlineEmphasis";
import { keptHunkSplitPoint } from "./keptFormattingBlocks";
import { holdPictures } from "./pictures";

export { diffWithHeldPairs, type HeldPair };

export interface InlineOldToken {
  key: string;
  text?: string;
  inlineShown?: string;
  keep?: true;
  anchor?: true;
  attributes?: Record<string, unknown>;
  node?: { name: string; attributes: Record<string, unknown>; source?: Y.XmlElement };
}

export interface InlineNewToken {
  key: string;
  text?: string;
  look?: { bold?: true; italic?: true; strike?: true };
  node?: { name: string; attributes: Record<string, unknown>; source?: Y.XmlElement };
}

export interface DiffHunk {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
}

const CHART_FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*chart\b/m;

const legacyPictureOf = (raw: string): string | null =>
  raw.endsWith(`(${PICTURE_IN_NOTE})`)
    ? `${raw.slice(0, -(PICTURE_IN_NOTE.length + 1))}${LEGACY_PICTURE_IN_NOTE})`
    : null;

const matchesAt = (haystack: readonly string[], at: number, needle: readonly string[]): boolean => {
  if (needle.length === 0 || at + needle.length > haystack.length) return false;
  for (let j = 0; j < needle.length; j++) {
    if (haystack[at + j] !== needle[j]) return false;
  }
  return true;
};

/** Builds a `NodeKey` for an inline chip/picture node if `inlineText` renders it; else empty fallback. */
export function inlineNodeKey(
  node: Y.XmlElement,
  key: string,
  inlineText?: (node: Y.XmlElement) => { text: string; keep?: boolean } | null,
): { key: string; shown: string; inlineShown?: string; keep?: true } {
  const inline = inlineText?.(node);
  if (inline && inline.text !== "") {
    return {
      key,
      shown: inline.text,
      inlineShown: inline.text,
      ...(inline.keep && { keep: true as const }),
    };
  }
  return { key, shown: "" };
}

/**
 * True when `text` contains a chart fence or any Markdown picture that does not match the
 * paragraph's own existing inline `"image"` nodes. In-place rewrites require matching in order;
 * multi-Block replacements (`allowReordered`) allow existing pictures in any order.
 */
export function hasExtraInlineVisual(
  element: Y.XmlElement,
  text: string,
  inTable = false,
  allowReordered = false,
): boolean {
  if (CHART_FENCE_LINE.test(text)) return true;
  const sent = holdPictures(text).pictures;
  if (sent.length === 0) return false;
  const existing: string[] = [];
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement && child.nodeName === "image") {
      existing.push(agentImageMarkdown(readImage(child), inTable));
    }
  }
  if (sent.length > existing.length) return true;
  const matches = (candidate: string, raw: string) =>
    candidate === raw || legacyPictureOf(candidate) === raw;
  const remaining = allowReordered ? [...existing] : existing;
  let cursor = 0;
  for (const picture of sent) {
    const at = remaining.findIndex(
      (candidate, i) => (allowReordered || i >= cursor) && matches(candidate, picture.raw),
    );
    if (at < 0) return true;
    if (allowReordered) remaining.splice(at, 1);
    else cursor = at + 1;
  }
  return false;
}

const stripJoiner = (text: string) => text.replaceAll("[\u2060", "[");

function alignInlineNodesWithHeld<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  written: readonly T[],
  tokenize: (text: string) => string[],
): { tokens: T[]; heldPairs: HeldPair[] } {
  if (!oldTokens.some((token) => token.inlineShown !== undefined)) {
    return { tokens: [...written], heldPairs: [] };
  }

  const wordsOf = (raw: string): string[] => {
    const lines = raw.split(/\r?\n/);
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) out.push("\u0000b");
      const line = lines[i] ?? "";
      if (line !== "") {
        out.push(
          ...tokenize(emphasisOf(line)?.plain ?? withoutEmphasisEscapes(line)).map(plainSpaces),
        );
      }
    }
    return out;
  };
  const patterns: { words: string[]; canon: string }[] = [];
  const seenPattern = new Set<string>();
  const addPattern = (raw: string, canon: string) => {
    const words = wordsOf(raw);
    if (words.length === 0) return;
    const id = `${canon}\u0000${words.join("\u0001")}`;
    if (seenPattern.has(id)) return;
    seenPattern.add(id);
    patterns.push({ words, canon });
  };

  const oldKeys: string[] = [];
  const oldIsInline: boolean[] = [];
  for (const token of oldTokens) {
    if (token.inlineShown === undefined) {
      oldKeys.push(token.key);
      oldIsInline.push(false);
      continue;
    }
    const words = wordsOf(token.inlineShown);
    const canon = `\u0000inline:${words.join("\u0001")}`;
    addPattern(token.inlineShown, canon);
    if (/[\r\n]/.test(token.inlineShown)) {
      addPattern(token.inlineShown.replace(/\r?\n+/g, " "), canon);
    }
    const legacy = legacyPictureOf(token.inlineShown);
    if (legacy !== null) addPattern(legacy, canon);
    oldKeys.push(words.length > 0 ? canon : token.key);
    oldIsInline.push(words.length > 0);
  }
  if (patterns.length === 0) return { tokens: [...written], heldPairs: [] };
  patterns.sort((a, b) => b.words.length - a.words.length);

  const newKeys = written.map((token) =>
    token.text !== undefined ? plainSpaces(stripJoiner(token.text)) : token.key,
  );
  const collapsedKeys: string[] = [];
  const collapsedRanges: { start: number; end: number; isInline: boolean }[] = [];
  for (let i = 0; i < newKeys.length; ) {
    const hit = patterns.find((p) => matchesAt(newKeys, i, p.words));
    if (hit) {
      collapsedKeys.push(hit.canon);
      collapsedRanges.push({ start: i, end: i + hit.words.length, isInline: true });
      i += hit.words.length;
    } else {
      collapsedKeys.push(newKeys[i] ?? "");
      collapsedRanges.push({ start: i, end: i + 1, isInline: false });
      i += 1;
    }
  }

  const { matches, held } = resolveInlineMatches(
    oldKeys,
    oldIsInline,
    collapsedKeys,
    collapsedRanges.map((range) => range.isInline),
  );
  const replaceAt = new Map<number, { end: number; oldIdx: number; token: T }>();
  for (const pair of matches) {
    const range = collapsedRanges[pair.newIdx];
    const oldToken = oldTokens[pair.oldIdx];
    if (range?.isInline && oldToken?.inlineShown !== undefined) {
      replaceAt.set(range.start, {
        end: range.end,
        oldIdx: pair.oldIdx,
        token: { key: oldToken.key, ...(oldToken.node && { node: oldToken.node }) } as T,
      });
    }
  }
  if (replaceAt.size === 0) return { tokens: [...written], heldPairs: [] };

  const out: T[] = [];
  const heldPairs: HeldPair[] = [];
  for (let i = 0; i < written.length; ) {
    const hit = replaceAt.get(i);
    if (hit) {
      if (held) heldPairs.push({ oldIdx: hit.oldIdx, newIdx: out.length });
      out.push(hit.token);
      i = hit.end;
    } else {
      const item = written[i];
      if (item !== undefined) out.push(item);
      i += 1;
    }
  }
  return { tokens: out, heldPairs };
}

/**
 * Aligns echoed chip and picture text in `written` back to the paragraph's existing inline
 * `OldToken`s, matching duplicates in order and leaving newly typed names as plain text.
 */
export function alignInlineNodes<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  written: readonly T[],
  tokenize: (text: string) => string[],
): T[] {
  return alignInlineNodesWithHeld(oldTokens, written, tokenize).tokens;
}

/**
 * Aligns echoed inline chips/pictures and strips formatting-only diffs on inline code runs
 * so `writeHunks` diffs cleanly against the paragraph's existing tokens (#2362, #4936).
 */
export function prepareRewriteTokens<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  written: readonly T[],
  tokenize: (text: string) => string[],
  allowEmphasisRemoval = true,
  alignTokens?: readonly InlineOldToken[],
): { tokens: T[]; looked: boolean; heldPairs: HeldPair[] } {
  const ref = alignTokens ?? oldTokens;
  const reconciled = alignRunBoundaries(ref, written, tokenize);
  const { tokens: aligned, heldPairs } = alignInlineNodesWithHeld(oldTokens, reconciled, tokenize);
  const looked = aligned.some((token) => token.look);
  if (!looked) {
    const cleared = clearEmphasisOnly(ref, aligned, allowEmphasisRemoval);
    return { tokens: cleared ?? aligned, looked: cleared !== null, heldPairs };
  }
  const steps = diffWithHeldPairs(
    ref.map((t) => t.key),
    aligned.map((t) => t.key),
    alignTokens ? [] : heldPairs,
  );
  const kept = [...aligned];
  for (let from = 0, to = 0, i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step === "equal" && kept[to]?.look && INLINE_CODE_MARK in (ref[from]?.attributes ?? {})) {
      kept[to] = { ...(kept[to] as T), look: {} };
    }
    if (step !== "insert") from++;
    if (step !== "delete") to++;
  }
  return { tokens: kept, looked: true, heldPairs };
}

/**
 * Splits diff hunks around any `keep: true` inline node (inline/floating picture or withheld chip)
 * so it is never deleted or re-inserted, staying as the exact same Yjs node beside its words.
 */
export function splitHunksAroundKept(
  hunks: readonly DiffHunk[],
  oldTokens: readonly InlineOldToken[],
  newTokens: readonly InlineNewToken[],
): DiffHunk[] {
  if (!oldTokens.some((token) => token.keep || token.anchor || token.inlineShown !== undefined))
    return [...hunks];
  const out: DiffHunk[] = [];
  const split = (hunk: DiffHunk) => {
    // Partition around matched inline-node anchors first so an omitted picture never absorbs a
    // later echoed picture's token into its preceding sub-hunk.
    for (let k = hunk.oldFrom; k < hunk.oldTo; k++) {
      const token = oldTokens[k];
      if (!token || (!token.keep && !token.anchor && token.inlineShown === undefined)) continue;
      const newMatch = newTokens.findIndex(
        (each, idx) => idx >= hunk.newFrom && idx < hunk.newTo && each.key === token.key,
      );
      if (newMatch >= 0) {
        split({ oldFrom: hunk.oldFrom, oldTo: k, newFrom: hunk.newFrom, newTo: newMatch });
        split({ oldFrom: k + 1, oldTo: hunk.oldTo, newFrom: newMatch + 1, newTo: hunk.newTo });
        return;
      }
    }
    for (let k = hunk.oldFrom; k < hunk.oldTo; k++) {
      if (!oldTokens[k]?.keep) continue;
      const cut =
        k > hunk.oldFrom ? keptHunkSplitPoint(oldTokens, newTokens, hunk, k) : hunk.newFrom;
      if (k > hunk.oldFrom)
        split({ oldFrom: hunk.oldFrom, oldTo: k, newFrom: hunk.newFrom, newTo: cut });
      split({ oldFrom: k + 1, oldTo: hunk.oldTo, newFrom: cut, newTo: hunk.newTo });
      return;
    }
    if (hunk.oldFrom < hunk.oldTo || hunk.newFrom < hunk.newTo) out.push(hunk);
  };
  for (const hunk of hunks) split(hunk);
  return out;
}

/**
 * Aligns echoed inline nodes from a replaced paragraph into one replacement block's tokens,
 * recording placed keys so omitted kept nodes are not duplicated after a table.
 */
export function alignBlockInline<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  tokens: readonly T[],
  tokenize: (text: string) => string[],
  placed: Set<string>,
): T[] {
  if (!oldTokens.some((token) => token.inlineShown !== undefined)) return [...tokens];
  const available = oldTokens.filter((token) => !placed.has(token.key));
  const aligned = alignInlineNodes(available, tokens, tokenize);
  for (const token of aligned) {
    if (token.node && oldTokens.some((each) => each.key === token.key)) placed.add(token.key);
  }
  return aligned;
}

/**
 * Aligns echoed inline nodes from a replaced paragraph into each cell of a replacement table,
 * recording placed keys so omitted kept nodes are only appended once after the table.
 */
export function alignTableInline<T extends InlineNewToken, Table extends { rows: T[][][] }>(
  oldTokens: readonly InlineOldToken[],
  table: Table,
  tokenize: (text: string) => string[],
  placed: Set<string>,
): Table {
  if (!oldTokens.some((token) => token.inlineShown !== undefined)) return table;
  return {
    ...table,
    rows: table.rows.map((row) =>
      row.map((cell) => alignBlockInline(oldTokens, cell, tokenize, placed)),
    ),
  };
}
