/**
 * In which cell a change of a table row is made. A file's check judges a row whole and keeps the
 * result on its first filled cell, while the wrong words are nearly always in another: a form's
 * "No" beside its question.
 */
import type { ClaimChange } from "../core/api";
import { changedSentence } from "./checkChange";

export interface CellChange {
  /** Which of the row's cells, and its words. */
  at: number;
  cell: string;
  /** The change, of words `cell` holds once. */
  change: ClaimChange;
}

const onlyOne = <Each>(found: readonly Each[]): Each | null =>
  found.length === 1 ? (found[0] ?? null) : null;

/**
 * A cell that is those words comes before one that holds them: 是 is an answer, and a word of its
 * question. Null where they aren't one cell's.
 */
export function cellChange(cells: readonly string[], change: ClaimChange): CellChange | null {
  const words = change.replace.trim();
  if (words === "") return null;
  const first = cells.findIndex((cell) => cell.trim() !== "");
  const all = cells.map((cell, at) => ({ cell, at }));
  const values = all.slice(first + 1);
  const whole = values.filter(({ cell }) => cell.trim() === words);
  if (whole.length > 0) {
    const found = onlyOne(whole);
    return found && { ...found, change: { ...change, replace: found.cell } };
  }
  const holding = values.filter(({ cell }) => cell.includes(change.replace));
  const found = onlyOne(holding.length > 0 ? holding : all.slice(first, first + 1));
  return found && changedSentence(found.cell, change) !== null ? { ...found, change } : null;
}

/** The row's cells with the change made in one. */
export function changedCells(cells: readonly string[], change: ClaimChange): string[] | null {
  const found = cellChange(cells, change);
  const changed = found && changedSentence(found.cell, found.change);
  return found && changed !== null ? cells.with(found.at, changed) : null;
}
