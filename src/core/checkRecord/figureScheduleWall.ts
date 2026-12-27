import * as Y from "yjs";
import { readChart } from "../../shared/charts";
import type { Translate } from "../../shared/locations";
import {
  BLOCK_ID_ATTRIBUTE,
  CHART_NODE,
  type CitationAttributes,
  type FigureScheduleRow,
} from "../api";
import { analysisTableWalledFolder } from "./analysisWall";
import { evaluateWall, type WallGate } from "./wallGate";
import { isChartBehindWall } from "./wallWording";
import { withheldDocumentLabel } from "./withheldLabel";

export type RecordFigureRow = FigureScheduleRow & {
  /**
   * Present when any source behind this Figure schedule row is walled or outside the reader's
   * reach (#4050): holds the same withheld-Document label other record rows use (`null` when a
   * `reach` restricts the reader or the Document is gone under a wall).
   */
  withheldDocument?: string | null;
  /** Set when this Figure schedule row comes from a chart behind a wall: replaces figure & place. */
  withheldChart?: string;
};

export interface WalledScheduleBlocks {
  readonly charts: ReadonlySet<string>;
  readonly analysisTables: ReadonlySet<string>;
}

/** Block ids of charts and Analysis tables in `fragment` behind `gate`. */
export function walledScheduleBlocksIn(
  fragment: Y.XmlFragment,
  gate: WallGate,
): WalledScheduleBlocks {
  const charts = new Set<string>();
  const analysisTables = new Set<string>();
  if (gate.seesAllDocuments) return { charts, analysisTables };
  const visit = (node: Y.XmlElement) => {
    if (node.nodeName === CHART_NODE) {
      const id = node.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (
        typeof id === "string" &&
        id !== "" &&
        isChartBehindWall(readChart(node.getAttributes()), gate, fragment.doc, fragment)
      ) {
        charts.add(id);
      }
      return;
    }
    if (node.nodeName === "table") {
      const id = node.getAttribute(BLOCK_ID_ATTRIBUTE);
      if (typeof id === "string" && id !== "" && analysisTableWalledFolder(node, gate) !== null) {
        analysisTables.add(id);
      }
    }
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) visit(child);
    }
  };
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement) visit(child);
  }
  return { charts, analysisTables };
}

function analysisTableIdOf(rowId: string): string | null {
  try {
    const parsed: unknown = JSON.parse(rowId);
    return Array.isArray(parsed) && parsed[0] === "analysis-table" && typeof parsed[1] === "string"
      ? parsed[1]
      : null;
  } catch {
    return null;
  }
}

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
  walled?: WalledScheduleBlocks,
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

  const analysisTableId = row.analysisTable ? analysisTableIdOf(row.id) : null;
  const blockBlocked =
    (row.locator.kind === "chart" && (walled?.charts.has(row.locator.blockId) ?? false)) ||
    (analysisTableId !== null && (walled?.analysisTables.has(analysisTableId) ?? false));
  const wall = evaluateWall(candidates, gate);
  const blocked =
    blockBlocked ||
    wall.candidatesBlocked ||
    wall.walledFolders.size > 0 ||
    wall.hasOutsideReach ||
    wall.hasGoneUnderWall;
  if (!blocked) return row;

  const withheldDocument =
    reach == null && (blockBlocked || wall.walledFolders.size > 0)
      ? withheldDocumentLabel(t)
      : null;

  return {
    ...row,
    ...(blockBlocked && { label: "", context: "", withheldChart: withheldDocumentLabel(t) }),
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
