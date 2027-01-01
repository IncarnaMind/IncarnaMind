/** Which of the places a quote stands in is its own. */
import type { PieceRange } from "../../../shared/quoteMatch";
import type { PreparedPieces } from "../../../shared/quotePieces";

/** The last place `quote` stands, or its only one; null when it stands in several. */
export function pickPlace(
  pieces: PreparedPieces,
  quote: string,
  pick: "last" | "only",
): PieceRange[] | null {
  const found: PieceRange[][] = [];
  pieces.find(quote, (ranges) => {
    found.push(ranges);
    return false;
  });
  return (pick === "last" || found.length === 1 ? found.at(-1) : null) ?? null;
}

/** The most merged labels a table's row stands beside. */
const MOST_MERGED = 3;

/**
 * A table's row is read with the merged labels it stands beside, which are drawn only once, at
 * their top (#5198): the rest of its cells, where they stand in one place alone.
 */
export function withoutMergedLabel(pieces: PreparedPieces, quote: string): string | null {
  const cells = quote.split("\t");
  if (cells.length < 3 || quote.includes("\n")) return null;
  for (let from = 1; from <= MOST_MERGED && cells.length - from >= 2; from++) {
    const rest = cells.slice(from).join("\t");
    if (pickPlace(pieces, rest, "only")) return rest;
  }
  return null;
}
