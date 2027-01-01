import { isWordChange, type Pendings } from "../../mindText";
import type { Token } from "./paragraph";
import { diffTokens, resolvedAway, tokenWords } from "./tokenDiff";
import { applyPushDownInPlace, wordChangeTokens } from "./wholeChanges";

const isWordChar = (token: Token | undefined): boolean =>
  token?.kind === "char" && /[\p{L}\p{N}_]/u.test(token.char);

const FIGURE_PART = String.raw`\p{Sc}?(?:\d+(?:[.,:/]\d+)*|[０-９]+(?:[．，：／][０-９]+)*)(?:\s?(?:%|％|‰|×|[kKmMbB]n?))?`;
const FIGURE_TOKEN = new RegExp(`^${FIGURE_PART}(?:\\s?[—–~～-]\\s?${FIGURE_PART})*$`, "u");

/** Largest word/figure boundary of `tokens` (using `splitWords` via `tokenWords`) at or before `limit`. */
function wordBoundaryAtOrBefore(tokens: readonly Token[], limit: number): number {
  let at = 0;
  for (const word of tokenWords(tokens)) {
    if (at + word.length > limit) break;
    at += word.length;
  }
  return at;
}

/** The `tokenWords` entry starting at `offset`, with its end index, or null if none starts there. */
function wordStartingAt(
  tokens: readonly Token[],
  offset: number,
): { key: string; end: number } | null {
  let at = 0;
  for (const word of tokenWords(tokens)) {
    if (at === offset) return { key: word.key, end: at + word.length };
    at += word.length;
    if (at > offset) return null;
  }
  return null;
}

/**
 * Matches the contiguous tail removed from `base` after `own` against consecutive split
 * paragraphs `after`, returning for each paragraph the `[from, to)` range of tokens carried
 * out of `base` (or `null` when the paragraph wasn't split from `base`).
 */
export function carriedRanges(
  base: readonly Token[],
  own: readonly Token[],
  after: readonly (readonly Token[])[],
  stillWaiting?: ReadonlySet<string>,
): readonly ({ from: number; to: number } | null)[] {
  const gone = resolvedAway(base, [...own, ...after.flat()], stillWaiting);
  const active = base.filter((_, i) => !gone.has(i));
  let prefix = 0;
  while (prefix < active.length && prefix < own.length && active[prefix]?.key === own[prefix]?.key)
    prefix++;
  let lastEqual = 0;
  let x = 0;
  for (const step of diffTokens(active, own)) {
    if (step === "equal") lastEqual = x + 1;
    if (step !== "insert") x++;
  }
  let tailStart = Math.max(prefix, lastEqual);
  for (let k = Math.min(own.length, active.length - tailStart - 1); k >= 1; k--) {
    if (
      (own.length === k || !isWordChar(own[own.length - k - 1])) &&
      isWordChar(active[tailStart + k - 1]) &&
      isWordChar(active[tailStart + k]) &&
      active.slice(tailStart, tailStart + k).every((t, i) => own[own.length - k + i]?.key === t.key)
    ) {
      tailStart += k;
      break;
    }
  }
  const tail = active.slice(tailStart);
  if (tail.length === 0) return after.map(() => null);
  let pos = 0;
  return after.map((tokens) => {
    if (pos < tail.length && tail[pos]?.char === " " && tokens[0]?.char !== " ") pos++;
    const rem = tail.slice(pos);
    if (rem.length === 0 || tokens.length === 0) return null;
    let len = 0;
    while (len < rem.length && len < tokens.length && rem[len]?.key === tokens[len]?.key) len++;
    const end = wordBoundaryAtOrBefore(tokens, len);
    const remWord = len > end ? wordStartingAt(rem, end) : null;
    const tokWord = len > end ? wordStartingAt(tokens, end) : null;
    const editedFigure =
      remWord !== null &&
      tokWord !== null &&
      FIGURE_TOKEN.test(remWord.key) &&
      FIGURE_TOKEN.test(tokWord.key);
    if (editedFigure) pos += remWord.end;
    if (end > 0 && tokens.slice(0, end).some((t) => t.kind !== "char" || t.char.trim() !== "")) {
      if (!editedFigure) pos += end;
      return { from: 0, to: end };
    }
    return null;
  });
}

/**
 * Applies an enclosing Word change (and any pushed-down opposite-kind change) in place to
 * tokens in `range` carried out of an imported paragraph into a split paragraph, leaving
 * newly typed tokens outside `range` untouched.
 */
export function applyCarriedPending(
  tokens: readonly Token[],
  range: { from: number; to: number },
  pending: Pendings,
  pushDown: { del?: boolean; ins?: boolean } | undefined,
): void {
  const inserted = isWordChange(pending.inserted) ? pending.inserted : undefined;
  const deleted = isWordChange(pending.deleted) ? pending.deleted : undefined;
  if (!inserted && !deleted) return;
  const typed = new Set<number>();
  for (let at = 0; at < tokens.length; at++) {
    if (at < range.from || at >= range.to) {
      typed.add(at);
      continue;
    }
    const token = tokens[at] as Token;
    if (
      token.kind === "special" ||
      isWordChange(token.pending.inserted) ||
      isWordChange(token.pending.deleted)
    )
      continue;
    token.pending = {
      ...(inserted && { inserted }),
      ...(deleted && { deleted }),
      ...token.pending,
    };
  }
  applyPushDownInPlace(tokens, pending, pushDown, typed);
}

/**
 * Re-evaluates a split head paragraph together with the tokens carried into its following
 * paragraphs so a mid-word split marks the head fragment under the enclosing Word change
 * in place while keeping genuinely typed tokens live.
 */
export function reconcileSplitHead(
  headTokens: readonly Token[],
  carriedTail: readonly Token[],
  pending: Pendings,
  base: readonly Token[],
  pushDown: { del?: boolean; ins?: boolean } | undefined,
): ReadonlySet<number> {
  const { tokens: combined, typed } = wordChangeTokens(
    [...headTokens, ...carriedTail],
    pending,
    () => base,
    pushDown,
  );
  const headTyped = new Set<number>();
  for (let at = 0; at < headTokens.length; at++) {
    if (typed.has(at)) headTyped.add(at);
    else (headTokens[at] as Token).pending = (combined[at] as Token).pending;
  }
  return headTyped;
}
