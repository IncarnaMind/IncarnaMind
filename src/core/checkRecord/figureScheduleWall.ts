import type { Translate } from "../../shared/locations";
import type { CitationAttributes, FigureScheduleRow } from "../api";
import { evaluateWall, type WallGate } from "./wallGate";
import { withheldDocumentLabel } from "./withheldLabel";

export type RecordFigureRow = FigureScheduleRow & {
  /**
   * Present when any source behind this Figure schedule row is walled or outside the reader's
   * reach (#4050): holds the same withheld-Document label other record rows use (`null` when a
   * `reach` restricts the reader or the Document is gone under a wall).
   */
  withheldDocument?: string | null;
};

/**
 * Runs a Figure schedule row's source citations through the same `WallGate` used for check record
 * reasons (#4050). When blocked, withholds source value, Document, location, difference and reason
 * while keeping the Note's own figure and the verdict.
 */
export function gateFigureScheduleRow(
  row: FigureScheduleRow,
  gate: WallGate,
  reach: ReadonlySet<string> | null | undefined,
  t: Translate,
): RecordFigureRow {
  const candidates: { citation: Partial<CitationAttributes> }[] = [];
  const push = (citation: Partial<CitationAttributes> | null | undefined) => {
    if (citation) candidates.push({ citation });
  };
  push(row.source);
  push(row.sourceInput?.citation);
  push(row.sourceInput?.unitStatement?.citation);
  for (const input of row.calculated?.figure.inputs ?? []) {
    push(input.citation);
    push(input.unitStatement?.citation);
  }
  const workbook = row.calculated?.figure.workbook;
  if (workbook) {
    push(workbook.cell.input?.citation);
    push(workbook.cell.input?.unitStatement?.citation);
    push(workbook.text?.citation);
  }
  for (const proof of row.sourceFooting ?? []) {
    for (const input of proof.inputs) {
      push(input.citation);
      push(input.unitStatement?.citation);
    }
  }
  for (const citation of row.analysisRecord?.citations ?? []) push(citation);

  const wall = evaluateWall(candidates, gate);
  const blocked =
    wall.candidatesBlocked ||
    wall.walledFolders.size > 0 ||
    wall.hasOutsideReach ||
    wall.hasGoneUnderWall;
  if (!blocked) return row;

  const withheldDocument =
    reach == null && wall.walledFolders.size > 0 ? withheldDocumentLabel(t) : null;

  return {
    ...row,
    source: null,
    sourceInput: null,
    sourceValue: null,
    sourceShown: null,
    roundedFrom: null,
    difference: null,
    statedUnit: undefined,
    sourceFooting: [],
    reason: null,
    analysisRecord: undefined,
    calculated: row.calculated
      ? {
          ...row.calculated,
          figure: { ...row.calculated.figure, inputs: [], workbook: undefined },
        }
      : null,
    withheldDocument,
  };
}
