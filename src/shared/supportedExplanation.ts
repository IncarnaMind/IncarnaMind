/**
 * Explanation stored on a supported mark (such as why an older dated Document was set aside,
 * #4376), or null when none was stored or `says` only repeats a shown quote verbatim.
 */
export function supportedExplanation(
  says: string | null | undefined,
  quotes: readonly (string | null | undefined)[],
): string | null {
  const trimmed = says?.trim() ?? "";
  return trimmed !== "" && !quotes.some((q) => (q?.trim() ?? "") === trimmed) ? trimmed : null;
}
