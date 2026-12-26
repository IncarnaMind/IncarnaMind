import type * as Y from "yjs";
import { readCalculatedFigureAttributes } from "../../shared/calculatedFigures";
import type { ChartValue } from "../../shared/charts";
import { calculatedSources, labelledCitations } from "../../shared/figureRuns";
import type { Translate } from "../../shared/locations";
import type { CalculatedFigureAttributes } from "../api";
import { createWallGate, gateCitation, isWallBlocked, type WallGate } from "./wallGate";
import { keptInsideLabel, withheldDocumentLabel } from "./withheldLabel";

export interface AgentWallDeps {
  hasWallOutside(mindId: string): boolean;
  mayRecheckIn(mindId: string, documentId: string): boolean;
  walledFolderName(documentId: string): string | null;
}

/** Shared wall gate and wording for a Note copy read by a connected AI; null when open. */
export function agentWallWritingFor(
  mindId: string,
  wall: AgentWallDeps,
  documents: readonly { id: string; contentHash: string }[],
  t: Translate,
): (WallWording & { gate: WallGate }) | null {
  if (!wall.hasWallOutside(mindId)) return null;
  return {
    gate: createWallGate({
      documents,
      keptInside: (id) =>
        wall.mayRecheckIn(mindId, id) ? null : (wall.walledFolderName(id) ?? ""),
      hasWall: true,
    }),
    ...agentWallWording(t),
  };
}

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

/** Withheld-figure callback for named Note reads/writes behind a wall; undefined when open. */
export function agentWithheldFigureFor(
  mindId: string,
  wall: AgentWallDeps,
  documents: readonly { id: string; contentHash: string }[],
  t: Translate,
): ((element: Y.XmlElement) => string | null) | undefined {
  const writing = agentWallWritingFor(mindId, wall, documents, t);
  return writing ? (element) => withheldFigureElement(element, writing.gate, writing) : undefined;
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

function withheldCitationsText(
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

function calculatedCitationsOf(attributes: CalculatedFigureAttributes, doc: Y.Doc | null) {
  const sources = calculatedSources(attributes, doc);
  const citations: (Parameters<typeof gateCitation>[0] | null | undefined)[] = [];
  if (!attributes.figure.analysis || sources.analysis) {
    for (const { citation } of labelledCitations(sources)) citations.push(citation);
  }
  for (const input of attributes.figure.inputs) {
    citations.push(input.citation, input.unitStatement?.citation);
  }
  const workbook = attributes.figure.workbook;
  if (workbook) {
    citations.push(
      workbook.cell.input?.citation,
      workbook.cell.input?.unitStatement?.citation,
      workbook.text?.citation,
    );
  }
  return citations;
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
  if (!attributes) return wording.withheldLabel("");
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
