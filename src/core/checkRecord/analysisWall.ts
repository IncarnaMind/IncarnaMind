import * as Y from "yjs";
import {
  isWorkbookTextFigure,
  readCalculatedFigureAttributes,
} from "../../shared/calculatedFigures";
import { type ChartAttributes, readChart } from "../../shared/charts";
import { hasAnalysisValue } from "../../shared/chartWall";
import { figureRunsFor, readTableBinding } from "../../shared/figureRuns";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  DOCUMENT_CHIP_NODE,
  type RetainedFigureAnalysis,
} from "../api";
import type { WallGate } from "./wallGate";
import {
  calculatedCitationsOf,
  chartWalledFolder,
  chipWalledFolder,
  citationsWalledFolder,
  figureWalledFolder,
  type WallWording,
} from "./wallWording";

/** Root `Y.XmlFragment` of `element`, or null when detached. */
export function fragmentOf(element: Y.XmlElement): Y.XmlFragment | null {
  let at: unknown = element.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  return at instanceof Y.XmlFragment ? at : null;
}

/**
 * First blocked Folder name across every input of `run` (`""` when unknown/deleted under wall);
 * null when open. Evaluates every input so `gate.walled` records every withheld source.
 */
export function analysisRunWalledFolder(
  run: RetainedFigureAnalysis,
  gate: WallGate,
): string | null {
  if (gate.seesAllDocuments) return null;
  let folder: string | null = null;
  for (const input of run.inputs) {
    const found =
      input.kind === "figure"
        ? citationsWalledFolder([input.input.citation, input.input.unitStatement?.citation], gate)
        : citationsWalledFolder([input.citation], gate);
    if (found !== null) folder = folder || found;
  }
  return folder;
}

/**
 * First blocked Folder name for an Analysis-bound `table` element (`""` when the run is missing
 * under a wall or Folder name is unknown); null for ordinary tables or open Analysis tables.
 */
export function analysisTableWalledFolder(table: Y.XmlElement, gate: WallGate): string | null {
  if (gate.seesAllDocuments || table.nodeName !== "table") return null;
  const binding = readTableBinding(table.getAttribute(ANALYSIS_TABLE_ATTRIBUTE));
  if (!binding) return null;
  const run = table.doc
    ? figureRunsFor(table.doc, [
        { type: "table", attrs: { [ANALYSIS_TABLE_ATTRIBUTE]: binding } },
      ])[0]
    : undefined;
  if (!run) return "";
  return analysisRunWalledFolder(run, gate);
}

/** Withheld label for an Analysis-bound `table` behind `gate`; null when open or not an Analysis table. */
export function withheldAnalysisTableText(
  table: Y.XmlElement,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel">,
): string | null {
  const folder = analysisTableWalledFolder(table, gate);
  return folder === null ? null : wording.withheldLabel(folder);
}

/** First blocked Folder name when `chart` is drawn from a walled or missing Analysis table in `fragment`. */
export function sourceTableWalledFolder(
  chart: ChartAttributes,
  gate: WallGate,
  fragment: Y.XmlFragment | null,
): string | null {
  if (gate.seesAllDocuments || chart.source.kind !== "table") return null;
  const missing = hasAnalysisValue(chart) ? "" : null;
  if (chart.source.blockId === null || !fragment) return missing;
  const { blockId } = chart.source;
  const walker = fragment.createTreeWalker(
    (each) =>
      each instanceof Y.XmlElement &&
      each.nodeName === "table" &&
      each.getAttribute(BLOCK_ID_ATTRIBUTE) === blockId,
  );
  const found = walker.next().value;
  return found instanceof Y.XmlElement ? analysisTableWalledFolder(found, gate) : missing;
}

/** Whether `element` sits inside a walled Analysis table. */
export function enclosingWalledAnalysisTable(element: Y.XmlElement, gate: WallGate): boolean {
  if (gate.seesAllDocuments) return false;
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.nodeName === "table" && analysisTableWalledFolder(at, gate) !== null) return true;
  }
  return false;
}

/**
 * Blocked Folder name if `[from, to)` in `element` holds a walled chart, calculated figure or
 * Document chip (`""` when the Folder name isn't known); null when open. Plain Citations are not
 * checked here.
 */
export function walledDetailOfSpan(
  element: Y.XmlElement,
  from: number,
  to: number,
  gate: WallGate,
): string | null {
  if (gate.seesAllDocuments) return null;
  if (element.nodeName === CHART_NODE) {
    return chartWalledFolder(
      readChart(element.getAttributes()),
      gate,
      element.doc,
      fragmentOf(element),
    );
  }
  let at = 0;
  for (const node of element.toArray()) {
    if (!(node instanceof Y.XmlText || node instanceof Y.XmlElement)) continue;
    const start = at;
    at += node instanceof Y.XmlText ? node.length : 1;
    if (!(node instanceof Y.XmlElement) || start < from || start >= to) continue;
    if (node.nodeName === CALCULATED_FIGURE_NODE) {
      const folder = figureWalledFolder(node, gate);
      if (folder !== null) return folder;
    } else if (node.nodeName === DOCUMENT_CHIP_NODE) {
      const folder = chipWalledFolder(node, gate);
      if (folder !== null) return folder;
    }
  }
  return null;
}

/** Whether `[from, to)` in `element` holds a walled workbook text figure (#4059). */
export function hasWalledWorkbookTextFigureInSpan(
  element: Y.XmlElement,
  from: number,
  to: number,
  gate: WallGate,
): boolean {
  if (gate.seesAllDocuments) return false;
  let at = 0;
  for (const node of element.toArray()) {
    if (!(node instanceof Y.XmlText || node instanceof Y.XmlElement)) continue;
    const start = at;
    at += node instanceof Y.XmlText ? node.length : 1;
    if (!(node instanceof Y.XmlElement) || start < from || start >= to) continue;
    if (node.nodeName !== CALCULATED_FIGURE_NODE) continue;
    const attrs = readCalculatedFigureAttributes(node.getAttributes() as Record<string, unknown>);
    if (!attrs) return true;
    if (
      isWorkbookTextFigure(attrs.figure) &&
      citationsWalledFolder(calculatedCitationsOf(attrs, node.doc), gate) !== null
    ) {
      return true;
    }
  }
  return false;
}
