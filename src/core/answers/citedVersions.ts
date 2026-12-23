/**
 * Which versions of which Documents the Citations in Minds and conversations
 * quote, for the garbage collection of old versions' text (see
 * `collectOldVersions` in ../documents), and which of their Units, for the text
 * kept when a Linked folder is unlinked. Citations live in Minds' Yjs documents,
 * anywhere: in Answers, or copied into Notes, at any depth (exports read them
 * the same way, ../mindText), and with each value of a chart (#436), which
 * keeps the Citation it was charted with; and in the Answers of the
 * assistant's conversations (ADR-0017).
 */
import * as Y from "yjs";
import { citedInputs } from "../../shared/calculatedFigures";
import { readChartData, valueCitations } from "../../shared/charts";
import { readClaimCheck, restsOn } from "../../shared/claimChecks";
import { boundTablesIn, calculatedFiguresIn, figureRunsFor } from "../../shared/figureRuns";
import { countingCheckOf, isCheckKey } from "../../shared/markKeys";
import { perBlockText, perElement } from "../../shared/memo";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_SETTINGS_FIELD,
} from "../api";
import { isRecord } from "../errors";
import { readContentVersion } from "../mindAccess";
import { nodeOf } from "./blocks";

/**
 * What a Citation's check reads: the stored text of one version of a
 * Document, Units `pageFrom` to `pageTo` (see `pageTexts` in ../documents).
 */
export interface CitedUnits {
  documentId: string;
  /** The version it quotes; null for a Citation that doesn't say, which means every version. */
  contentHash: string | null;
  /** The cited Units, from 1; both null for a whole TXT or Markdown file, cited before Units: all of them. */
  pageFrom: number | null;
  pageTo: number | null;
  /** The words it quotes, where they are kept with it. */
  quote?: string;
}

/** A Citation's attributes, wherever they are kept: on a node in a Mind, or with an Answer of a conversation. */
export type CitationFields = Readonly<Record<string, unknown>>;

const unitNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;

/** Adds the Units one Citation points to to `cited`, if it is of one of these Documents. */
export function addCitedUnit(
  citation: CitationFields,
  documentIds: ReadonlySet<string>,
  cited: CitedUnits[],
): void {
  const { documentId, contentHash, quote } = citation;
  if (typeof documentId !== "string" || !documentIds.has(documentId)) return;
  const from = unitNumber(citation.pageFrom);
  // Without a first Unit, it points at all of them.
  const to = from === null ? null : (unitNumber(citation.pageTo) ?? from);
  cited.push({
    documentId,
    contentHash: typeof contentHash === "string" && contentHash !== "" ? contentHash : null,
    pageFrom: from === null || to === null ? null : Math.min(from, to),
    pageTo: from === null || to === null ? null : Math.max(from, to),
    ...(typeof quote === "string" && quote !== "" && { quote }),
  });
}

function chartCitations(chart: Y.XmlElement): CitationFields[] {
  return readChartData(chart.getAttribute("data")).rows.flatMap((row) =>
    row.values.flatMap((value) =>
      value ? valueCitations(value).map((each) => each as unknown as CitationFields) : [],
    ),
  );
}

const NO_CITATIONS: readonly CitationFields[] = [];

/** Whether `text` holds any live check format with `figures`, avoiding `toDelta()` on plain text (#3943). */
function textHasFigureCheck(text: Y.XmlText): boolean {
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentFormat)) continue;
    if (
      isCheckKey(item.content.key) &&
      isRecord(item.content.value) &&
      item.content.value.figures != null
    ) {
      return true;
    }
  }
  return false;
}

function figureCheckCitations(
  fragment: Y.XmlFragment | Y.XmlElement | Y.XmlText,
): readonly CitationFields[] {
  if (fragment instanceof Y.XmlElement) return elementCheckCitations(fragment);
  if (fragment instanceof Y.XmlText) {
    if (!textHasFigureCheck(fragment)) return NO_CITATIONS;
    const cited: CitationFields[] = [];
    for (const run of fragment.toDelta() as { attributes?: Record<string, unknown> }[])
      addFigureCheck(countingCheckOf(run.attributes)?.attrs, cited);
    return cited;
  }
  const cited: CitationFields[] = [];
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText)
      cited.push(...figureCheckCitations(child));
  }
  return cited;
}

function addFigureCheck(raw: unknown, cited: CitationFields[]): void {
  if (!isRecord(raw) || raw.figures == null) return;
  const check = readClaimCheck(raw);
  if (!check) throw new Error("The figure Check's record is invalid.");
  cited.push(...restsOn(check).map((citation) => ({ ...citation })));
}

/** An element's figure Checks' Citations, read again only where a change touched (#3948). */
const elementCheckCitations = perElement((element): readonly CitationFields[] => {
  const cited: CitationFields[] = [];
  addFigureCheck(element.getAttribute(CLAIM_CHECK_MARK), cited);
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText)
      cited.push(...figureCheckCitations(child));
  }
  return cited;
});

function mayHoldFigureOrBoundTable(element: Y.XmlElement): boolean {
  if (element.nodeName === CALCULATED_FIGURE_NODE) return true;
  if (
    (element.nodeName === "table" || element.nodeName === ANALYSIS_TABLE_NODE) &&
    element.getAttribute(ANALYSIS_TABLE_ATTRIBUTE) != null
  )
    return true;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement && mayHoldFigureOrBoundTable(child)) return true;
  }
  return false;
}

const NO_FIGURE_NODES = {
  node: null,
  figures: [] as ReturnType<typeof calculatedFiguresIn>,
  tables: [] as ReturnType<typeof boundTablesIn>,
};

/**
 * A top-level Block's calculated figures and bound tables, the Block itself when it has any: none
 * reads a check's marks, so marking a long table's cells reads none of it again (#3948).
 */
const figureNodes = perBlockText((block) => {
  if (!mayHoldFigureOrBoundTable(block)) return NO_FIGURE_NODES;
  const node = nodeOf(block);
  const figures = calculatedFiguresIn([node]);
  // An Analysis's own table rests on its run's inputs, as a figure of it does (#2378).
  const tables = boundTablesIn([node]);
  return { node: figures.length > 0 || tables.length > 0 ? node : null, figures, tables };
});

/** A top-level Block's calculated figures, the Block itself when it has any, and its figure Checks' Citations. */
const figureBlock = (block: Y.XmlElement) => ({
  ...figureNodes(block),
  checked: figureCheckCitations(block),
});

/**
 * The Citations a Note's figures rest on: those of its calculated figures' inputs, of the
 * Analyses they came from, and of its figure Checks. A Note's Blocks are read once while they
 * stay the same, since this is worked out again with every change stored. Null when a figure
 * names an Analysis whose record the Note no longer keeps: its inputs are unknown, so what it
 * rests on must not replace what was retained before (#2378).
 */
export function figureCitations(fragment: Y.XmlFragment | Y.XmlElement): CitationFields[] | null {
  if (
    fragment.doc &&
    readContentVersion(fragment.doc.getMap(MIND_SETTINGS_FIELD).get(CONTENT_SCHEMA_VERSION_KEY)) >
      CONTENT_SCHEMA_VERSION
  )
    return [];
  const parts =
    fragment instanceof Y.XmlElement
      ? [figureBlock(fragment)]
      : fragment.toArray().map((child) =>
          child instanceof Y.XmlElement
            ? figureBlock(child)
            : {
                node: null,
                figures: [],
                tables: [],
                checked: child instanceof Y.XmlText ? figureCheckCitations(child) : [],
              },
        );
  const inputs = parts.flatMap(({ figures }) =>
    figures.flatMap(({ figure }) => citedInputs(figure)),
  );
  const cited: CitationFields[] = [];
  if (fragment.doc) {
    const blocks = parts.flatMap(({ node }) => (node ? [node] : []));
    const runs = figureRunsFor(fragment.doc, blocks);
    const kept = new Set(runs.map((run) => run.id));
    // A bound table whose run is gone is a typed table: it rests on nothing of a run's (#2378).
    if (
      parts
        .flatMap(({ figures }) => figures)
        .some(({ figure, analysisId }) => figure.analysis && analysisId && !kept.has(analysisId))
    )
      return null;
    for (const run of runs) {
      for (const input of run.inputs) {
        if (input.kind === "figure") inputs.push(input.input);
        else cited.push({ ...input.citation });
      }
    }
  }
  for (const input of inputs) {
    cited.push({ ...input.citation });
    if (input.unitStatement) cited.push({ ...input.unitStatement.citation });
  }
  return [
    ...cited,
    ...parts.flatMap(({ checked }) => checked.map((citation) => ({ ...citation }))),
  ];
}

/** Adds the Units that the Citations under `fragment` point to in these Documents to `cited`. */
export function addCitedUnits(
  fragment: Y.XmlFragment | Y.XmlElement,
  documentIds: ReadonlySet<string>,
  cited: CitedUnits[],
): void {
  eachCitation(fragment, (citation) => addCitedUnit(citation, documentIds, cited), {
    charts: true,
  });
  for (const citation of figureCitations(fragment) ?? [])
    addCitedUnit(citation, documentIds, cited);
}

/** The versions Citations quote: each Document's cited content hashes, or "any" for every version. */
export type CitedVersions = Map<string, Set<string> | "any">;

/** Adds the version one Citation quotes to `cited`. */
export function addCitedVersion(citation: CitationFields, cited: CitedVersions): void {
  const { documentId, contentHash } = citation;
  if (typeof documentId !== "string" || documentId === "") return;
  const versions = cited.get(documentId);
  // A Citation that doesn't say which version it quotes keeps every version.
  if (typeof contentHash !== "string" || contentHash === "") cited.set(documentId, "any");
  else if (versions === undefined) cited.set(documentId, new Set([contentHash]));
  else if (versions !== "any") versions.add(contentHash);
}

/**
 * Adds the versions the Citations under `fragment` quote to `cited`; false when a figure names an
 * Analysis whose record the Note no longer keeps, so its versions aren't all known (#2378).
 */
export function addCitedVersions(
  fragment: Y.XmlFragment | Y.XmlElement,
  cited: CitedVersions,
): boolean {
  eachCitation(fragment, (citation) => addCitedVersion(citation, cited), { charts: true });
  const figures = figureCitations(fragment);
  if (figures === null) return false;
  for (const citation of figures) addCitedVersion(citation, cited);
  return true;
}

/** Calls `visit` with each Citation's attributes in or under `fragment`, at any depth, in order; `charts`: a chart's values' too. */
export function eachCitation(
  fragment: Y.XmlFragment | Y.XmlElement,
  visit: (citation: CitationFields) => void,
  { charts = false }: { charts?: boolean } = {},
): void {
  if (fragment instanceof Y.XmlElement) {
    if (fragment.nodeName === CITATION_NODE) {
      visit(fragment.getAttributes());
      return;
    }
    if (charts && fragment.nodeName === CHART_NODE) {
      for (const each of chartCitations(fragment)) visit(each);
      return;
    }
  }
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement) eachCitation(child, visit, { charts });
  }
}

/** Whether a Citation in `cited` quotes this version of this Document. */
export function isCited(cited: CitedVersions, documentId: string, contentHash: string): boolean {
  const versions = cited.get(documentId);
  return versions === "any" || (versions?.has(contentHash) ?? false);
}
