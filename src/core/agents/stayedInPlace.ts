/**
 * Tracks and formats kept inline pieces (inline/floating pictures, visible Word atoms, page
 * breaks, withheld Document chips) that stayed in the Note when an AI's rewrite left them out.
 */
import type { MessageKey, MessageParams } from "../../shared/i18n";
import { PAGE_BREAK_NODE, WORD_ATOM_NODE } from "../api";
import { hasEmphasis, isWordText } from "./keptFormatting";

export const PAGE_BREAK_STAYED = "\u0000pageBreak";
export const FORMATTING_STAYED = "\u0000formatting";

const stripJoiner = (text: string) => text.replaceAll("[\u2060", "[");

/** Words the AI read for an omitted `keep` piece that stayed, or null for invisible Word markers. */
export function stayedLabelOf(token: {
  keep?: true;
  inlineShown?: string;
  node?: { name: string; attributes?: Record<string, unknown> };
}): string | null {
  if (!token.keep || !token.node) return null;
  if (
    token.node.name === PAGE_BREAK_NODE ||
    (token.node.name === WORD_ATOM_NODE && token.node.attributes?.kind === "pageBreak")
  ) {
    return PAGE_BREAK_STAYED;
  }
  return token.inlineShown ? stripJoiner(token.inlineShown) : null;
}

/** Records labels of kept pieces in `oldTokens` whose keys are not in `matchedKeys`. */
export function collectOmittedKept(
  oldTokens: readonly {
    key: string;
    keep?: true;
    inlineShown?: string;
    node?: { name: string; attributes?: Record<string, unknown> };
  }[],
  matchedKeys: ReadonlySet<string>,
  into: string[],
): void {
  for (const token of oldTokens) {
    if (matchedKeys.has(token.key)) continue;
    const label = stayedLabelOf(token);
    if (label !== null) into.push(label);
  }
}

/** Returns kept inline nodes from `oldTokens` not in `matchedKeys`, recording their `stayed` labels. */
export function unplacedKeptTokens<
  TNode extends { name: string; attributes?: Record<string, unknown> },
>(
  oldTokens: readonly { key: string; keep?: true; inlineShown?: string; node?: TNode }[],
  matchedKeys: ReadonlySet<string>,
  stayed: string[],
): { key: string; node: TNode }[] {
  const kept: { key: string; node: TNode }[] = [];
  for (const token of oldTokens) {
    if (!token.keep || !token.node || matchedKeys.has(token.key)) continue;
    kept.push({ key: token.key, node: token.node });
    const label = stayedLabelOf(token);
    if (label !== null) stayed.push(label);
  }
  return kept;
}

/** Formats the short `stayed` field for `propose_changes` when omitted kept pieces stayed. */
export function formatStayedInPlace(
  rawStayed: readonly string[] | undefined,
  clipFn: (value: string, max: number) => string,
  t: (key: MessageKey, params?: MessageParams) => string,
): string | undefined {
  if (!rawStayed || rawStayed.length === 0) return undefined;
  const formattingStayed = rawStayed.includes(FORMATTING_STAYED);
  const items = [
    ...new Set(
      rawStayed
        .filter((raw) => raw !== FORMATTING_STAYED)
        .map((raw) =>
          raw === PAGE_BREAK_STAYED
            ? t("wordAtom.kind.pageBreak")
            : clipFn(raw.replace(/\s+/g, " ").trim(), 80),
        ),
    ),
  ];
  const parts: string[] = [];
  if (items.length > 0) {
    parts.push(
      t(
        items.length === 1
          ? "agents.propose.stayedInPlace.one"
          : "agents.propose.stayedInPlace.other",
        { items: items.join(t("agents.propose.namesJoin")) },
      ),
    );
  }
  if (formattingStayed) parts.push(t("agents.propose.formattingStayed"));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Whether any emphasized word in `oldTokens` survived outside `hunks`. */
export function hasUntouchedEmphasis(
  oldTokens: readonly { text?: string; node?: unknown; attributes?: Record<string, unknown> }[],
  hunks: readonly { oldFrom: number; oldTo: number }[],
): boolean {
  return oldTokens.some(
    (tok, i) =>
      !tok.node &&
      isWordText(tok.text) &&
      hasEmphasis(tok.attributes) &&
      !hunks.some((h) => i >= h.oldFrom && i < h.oldTo),
  );
}

/** Whether any added word token in a hunk keeps emphasis (carried or from surrounding marks). */
export function hasAddedEmphasis(
  added: readonly {
    text?: string;
    node?: unknown;
    kept?: true;
    marks?: Record<string, unknown>;
  }[],
  fallbackMarks: Record<string, unknown>,
): boolean {
  return added.some(
    (tok) =>
      !tok.node &&
      isWordText(tok.text) &&
      (hasEmphasis(tok.marks) || (!tok.kept && hasEmphasis(fallbackMarks))),
  );
}
