import type * as Y from "yjs";
import { readCalculatedFigureAttributes } from "../../shared/calculatedFigures";
import type { ChartAttributes, ChartValue } from "../../shared/charts";
import { chartHasBlockedValue } from "../../shared/chartWall";
import { calculatedSources, labelledCitations } from "../../shared/figureRuns";
import type { Translate } from "../../shared/locations";
import type { CalculatedFigure, CalculatedFigureAttributes, CitationAttributes } from "../api";
import { sourceTableWalledFolder, withheldAnalysisTableText } from "./analysisWall";
import { createWallGate, gateCitation, isWallBlocked, type WallGate } from "./wallGate";
import { keptInsideLabel, withheldDocumentLabel } from "./withheldLabel";

export interface AgentWallDeps {
  hasWallOutside(mindId: string): boolean;
  mayRecheckIn(mindId: string, documentId: string): boolean;
  walledFolderName(documentId: string): string | null;
}

/** Shared wall gate and wording (no Folder names by default) for a Note copy or name; null when open. */
export function wallWritingFor(
  mindId: string,
  wall: AgentWallDeps,
  documents: readonly { id: string; contentHash: string }[],
  t: Translate,
  wording: typeof wallWording = wallWording,
): (WallWording & { gate: WallGate }) | null {
  if (!wall.hasWallOutside(mindId)) return null;
  return {
    gate: createWallGate({
      documents,
      keptInside: (id) =>
        wall.mayRecheckIn(mindId, id) ? null : (wall.walledFolderName(id) ?? ""),
      hasWall: true,
    }),
    ...wording(t),
  };
}

/** Shared wall gate and wording for a Note copy read by a connected AI; null when open. */
export const agentWallWritingFor = (
  mindId: string,
  wall: AgentWallDeps,
  documents: readonly { id: string; contentHash: string }[],
  t: Translate,
): (WallWording & { gate: WallGate }) | null =>
  wallWritingFor(mindId, wall, documents, t, agentWallWording);

export interface WallWording {
  withheldLabel: (folder: string) => string;
  deletedLabel: string;
  partsSeparator: string;
}

export const wallWording = (t: Translate): WallWording => ({
  withheldLabel: () => withheldDocumentLabel(t),
  deletedLabel: t("checkRecord.documentDeleted"),
  partsSeparator: t("export.parts.separator"),
});

/** `wallWording` for the User's own AI, which is told which Folder keeps a Document inside it. */
export const agentWallWording = (t: Translate): WallWording => ({
  ...wallWording(t),
  withheldLabel: (folder) => keptInsideLabel(folder, t),
});

/**
 * What stands in for a Document chip's name where its Document may not be named; null when it may.
 * A chip that names no Document by id can't be judged, so its name is withheld too.
 */
export function withheldChipText(
  chip: Y.XmlElement,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { deletedLabel?: string },
): string | null {
  if (gate.seesAllDocuments) return null;
  const documentId = chip.getAttribute("documentId") as unknown;
  if (typeof documentId !== "string" || documentId === "") return wording.withheldLabel("");
  const outcome = gate.checkId(documentId);
  if (!isWallBlocked(outcome)) return null;
  return outcome.goneUnderWall && outcome.walledFolder === null
    ? (wording.deletedLabel ?? wording.withheldLabel(""))
    : wording.withheldLabel(outcome.walledFolder ?? "");
}

export function withheldFigureOf(
  writing: (WallWording & { gate: WallGate }) | null | undefined,
): ((element: Y.XmlElement) => string | null) | undefined {
  return writing
    ? (element) =>
        element.nodeName === "table"
          ? withheldAnalysisTableText(element, writing.gate, writing)
          : withheldFigureElement(element, writing.gate, writing)
    : undefined;
}

/** Withheld-figure and Analysis-table callback for named Note reads/writes behind a wall; undefined when open. */
export function agentWithheldFigureFor(
  mindId: string,
  wall: AgentWallDeps,
  documents: readonly { id: string; contentHash: string }[],
  t: Translate,
): ((element: Y.XmlElement) => string | null) | undefined {
  return withheldFigureOf(agentWallWritingFor(mindId, wall, documents, t));
}

/** What stands in for a comparison table row's Document name behind a wall; undefined when visible. */
export function withheldComparisonRowName(
  documentId: string,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { deletedLabel?: string },
): string | undefined {
  if (documentId === "" || gate.seesAllDocuments) return undefined;
  const outcome = gate.checkId(documentId);
  if (!isWallBlocked(outcome)) return undefined;
  return outcome.goneUnderWall && outcome.walledFolder === null
    ? (wording.deletedLabel ?? wording.withheldLabel(""))
    : wording.withheldLabel(outcome.walledFolder ?? "");
}

export function withheldCitationsText(
  citations: readonly (Parameters<typeof gateCitation>[0] | null | undefined)[],
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { partsSeparator?: string },
): string | null {
  if (gate.seesAllDocuments) return null;
  const folders = new Set<string>();
  let blocked = false;
  for (const citation of citations) {
    if (!citation) continue;
    const gated = gateCitation(citation, gate);
    if (gated.ownBlocked) {
      blocked = true;
      folders.add(gated.own.walledFolder ?? "");
    }
    for (const id of citation.verdictDocuments ?? []) {
      const ref = gate.checkId(id);
      if (isWallBlocked(ref)) {
        blocked = true;
        folders.add(ref.walledFolder ?? "");
      }
    }
  }
  if (!blocked) return null;
  return [...folders]
    .map((folder) => wording.withheldLabel(folder))
    .join(wording.partsSeparator ?? "; ");
}

export function figureCitationsOf(
  figure: CalculatedFigure,
  sources: readonly { citation: Partial<CitationAttributes> }[] | null,
): (Parameters<typeof gateCitation>[0] | null | undefined)[] {
  const citations: (Parameters<typeof gateCitation>[0] | null | undefined)[] = [];
  for (const { citation } of sources ?? []) citations.push(citation);
  for (const input of figure.inputs) {
    citations.push(input.citation, input.unitStatement?.citation);
  }
  const workbook = figure.workbook;
  if (workbook) {
    citations.push(
      workbook.cell.input?.citation,
      workbook.cell.input?.unitStatement?.citation,
      workbook.text?.citation,
    );
  }
  return citations;
}

export function calculatedCitationsOf(attributes: CalculatedFigureAttributes, doc: Y.Doc | null) {
  const sources = calculatedSources(attributes, doc);
  return figureCitationsOf(
    attributes.figure,
    !attributes.figure.analysis || sources.analysis ? labelledCitations(sources) : null,
  );
}

function hasMissingAnalysis(attributes: CalculatedFigureAttributes, doc: Y.Doc | null): boolean {
  return Boolean(attributes.figure.analysis && !calculatedSources(attributes, doc).analysis);
}

/** First blocked Folder name across `citations` ("" when unknown/deleted under wall); null when open. */
export function citationsWalledFolder(
  citations: readonly (Parameters<typeof gateCitation>[0] | null | undefined)[],
  gate: WallGate,
): string | null {
  if (gate.seesAllDocuments) return null;
  let folder: string | null = null;
  for (const citation of citations) {
    if (!citation) continue;
    const gated = gateCitation(citation, gate);
    if (gated.ownBlocked) {
      folder = folder || (gated.own.walledFolder ?? "");
    }
    for (const id of citation.verdictDocuments ?? []) {
      const ref = gate.checkId(id);
      if (isWallBlocked(ref)) {
        folder = folder || (ref.walledFolder ?? "");
      }
    }
  }
  return folder;
}

/** First blocked Folder name for a chart holding any value behind `gate` or drawn from a walled Analysis table; null when open. */
export function chartWalledFolder(
  chart: ChartAttributes,
  gate: WallGate,
  doc: Y.Doc | null = null,
  fragment: Y.XmlFragment | null = null,
): string | null {
  if (gate.seesAllDocuments) return null;
  let folder: string | null = null;
  const valueBlocked = chartHasBlockedValue(
    chart,
    (cite) => {
      const found = citationsWalledFolder([cite], gate);
      if (found === null) return false;
      folder = folder || found;
      return true;
    },
    (figure) => {
      if (hasMissingAnalysis(figure, doc)) return true;
      const found = citationsWalledFolder(calculatedCitationsOf(figure, doc), gate);
      if (found === null) return false;
      folder = folder || found;
      return true;
    },
  );
  const sourceFolder = sourceTableWalledFolder(chart, gate, fragment);
  if (sourceFolder !== null) folder = folder || sourceFolder;
  return valueBlocked || sourceFolder !== null ? (folder ?? "") : null;
}

/** Whether `chart` holds at least one value behind `gate` or draws from a walled Analysis table. */
export const isChartBehindWall = (
  chart: ChartAttributes,
  gate: WallGate,
  doc: Y.Doc | null = null,
  fragment: Y.XmlFragment | null = null,
): boolean => !gate.seesAllDocuments && chartWalledFolder(chart, gate, doc, fragment) !== null;

/** First blocked Folder name for a `CALCULATED_FIGURE_NODE` behind `gate`; null when open. */
export function figureWalledFolder(element: Y.XmlElement, gate: WallGate): string | null {
  if (gate.seesAllDocuments) return null;
  const attributes = readCalculatedFigureAttributes(
    element.getAttributes() as Record<string, unknown>,
  );
  if (!attributes || hasMissingAnalysis(attributes, element.doc)) return "";
  return citationsWalledFolder(calculatedCitationsOf(attributes, element.doc), gate);
}

/** Blocked Folder name for a `DOCUMENT_CHIP_NODE` behind `gate`; null when open. */
export function chipWalledFolder(chip: Y.XmlElement, gate: WallGate): string | null {
  if (gate.seesAllDocuments) return null;
  const documentId = chip.getAttribute("documentId") as unknown;
  if (typeof documentId !== "string" || documentId === "") return "";
  const outcome = gate.checkId(documentId);
  return isWallBlocked(outcome) ? (outcome.walledFolder ?? "") : null;
}

/** Withheld label for a calculated figure element behind a wall; null when visible. */
export function withheldFigureElement(
  element: Y.XmlElement,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { partsSeparator?: string },
): string | null {
  if (gate.seesAllDocuments) return null;
  const attributes = readCalculatedFigureAttributes(
    element.getAttributes() as Record<string, unknown>,
  );
  if (!attributes || hasMissingAnalysis(attributes, element.doc)) return wording.withheldLabel("");
  return withheldCitationsText(calculatedCitationsOf(attributes, element.doc), gate, wording);
}

/** Withheld label for a chart cell value whose citations or inputs cross a wall; null when visible. */
export function withheldChartValue(
  value: ChartValue | null | undefined,
  gate: WallGate,
  wording: Pick<WallWording, "withheldLabel"> & { partsSeparator?: string },
  doc: Y.Doc | null = null,
): string | null {
  if (!value || gate.seesAllDocuments) return null;
  if (value.figure && hasMissingAnalysis(value.figure, doc)) return wording.withheldLabel("");
  return withheldCitationsText(
    [
      value.citation,
      ...(value.citations ?? []),
      ...(value.inputs ?? []),
      ...(value.figure ? calculatedCitationsOf(value.figure, doc) : []),
    ],
    gate,
    wording,
  );
}
