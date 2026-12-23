/** What a workbook's check keeps for the file's next version (`carryChecks`). */
import {
  type ResolvedWorkbookBasis,
  resolveFileAlone,
  type WorkbookItemBasis,
  type WorkbookTableInput,
  workbookBases,
  workbookReadBy,
  workbookReadByRows,
  workbookSkipKey,
} from "./workbookTable";

/** Whether a `workbookReadBy` record still says what its cell is read by in `basis`'s workbook. */
export const readByStands = (
  record: string,
  item: Pick<WorkbookItemBasis, "claim" | "rowText">,
  basis: Pick<ResolvedWorkbookBasis, "sheetRows" | "rowKinds">,
): boolean =>
  record === workbookReadBy(item, workbookReadByRows(record), basis.sheetRows(), basis.rowKinds());

/**
 * Resolves carried per-cell skips and standing bases for a new version of a workbook (`carryChecks`),
 * matching by `(cellRef, sentenceIndex)` and exact `basisHash` so unchanged framing carries and
 * any changed unit row or Cover/Notes sheet invalidates dependent rows, or by the rows it was read
 * by (`workbookReadBy`), so any other row may change; one whose row has moved, by how it reads
 * (`skippedReadsAs`).
 */
export function resolveWorkbookBasisForCarry(
  tables: readonly WorkbookTableInput[],
  storedSheets: Readonly<Record<string, string>> | undefined,
  fromSkippedByCell: ReadonlyMap<string, ReadonlySet<string>>,
  importedPages?: ReadonlySet<string>,
  skippedReadsAs: ReadonlySet<string> = new Set(),
): ResolvedWorkbookBasis {
  const bases = workbookBases(tables, storedSheets, importedPages);
  return resolveFileAlone(bases, (basis) => {
    const { item, basisHash, skipKey, readsAs } = basis;
    const from = item.cell.cellRef
      ? [...(fromSkippedByCell.get(`${item.cell.cellRef}\u0000${item.sentenceIndex}`) ?? [])]
      : [];
    const byRows = from.filter((each) => each.includes("\n") && readByStands(each, basis, bases));
    return byRows.length > 0 ||
      from.includes(basisHash) ||
      (skippedReadsAs.size > 0 && skippedReadsAs.has(readsAs()))
      ? [
          skipKey,
          ...byRows.map((each) => workbookSkipKey(item.sentence.blockId, item.sentenceIndex, each)),
        ]
      : [];
  });
}
