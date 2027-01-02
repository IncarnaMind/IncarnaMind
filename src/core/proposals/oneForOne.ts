/**
 * Multi-paragraph and table handling for one-paragraph agent rewrites (`oneForOne`): carries kept
 * formatting across all output paragraphs/cells in one diff pass and keeps the best-matching
 * existing Block in place when the AI adds Blocks before or after it.
 */
import type * as Y from "yjs";
import { bestMatchingBlockIndex } from "../agents/keptBlockMatch";
import {
  carryKeptFormattingInTokens,
  type FormattingNewToken,
  type FormattingOldToken,
} from "../agents/keptFormatting";
import type { BlockKind } from "../api";
import { kindBeside } from "./blockKinds";

export interface OneForOneParagraph<T extends FormattingNewToken> {
  kind: BlockKind | "table" | null;
  tokens: T[];
  table?: { rows: T[][][] };
}

/** Runs one shared `carryKeptFormattingInTokens` pass across paragraphs and table cells. */
export function formatParagraphGroups<
  T extends FormattingNewToken,
  P extends { tokens: T[]; table?: { rows: T[][][] } },
>(oldTokens: readonly FormattingOldToken[], list: readonly P[]): P[] {
  const groups: T[][] = [];
  for (const p of list) {
    if (p.table) {
      for (const row of p.table.rows) for (const cell of row) groups.push(cell);
    } else groups.push(p.tokens);
  }
  const formatted = carryKeptFormattingInTokens(oldTokens, groups, false);
  let cursor = 0;
  return list.map((p) => {
    if (!p.table) return { ...p, tokens: formatted[cursor++] ?? p.tokens };
    const rows = p.table.rows.map((row) => row.map(() => formatted[cursor++] ?? []));
    return { ...p, table: { ...p.table, rows }, tokens: rows.flat(2) };
  });
}

/**
 * Handles a finished `oneForOne` rewrite of a single segment into a table or multiple Blocks.
 * Returns true when it handled all paragraphs; false to fall through to single-paragraph pairing.
 */
export function runOneForOne<
  T extends FormattingNewToken,
  P extends OneForOneParagraph<T>,
>(params: {
  segment: { element: Y.XmlElement; kind: BlockKind; tokens: readonly FormattingOldToken[] };
  paragraphs: readonly P[];
  extraOldTokens?: readonly FormattingOldToken[];
  setPlaceBefore: () => void;
  pairWith: (paragraph: P) => void;
  addNew: (paragraph: P, alignInline: boolean) => void;
}): boolean {
  const { segment, paragraphs, extraOldTokens, setPlaceBefore, pairWith, addNew } = params;
  if (paragraphs.length === 0) return false;
  const formatOld = extraOldTokens ? [...segment.tokens, ...extraOldTokens] : segment.tokens;
  if (paragraphs.length === 1 && paragraphs[0]?.table) {
    const [formattedTable] = formatParagraphGroups(formatOld, [paragraphs[0]]);
    if (formattedTable) addNew(formattedTable, true);
    return true;
  }
  if (paragraphs.length <= 1) return false;
  const match = bestMatchingBlockIndex(
    segment.tokens,
    segment.kind,
    paragraphs.map((p) => ({
      kind: p.table || p.kind === "table" ? "table" : kindBeside(segment.kind, p.kind, true),
      tokens: p.tokens,
      isTable: Boolean(p.table),
    })),
  );
  const formatted = formatParagraphGroups(formatOld, paragraphs);
  const sideKind = (p: P): P =>
    p.table || p.kind === "table"
      ? p
      : {
          ...p,
          kind:
            kindBeside(segment.kind, p.kind, false) ??
            (segment.kind.startsWith("heading:") ? "paragraph" : null),
        };
  if (match) {
    if (match.index > 0) {
      setPlaceBefore();
      for (const p of formatted.slice(0, match.index)) addNew(sideKind(p), false);
    }
    const matched = paragraphs[match.index];
    if (matched) pairWith(matched);
    for (const p of formatted.slice(match.index + 1)) addNew(sideKind(p), false);
  } else {
    for (const p of formatted) addNew(sideKind(p), true);
  }
  return true;
}
