/**
 * A table row a file's check read whole, in the Note made from that file (#4956): its one result
 * stands on the row's first cell for all of its cells, and a row the check found nothing to check
 * in is kept left out by a key of its own, while the row still says what the check read.
 */
import type { ClaimCheckShown } from "./claimChecks";
import { singleCellTotalRole } from "./figureFooting";
import { sentenceKey } from "./mindCheck";

const PREFIX = "row|";

/** The key a row left out whole is kept by: its first cell's Block and the words of all its cells. */
export const rowSkipKey = (firstCellBlockId: string, cells: readonly string[]): string =>
  `${PREFIX}${firstCellBlockId}|${sentenceKey(
    cells.map((text) => text.replace(/[\s\uFFFC]+/gu, "")).join("|"),
  )}`;

export const isRowSkipKey = (key: string): boolean => key.startsWith(PREFIX);

/** Whether a row says nothing but its label, which a file's check doesn't ask; a total in one cell does. */
export const isLabelAlone = (cells: readonly string[]): boolean =>
  cells.slice(1).every((text) => text === "") && singleCellTotalRole(cells[0] ?? "") === null;

const STANDING: ReadonlySet<ClaimCheckShown["state"]> = new Set([
  "supported",
  "unsupported",
  "contradicted",
  "own-view",
  "works-out",
]);

/** Whether a row's result, as it shows now, still speaks for all of the row's cells. */
export const rowResultStands = (shown: ClaimCheckShown): boolean =>
  STANDING.has(shown.state) ||
  (shown.state === "kept" && !shown.framedOtherwise) ||
  (shown.state === "not-checked" && shown.reason === "library-unsettled");
