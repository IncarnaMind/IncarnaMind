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
import { diffSteps } from "../proposals/diff";
import { holdPictures } from "./pictures";

export interface InlineOldToken {
  key: string;
  inlineShown?: string;
  keep?: true;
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

const hasSubsequence = (haystack: readonly string[], needle: readonly string[]): boolean => {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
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
 * paragraph's own existing inline `"image"` nodes in order (by exact alt and source).
 */
export function hasExtraInlineVisual(
  element: Y.XmlElement,
  text: string,
  inTable = false,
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
  let cursor = 0;
  for (const picture of sent) {
    let matched = false;
    while (cursor < existing.length) {
      const candidate = existing[cursor];
      cursor += 1;
      if (
        candidate !== undefined &&
        (candidate === picture.raw || legacyPictureOf(candidate) === picture.raw)
      ) {
        matched = true;
        break;
      }
    }
    if (!matched) return true;
  }
  return false;
}

const stripJoiner = (text: string) => text.replaceAll("[\u2060", "[");

/**
 * Aligns echoed chip and picture text in `written` back to the paragraph's existing inline
 * `OldToken`s, matching duplicates in order and leaving newly typed names as plain text.
 */
export function alignInlineNodes<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  written: readonly T[],
  tokenize: (text: string) => string[],
): T[] {
  if (!oldTokens.some((token) => token.inlineShown !== undefined)) return [...written];

  const newKeys = written.map((token) =>
    token.text !== undefined ? plainSpaces(stripJoiner(token.text)) : token.key,
  );
  const expandedKeys: string[] = [];
  const spans: { oldIndex: number; start: number; end: number }[] = [];
  for (let i = 0; i < oldTokens.length; i++) {
    const token = oldTokens[i];
    if (!token) continue;
    if (token.inlineShown === undefined) {
      expandedKeys.push(token.key);
      continue;
    }
    const legacy = legacyPictureOf(token.inlineShown);
    const shown =
      legacy !== null && hasSubsequence(newKeys, tokenize(legacy).map(plainSpaces))
        ? legacy
        : token.inlineShown;
    const plain = emphasisOf(shown)?.plain ?? withoutEmphasisEscapes(shown);
    const words = tokenize(plain);
    if (words.length === 0) {
      expandedKeys.push(token.key);
      continue;
    }
    const start = expandedKeys.length;
    for (const word of words) expandedKeys.push(plainSpaces(word));
    spans.push({ oldIndex: i, start, end: expandedKeys.length });
  }
  if (spans.length === 0) return [...written];

  const steps = diffSteps(expandedKeys, newKeys);

  // Map each matched expandedOld index to its matched written index.
  const matchOf = new Map<number, number>();
  let oldAt = 0;
  let newAt = 0;
  for (const step of steps) {
    if (step === "equal") {
      matchOf.set(oldAt, newAt);
      oldAt += 1;
      newAt += 1;
    } else if (step === "delete") {
      oldAt += 1;
    } else {
      newAt += 1;
    }
  }

  // Collapse each fully-and-contiguously matched inline-node span into its original OldToken.
  const replaceAt = new Map<number, { end: number; token: T }>();
  for (const span of spans) {
    const first = matchOf.get(span.start);
    if (first === undefined) continue;
    let contiguous = true;
    for (let k = span.start; k < span.end; k++) {
      if (matchOf.get(k) !== first + (k - span.start)) {
        contiguous = false;
        break;
      }
    }
    if (!contiguous) continue;
    const oldToken = oldTokens[span.oldIndex];
    if (!oldToken) continue;
    replaceAt.set(first, {
      end: first + (span.end - span.start),
      token: { key: oldToken.key, ...(oldToken.node && { node: oldToken.node }) } as T,
    });
  }
  if (replaceAt.size === 0) return [...written];

  const out: T[] = [];
  for (let i = 0; i < written.length; ) {
    const hit = replaceAt.get(i);
    if (hit) {
      out.push(hit.token);
      i = hit.end;
    } else {
      const item = written[i];
      if (item !== undefined) out.push(item);
      i += 1;
    }
  }
  return out;
}

/**
 * Aligns echoed inline chips/pictures and strips formatting-only diffs on inline code runs
 * so `writeHunks` diffs cleanly against the paragraph's existing tokens (#2362, #4936).
 */
export function prepareRewriteTokens<T extends InlineNewToken>(
  oldTokens: readonly InlineOldToken[],
  written: readonly T[],
  tokenize: (text: string) => string[],
): { tokens: T[]; looked: boolean } {
  const aligned = alignInlineNodes(oldTokens, written, tokenize);
  const looked = aligned.some((token) => token.look);
  if (!looked) return { tokens: aligned, looked: false };
  const steps = diffSteps(
    oldTokens.map((token) => token.key),
    aligned.map((token) => token.key),
  );
  const kept = [...aligned];
  let from = 0;
  let to = 0;
  for (const step of steps) {
    const was = oldTokens[from];
    const now = kept[to];
    if (step === "equal" && now?.look && was?.attributes && INLINE_CODE_MARK in was.attributes) {
      kept[to] = { ...now, look: {} };
    }
    if (step !== "insert") from++;
    if (step !== "delete") to++;
  }
  return { tokens: kept, looked: true };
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
  if (!oldTokens.some((token) => token.keep || token.inlineShown !== undefined)) return [...hunks];
  const out: DiffHunk[] = [];
  const split = (hunk: DiffHunk) => {
    // Partition around matched inline-node anchors first so an omitted picture never absorbs a
    // later echoed picture's token into its preceding sub-hunk.
    for (let k = hunk.oldFrom; k < hunk.oldTo; k++) {
      const token = oldTokens[k];
      if (!token || (!token.keep && token.inlineShown === undefined)) continue;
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
      const token = oldTokens[k];
      if (!token?.keep) continue;
      if (k > hunk.oldFrom) {
        split({ oldFrom: hunk.oldFrom, oldTo: k, newFrom: hunk.newFrom, newTo: hunk.newTo });
        split({ oldFrom: k + 1, oldTo: hunk.oldTo, newFrom: hunk.newTo, newTo: hunk.newTo });
      } else {
        split({ oldFrom: k + 1, oldTo: hunk.oldTo, newFrom: hunk.newFrom, newTo: hunk.newTo });
      }
      return;
    }
    if (hunk.oldFrom < hunk.oldTo || hunk.newFrom < hunk.newTo) out.push(hunk);
  };
  for (const hunk of hunks) split(hunk);
  return out;
}
