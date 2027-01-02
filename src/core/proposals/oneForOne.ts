/**
 * Multi-paragraph and table handling for one-paragraph agent rewrites (`oneForOne`): carries kept
 * formatting across all output paragraphs/cells in Note order, reserves retained words before
 * formatting sibling additions, and keeps the best-matching existing Block in place.
 */
import type * as Y from "yjs";
import { bestMatchingBlockIndex } from "../agents/keptBlockMatch";
import {
  carryKeptFormattingInTokens,
  type FormattingNewToken,
  type FormattingOldToken,
  type GroupSlot,
  isWordText,
  matchWordSlots,
} from "../agents/keptFormatting";
import type { BlockKind } from "../api";
import { kindBeside } from "./blockKinds";
import { diffSteps } from "./diff";

export interface OneForOneParagraph<T extends FormattingNewToken> {
  kind: BlockKind | "table" | null;
  tokens: T[];
  table?: { rows: T[][][] };
}

/** Runs one shared `carryKeptFormattingInTokens` pass across paragraphs and table cells. */
export function formatParagraphGroups<
  T extends FormattingNewToken,
  P extends { tokens: T[]; table?: { rows: T[][][] } },
>(
  oldTokens: readonly FormattingOldToken[],
  list: readonly P[],
  used?: Set<FormattingOldToken>,
): P[] {
  const groups: T[][] = [];
  for (const p of list) {
    if (p.table) {
      for (const row of p.table.rows) for (const cell of row) groups.push(cell);
    } else groups.push(p.tokens);
  }
  const formatted = carryKeptFormattingInTokens(oldTokens, groups, false, { used });
  let cursor = 0;
  return list.map((p) => {
    if (!p.table) return { ...p, tokens: formatted[cursor++] ?? p.tokens };
    const rows = p.table.rows.map((row) => row.map(() => formatted[cursor++] ?? []));
    return { ...p, table: { ...p.table, rows }, tokens: rows.flat(2) };
  });
}

function jointParagraphMatches<T extends FormattingNewToken, P extends OneForOneParagraph<T>>(
  oldTokens: readonly FormattingOldToken[],
  paragraphs: readonly P[],
): GroupSlot[][] {
  const perParagraph: GroupSlot[][] = paragraphs.map((p) =>
    p.tokens.map((t) => ({
      key: t.key,
      text: t.text,
      isWord: !t.node && isWordText(t.text),
      keptUser: false,
    })),
  );
  matchWordSlots(oldTokens, perParagraph);
  return perParagraph;
}

/**
 * Handles a finished `oneForOne` rewrite of a single segment into a table or multiple Blocks.
 * Returns true when it handled all paragraphs; false to fall through to single-paragraph pairing.
 */
export function runOneForOne<
  T extends FormattingNewToken,
  P extends OneForOneParagraph<T>,
>(params: {
  segment: {
    element: Y.XmlElement;
    kind: BlockKind;
    tokens: readonly (FormattingOldToken & { keep?: true; inlineShown?: string })[];
  };
  paragraphs: readonly P[];
  orderedOldTokens?: readonly FormattingOldToken[];
  used?: Set<FormattingOldToken>;
  setPlaceBefore: () => void;
  pairWith: (paragraph: P) => void;
  addNew: (paragraph: P, alignInline: boolean) => void;
}): boolean {
  const { segment, paragraphs, orderedOldTokens, used, setPlaceBefore, pairWith, addNew } = params;
  if (paragraphs.length === 0) return false;
  const formatOld = orderedOldTokens ?? segment.tokens;
  if (paragraphs.length === 1 && paragraphs[0]?.table) {
    const [formattedTable] = formatParagraphGroups(formatOld, [paragraphs[0]], used);
    if (formattedTable) addNew(formattedTable, true);
    return true;
  }
  if (paragraphs.length <= 1) return false;
  const candidates = paragraphs.map((p) => ({
    kind: p.table || p.kind === "table" ? "table" : kindBeside(segment.kind, p.kind, true),
    tokens: p.tokens,
    isTable: Boolean(p.table),
  }));
  let match = bestMatchingBlockIndex(segment.tokens, segment.kind, candidates);
  // Match all output paragraphs jointly against `segment.tokens` in Note order so splitting a
  // paragraph never lets the later half steal repeated words from the earlier half.
  const jointSlots = jointParagraphMatches(segment.tokens, paragraphs);
  const totalSegWords = segment.tokens.filter((t) => !t.node && isWordText(t.text)).length;
  const matchedWordsAt = (idx: number) =>
    (jointSlots[idx] ?? []).filter((slot) => slot.matched !== undefined).length;
  const compatibleAt = (idx: number) => {
    const cand = candidates[idx];
    return Boolean(cand && !cand.isTable && (cand.kind === null || cand.kind === segment.kind));
  };
  // When splitting one paragraph in two (not prepending a new Block before an untouched original),
  // keep the first compatible half in place so it keeps the Block id, footnotes, and prefix order.
  if (match && !match.exact && match.index > 0 && totalSegWords > 0 && compatibleAt(0)) {
    const firstShare = matchedWordsAt(0) / totalSegWords;
    const pickedShare = matchedWordsAt(match.index) / totalSegWords;
    if (firstShare >= 0.25 && pickedShare < 0.75) {
      match = { index: 0, exact: false };
    }
  }
  // If `segment` holds an inline picture/atom echoed in one candidate paragraph (and not in the
  // word-overlap winner), pair `segment` with the candidate that echoes it so the inline node
  // stays live instead of turning into plain text beside a spurious `stayed` warning.
  const keptShown = segment.tokens
    .map((t) => (t.keep && t.inlineShown ? t.inlineShown.replaceAll("[\u2060", "[") : ""))
    .filter((s) => s !== "");
  if (keptShown.length > 0) {
    const echoedCount = (p: P) => {
      const raw = p.tokens.map((t) => t.text ?? "").join("");
      return keptShown.filter((needle) => raw.includes(needle)).length;
    };
    const currentEchoed = match ? echoedCount(paragraphs[match.index] as P) : 0;
    let bestEchoIdx = -1;
    let bestEcho = currentEchoed;
    for (let i = 0; i < paragraphs.length; i++) {
      const para = paragraphs[i];
      if (!para || !compatibleAt(i)) continue;
      const count = echoedCount(para);
      if (count > bestEcho) {
        bestEcho = count;
        bestEchoIdx = i;
      }
    }
    if (bestEchoIdx >= 0) match = { index: bestEchoIdx, exact: false };
  }
  const sideKind = (p: P): P =>
    p.table || p.kind === "table"
      ? p
      : {
          ...p,
          kind:
            kindBeside(segment.kind, p.kind, false) ??
            (segment.kind.startsWith("heading:") ? "paragraph" : null),
        };
  const sharedUsed = used ?? new Set<FormattingOldToken>();
  if (match) {
    const matched = paragraphs[match.index];
    // Reserve `jointSlots[match.index]` to preserve Note order across sibling paragraphs, swapping
    // to the exact token `diffSteps` retains in place whenever `pairWith` keeps a differently
    // formatted occurrence (e.g. a distinct link on a repeated word).
    const reserved = new Set<FormattingOldToken>();
    if (match.exact) {
      for (const token of segment.tokens) reserved.add(token);
    } else if (matched) {
      const jointMatched = (jointSlots[match.index] ?? []).map((slot) => slot.matched);
      for (const tok of jointMatched) if (tok) reserved.add(tok);
      const steps = diffSteps(
        segment.tokens.map((t) => t.key),
        matched.tokens.map((t) => t.key),
      );
      let oldAt = 0;
      let newAt = 0;
      for (const step of steps) {
        if (step === "insert") {
          newAt += 1;
          continue;
        }
        if (step === "equal") {
          const keptTok = segment.tokens[oldAt];
          const jointTok = jointMatched[newAt];
          if (
            keptTok &&
            jointTok &&
            keptTok !== jointTok &&
            JSON.stringify(keptTok.attributes ?? {}) !== JSON.stringify(jointTok.attributes ?? {})
          ) {
            reserved.delete(jointTok);
            reserved.add(keptTok);
          }
          newAt += 1;
        }
        oldAt += 1;
      }
    }
    const sideUsed = new Set<FormattingOldToken>([...sharedUsed, ...reserved]);
    const before = paragraphs.slice(0, match.index);
    const after = paragraphs.slice(match.index + 1);
    const formattedSides = formatParagraphGroups(formatOld, [...before, ...after], sideUsed);
    for (const token of sideUsed) if (!reserved.has(token)) sharedUsed.add(token);
    const formattedBefore = formattedSides.slice(0, before.length);
    const formattedAfter = formattedSides.slice(before.length);
    if (formattedBefore.length > 0) {
      setPlaceBefore();
      for (const p of formattedBefore) addNew(sideKind(p), false);
    }
    if (matched) pairWith(matched);
    for (const p of formattedAfter) addNew(sideKind(p), false);
    return true;
  }
  // No Block matched `segment`: rewrite `segment` in place with `paragraphs[0]` when compatible
  // (as `main` does), or replace `segment` whole when `paragraphs[0]` is a table or other kind.
  const first = paragraphs[0];
  const firstKind =
    first && !first.table && first.kind !== "table"
      ? kindBeside(segment.kind, first.kind, true)
      : "table";
  if (first && firstKind !== "table" && (firstKind === null || firstKind === segment.kind)) {
    pairWith(first);
    const formattedRest = formatParagraphGroups(formatOld, paragraphs.slice(1), sharedUsed);
    for (const p of formattedRest) addNew(sideKind(p), false);
    return true;
  }
  const formatted = formatParagraphGroups(formatOld, paragraphs, sharedUsed);
  for (const p of formatted) addNew(sideKind(p), true);
  return true;
}
