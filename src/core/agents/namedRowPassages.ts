/**
 * The Passages that name a table row (#5150). A bill's row shares its number and its quantity with
 * any time sheet, so a search by all its words can rank those above the price list that says
 * "Door hook" and 32.
 */
import { keywordTerms } from "../documents/keywords";
import { takeTurns } from "./diversePassages";
import type { TextPeriods } from "./ownPeriodPassages";
import { FIGURE } from "./passageStatements";
import { textHoldsRow } from "./workbookCellCover";
import { workbookFigureOf } from "./workbookFigureForms";
import type { WorkbookPassageCandidate } from "./workbookRowPassages";

/** The most Documents a row is given for its name. */
const NAMING_DOCUMENTS = 4;

/** The figures of a row in the other ways a file may write them: 32 for 32.00, 1450 for 1,450.00. */
export const otherFormsIn = (text: string): string =>
  (text.match(FIGURE) ?? [])
    .flatMap((figure) => workbookFigureOf(figure)?.otherForms ?? [])
    .filter((form) => !form.endsWith("%"))
    .join(" ");

export interface NamedRow<P> {
  /** Every Passage found for the row, those that name it first. */
  readonly ranked: readonly P[];
  /** The best Passage of each Document that names it. */
  readonly naming: readonly P[];
  /** The words of its name, by which the part of a Passage to show is picked. */
  readonly terms: readonly string[];
}

/** Whether a Document is for a part of a year. */
export type IsOfMonth = (documentId: string) => boolean;

/** Each month's file names the same rows, so a row's period picks among them, not its name. */
export const ofMonth =
  (periods: TextPeriods | undefined): IsOfMonth =>
  (documentId) =>
    periods?.periodOf(documentId)?.part !== undefined;

/** What was `found` for a row called `name`, with the Passages of `byName` that name it first. */
export function namedRow<P extends WorkbookPassageCandidate>(
  name: string,
  found: readonly P[],
  byName: readonly P[],
  isOfMonth: IsOfMonth,
): NamedRow<P> {
  const holds = ({ documentId, text = "" }: P) =>
    textHoldsRow(text, name) && !isOfMonth(documentId);
  const best = new Map<string, string>();
  const naming = takeTurns(byName, found).filter((passage) => {
    if (!holds(passage)) return false;
    const { documentId, passageId } = passage;
    if (best.size < NAMING_DOCUMENTS && !best.has(documentId)) best.set(documentId, passageId);
    return best.has(documentId);
  });
  const ranked = [...naming, ...takeTurns(found, []).filter((passage) => !holds(passage))].map(
    (passage, at) => ({ ...passage, rank: at + 1 }),
  );
  return {
    ranked,
    naming: ranked.filter(({ documentId, passageId }) => best.get(documentId) === passageId),
    terms: keywordTerms(name),
  };
}

/** What was `found` for a cell, and behind it the best Passage of other Documents that name its row. */
export function withNaming<P extends WorkbookPassageCandidate>(
  name: string,
  found: readonly P[],
  byName: readonly P[],
  isOfMonth: IsOfMonth,
): readonly P[] {
  const known = new Set(found.map(({ documentId }) => documentId));
  const last = Math.max(found.length, ...found.map(({ rank }) => rank ?? 0));
  return [
    ...found,
    ...namedRow(name, [], byName, isOfMonth)
      .naming.filter(({ documentId }) => !known.has(documentId))
      .map((passage, at) => ({ ...passage, rank: last + at + 1 })),
  ];
}
