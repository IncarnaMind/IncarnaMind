import type * as Y from "yjs";
import { rowNameColumn } from "../../../shared/rowNames";
import { totalRole } from "../../../shared/totalSum";
import type { Verification } from "../../../shared/verification";
import type { CitedQuote } from "../../api";
import { billTableOf } from "./billTables";
import { isPerCellWorkbook } from "./standing";

export { isRunningNumber } from "../../../shared/rowNames";

/**
 * What names the table row a line is in, or is where `wholeRow`: the first of the row's cells that
 * isn't a figure or a running number, as "Door hook" is in "12 | Door hook | 60 | 32.00". Undefined
 * for a total, which other files name alike whatever it is of, and for the naming cell itself.
 */
function rowNameOf(element: Y.XmlElement, wholeRow: boolean): string | undefined {
  const { table, at } = billTableOf(element) ?? {};
  const slots = table?.isWithheld ? [] : (table?.rows[at?.row ?? -1]?.slots ?? []);
  const column = rowNameColumn(slots);
  const text = column === undefined ? undefined : slots[column]?.text.trim();
  return text && (wholeRow || column !== at?.column) && totalRole(text) === "detail"
    ? text
    : undefined;
}

/** What the sentences of a drawn check are searched by, each list in the sentences' order. */
export interface SearchedBy {
  cited: readonly (readonly CitedQuote[])[];
  /** What names the table row each is in. */
  rowNames?: readonly (string | undefined)[];
  documentIds: readonly string[];
}

/** What names the table row of each of `lines`; a Word file's, a PDF's and a deck's rows are read whole. */
export const rowNamesOf = (
  lines: readonly { element: Y.XmlElement }[],
  verification: Verification | null,
): (string | undefined)[] => {
  const wholeRow = verification !== null && !isPerCellWorkbook(verification);
  return lines.map(({ element }) => rowNameOf(element, wholeRow));
};
