import * as Y from "yjs";
import {
  type AnalysisTableShown,
  analysisTableShown,
  boundTableFor,
  keptAnalysisTables,
} from "../shared/analysisTables";
import type { NodeJSON } from "../shared/blockJson";
import { MAX_INPUTS_PER_FIGURE } from "../shared/calculatedFigures";
import { gridOfTable, readChart, type SourceGrid, valueCitations } from "../shared/charts";
import {
  analysisFigureShown,
  type ClaimCheckNow,
  type ClaimCheckShown,
  claimCheckShown,
  figureBasisShown,
  figureCheckShown,
  judgedShown,
  keepRecordCites,
  type LiveFooting,
  namedReason,
  saysNotFound,
} from "../shared/claimChecks";
import { resultFromParts } from "../shared/claimParts";
import { aggregateFigureResults, figureProblem, readFigureFinding } from "../shared/figureChecks";
import { type FootingEntry, figureFooting } from "../shared/figureFooting";
import {
  calculatedFiguresIn,
  figureRunsFor,
  keptBinding,
  readTableBinding,
  sameBinding,
} from "../shared/figureRuns";
import { type Figure, readFigures } from "../shared/figures";
import { englishLocation } from "../shared/locations";
import { memoized, perBlock } from "../shared/memo";
import {
  figureSignOffBasis,
  figureSignOffSources,
  figureSignOffs,
  signOffNow,
  signOffShown,
  signOffsOf,
} from "../shared/signOffs";
import { anchorsOf, cellNumber, columnName, parseCellRef, type UnitText } from "../shared/units";
import { sheetRows } from "./analysis/ranges";
import { nodeOf } from "./answers/blocks";
import { documentFigureContext } from "./answers/calculations";
import {
  containsTable,
  type FigureOccurrence,
  figuresInMind,
  tableCellPlacesOf,
  tableFiguresInBlocks,
  tableFiguresInBlocksAsync,
} from "./answers/checks/figureOccurrences";
import { checkedSentences, checkedSentencesInBlocks } from "./answers/checks/sentences";
import { judgedNow } from "./answers/checks/standing";
import { type AnswerDocuments, createCitationSession } from "./answers/citations";
import type {
  AnalysisTableBinding,
  CellFigurePlace,
  ClaimCheckResult,
  FigureCheckAttributes,
  FigureCheckResult,
  FigureFinding,
  FigureFootingNow,
  FigureInput,
  FigureSchedule,
  FigureScheduleRow,
  FigureSourceFooting,
  RetainedFigureAnalysis,
} from "./api";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
} from "./api";
import { type Cell, headerRow } from "./documents/formats/grid";
import type { Language } from "./language";
import { plainText } from "./mindText";
import { layout as partsOf } from "./proposals/write";

type Axis = "row" | "column";
type Owner = ReturnType<typeof checkedSentences>[number];
type Place = {
  element: Y.XmlElement;
  heading: string | null;
  paragraph: number;
  citedAt(): ReadonlySet<number>;
};
type SourceDocuments = Pick<AnswerDocuments, "citationSource" | "documentDate" | "pageTexts">;

type CheckedNow = Omit<ClaimCheckNow, "text" | "footing">;

export interface FigureScheduleInput extends CheckedNow {
  mindId: string;
  name: string;
  /** The Note's own title, which frames its sentences only once `TITLE_FRAMES` says it does. */
  title: string;
  basis: string;
  blocks: Y.XmlFragment;
  /** The User, whose own check marks are theirs (#1933); null before they make one. */
  personId?: string | null;
  /** The interface's language, which an Analysis table's numbers are written in. */
  language?: Language;
  /** The walled Folder that keeps a Document inside it, seen from this Note; null when it may read it. */
  keptInside?: (documentId: string) => string | null;
  /** What a total's source footing reads, to name the rows of its source its table leaves out. */
  documents: SourceDocuments;
}

/** A result worked out again from its parts or figures, with the sentence's record cites (#1709). */
const keepingRecordCites = (checked: ClaimCheckResult, worked: ClaimCheckResult) =>
  keepRecordCites(worked, checked.recordCites);

export function augmentFigureFooting(
  blocks: Y.XmlFragment,
  result: ClaimCheckResult,
  documents: SourceDocuments,
  now?: CheckedNow,
): ClaimCheckResult {
  if (result.parts) result = keepingRecordCites(result, resultFromParts(result.parts));
  if (!result.figures?.length) return result;
  const occurrences = figuresInMind(blocks);
  const incoming = new Map(result.figures.map((figure) => [figure.id, figure]));
  const findings = new Map<string, FigureFinding>(
    occurrences.map((occurrence) => [occurrence.id, emptyFinding(occurrence)]),
  );
  const checked = new Set<string>();
  const figureContexts = new Map(
    occurrences.map((occurrence) => [occurrence.id, occurrence.context]),
  );
  for (const owner of checkedSentences(blocks)) {
    for (const child of owner.check.figures ?? []) {
      const occurrence = occurrences.find((occurrence) => occurrence.id === child.id);
      if (!occurrence || !sameOccurrence(occurrence, child) || owner.sentence !== child.text)
        continue;
      if (
        now &&
        figureBasisShown(child, { ...now, text: owner.sentence, figureContexts }).state !==
          "needs-recheck" &&
        (child.state === "supported" || child.state === "contradicted")
      ) {
        findings.set(child.id, child);
        checked.add(child.id);
      }
    }
  }
  for (const occurrence of occurrences) {
    const next = incoming.get(occurrence.id);
    if (!next || next.context !== occurrence.context) continue;
    findings.set(next.id, next);
    if (next.result.verdict === "supported" || next.result.verdict === "contradicted")
      checked.add(next.id);
  }
  const footings = tableFooting(occurrences, findings, placesIn(blocks));
  const figures = result.figures.map((figure): FigureCheckResult => {
    const footing = footings.get(figure.id) ?? [];
    const sourceFooting =
      figure.result.verdict === "supported"
        ? sourceFootingsOf(figure, footing, findings, checked, documents)
        : [];
    return { ...figure, footing, sourceFooting };
  });
  if (result.parts) {
    const updated = new Map(figures.map((figure) => [figure.id, figure]));
    return keepingRecordCites(
      result,
      resultFromParts(
        result.parts.map((part) => ({
          ...part,
          ...(part.figures && {
            figures: part.figures.map((figure) => updated.get(figure.id) ?? figure),
          }),
        })),
      ),
    );
  }
  return keepingRecordCites(result, {
    ...aggregateFigureResults(figures, result.remainder),
    figures,
    remainder: result.remainder,
  });
}

function sourceFigure(input: FigureInput, units: readonly UnitText[]): Figure | null {
  const { number } = input;
  if (number.unit.kind === "rate") return null;
  const raw = readFigures(input.citation.quote, {
    ...documentFigureContext(units),
    header: input.unitStatement?.citation.quote,
    midLine: true,
  }).find((reading) => reading.start === number.at && reading.chars === number.chars);
  if (!raw) return null;
  const candidates = [raw, ...raw.ambiguous.flatMap((ambiguity) => ambiguity.readings)].filter(
    (reading) =>
      reading.scale === number.scale &&
      reading.decimals === number.decimals &&
      same(reading.unit, number.unit),
  );
  const quanta = [...new Set(candidates.map((reading) => reading.precision))];
  return {
    ...raw,
    ...number,
    unit: number.unit,
    start: number.at,
    end: number.at + number.chars.length,
    precision: quanta.length === 1 ? quanta[0] : undefined,
    rangeTo: null,
    ambiguous: [],
  };
}

function sourceFootingsOf(
  total: FigureFinding,
  footing: FigureFinding["footing"],
  findings: ReadonlyMap<string, FigureFinding>,
  checked: ReadonlySet<string>,
  documents: SourceDocuments,
): FigureSourceFooting[] {
  const proofs: FigureSourceFooting[] = [];
  let remaining = MAX_INPUTS_PER_FIGURE;
  for (const axis of footing) {
    if (axis.agrees !== false) continue;
    const proof = sourceFootingOnce(total, axis, findings, checked, documents, remaining);
    if (!proof) continue;
    proofs.push(proof);
    remaining -= proof.inputs.length;
  }
  return proofs;
}

type SourceFootingArgs = Parameters<typeof sourceFootingFor>;

// The schedule foots every total again on each change to the Note: a footing that reads the same
// inputs reads its source sheet once, not on every keystroke (#2998).
const sourceFootings = new WeakMap<
  SourceDocuments,
  (...args: SourceFootingArgs) => FigureSourceFooting | null
>();

function sourceFootingOnce(...args: SourceFootingArgs): FigureSourceFooting | null {
  const documents = args[4];
  let once = sourceFootings.get(documents);
  if (!once) {
    once = memoized(
      64,
      (total, axis, findings, checked, _documents, limit) =>
        JSON.stringify([
          total.sourceInput,
          axis.axis,
          axis.componentIds,
          axis.componentIds.map((id) =>
            checked.has(id) ? (findings.get(id)?.sourceInput ?? null) : null,
          ),
          limit,
        ]),
      sourceFootingFor,
    );
    sourceFootings.set(documents, once);
  }
  return once(...args);
}

/** Whether a saved input's quote still writes its number where it was read. */
const writesAt = ({ citation, number }: FigureInput): boolean =>
  citation.quote.slice(number.at, number.at + number.chars.length) === number.chars;

function sourceFootingFor(
  total: FigureFinding,
  axis: FigureFinding["footing"][number],
  findings: ReadonlyMap<string, FigureFinding>,
  checked: ReadonlySet<string>,
  documents: SourceDocuments,
  limit: number,
): FigureSourceFooting | null {
  const stated = total.sourceInput;
  const cell = stated?.cell;
  const target = cell ? parseCellRef(cell.ref) : null;
  if (!stated || !cell || !target || stated.citation.check !== "found") return null;
  const source = documents.citationSource(stated.citation.passageId);
  if (
    !source ||
    source.contentHash !== stated.citation.contentHash ||
    source.documentId !== stated.citation.documentId
  )
    return null;
  const units = documents.pageTexts(source.documentId, source.contentHash, null, null);
  const sheetUnits = units
    .filter((unit) => unit.kind === "rows" && (unit.label?.sheet ?? null) === cell.sheet)
    .sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
  if (
    sheetUnits.length === 0 ||
    sheetUnits[0]?.label?.header ||
    sheetUnits.some(
      (unit, index) => index > 0 && unit.page !== (sheetUnits[index - 1]?.page ?? 0) + 1,
    )
  )
    return null;
  const rows = sheetRows(units, cell.sheet);
  const numbers = [...rows.keys()].sort((a, b) => a - b);
  const headers = new Map<number, Cell[]>(
    [...rows].map(([row, cells]) => [
      row,
      cells.map((value, column) => ({
        row,
        column,
        value: value === null ? "" : String(value),
        numeric: typeof value === "number",
      })),
    ]),
  );
  const header = headerRow(headers);
  const heading = header === null ? undefined : rows.get(header);
  const coordinate = (ref: string) => {
    const parsed = parseCellRef(ref);
    return parsed &&
      (axis.axis === "row"
        ? parsed.column === target.column && parsed.row < target.row
        : parsed.row === target.row && parsed.column < target.column)
      ? parsed
      : null;
  };
  const covered = new Map<string, string[]>();
  for (const id of axis.componentIds) {
    const input = findings.get(id)?.sourceInput;
    if (
      !checked.has(id) ||
      !input ||
      input.citation.check !== "found" ||
      !input.cell ||
      input.citation.documentId !== source.documentId ||
      input.citation.contentHash !== source.contentHash ||
      input.cell.sheet !== cell.sheet ||
      !coordinate(input.cell.ref)
    )
      return null;
    covered.set(input.cell.ref, [...(covered.get(input.cell.ref) ?? []), id]);
  }
  // A row with nothing in the total's column is blank there ("All figures in £m" above the
  // table), as a blank row in the note's table is: it adds nothing rather than going missing.
  const filled = (row: number, column: number) => {
    const value = rows.get(row)?.[column];
    return value !== null && value !== undefined && String(value).trim() !== "";
  };
  const slots =
    axis.axis === "row"
      ? numbers
          .filter((row) => row <= target.row && row !== header)
          .map((row) => ({
            row,
            column: target.column,
            label: filled(row, target.column) ? String(rows.get(row)?.[0] ?? "") : "",
          }))
      : Array.from({ length: target.column }, (_, offset) => ({
          row: target.row,
          column: offset + 1,
          label: filled(target.row, offset + 1) ? String(heading?.[offset + 1] ?? "") : "",
        }));
  const targetId = `${columnName(target.column)}${target.row}`;
  const entries: FootingEntry[] = slots.map((slot) => ({
    id: `${columnName(slot.column)}${slot.row}`,
    label: slot.label,
    figure: null,
  }));
  const group = figureFooting(entries).find((fact) => fact.id === targetId);
  if (
    !group ||
    axis.componentIds.length === 0 ||
    [...covered.keys()].some((ref) => !group.componentIds.includes(ref)) ||
    group.componentIds.filter((ref) => !covered.has(ref)).length > limit
  )
    return null;
  const citations = createCitationSession(documents, { onRecord: () => undefined });
  citations.show([{ ...source, seq: 0, position: 0, windowFrom: 0, windowTo: 0 }]);
  const supplemental: FigureInput[] = [];
  const used = new Set([...group.componentIds, targetId]);
  // A cell beside the total in its own column or row, read in the unit and scale the total's line
  // states, its number the one the cell holds.
  const cellInput = (
    entry: FootingEntry,
    unit: UnitText,
    quote: string,
    from: number,
    to: number,
  ): FigureInput | null => {
    const position = parseCellRef(entry.id);
    const held = position ? rows.get(position.row)?.[position.column] : undefined;
    const matches = readFigures(quote, {
      ...documentFigureContext(units),
      header: stated.unitStatement?.citation.quote,
      midLine: true,
    }).filter((figure) => figure.start >= from && figure.end <= to);
    const [matched, ...more] = matches;
    if (!position || !matched || more.length > 0) return null;
    const reading = [matched, ...matched.ambiguous.flatMap((each) => each.readings)].find(
      (each) => each.scale === stated.number.scale && same(each.unit, stated.number.unit),
    );
    if (!reading) return null;
    const quoted = citations.quotes.quote({
      passage: source.passageId,
      location: englishLocation({
        kind: "rows",
        sheet: cell.sheet,
        from: position.row,
        to: position.row,
      }),
      quote,
      pageFrom: null,
      pageTo: null,
    });
    if ("problem" in quoted) return null;
    return {
      name: `source_${entry.id}`,
      label: entry.label,
      citation: { ...quoted.citation, ...quoted.check() },
      number: {
        chars: matched.chars,
        at: matched.start,
        value: typeof held === "number" ? held * reading.scale : reading.value,
        scale: reading.scale,
        scaleWord: reading.scaleWord,
        unit: reading.unit,
        decimals: reading.decimals,
        approximate: matched.approximate,
        reading: null,
      },
      cell: { sheet: cell.sheet, ref: entry.id, stored: cellNumber(unit.label, entry.id) },
      unitStatement: stated.unitStatement,
    };
  };
  const proven = entries.map((entry): FootingEntry => {
    if (!used.has(entry.id)) return entry;
    const position = parseCellRef(entry.id);
    if (!position) return entry;
    let input: FigureInput | null = entry.id === targetId ? stated : null;
    const represented = covered.get(entry.id)?.[0];
    const previous = represented ? findings.get(represented)?.sourceInput : null;
    // Its place, not its value, confirms it: a cell may store more than it shows (10.4 shown as 10).
    // One that no longer stands is read from its cell again.
    if (!input && previous && writesAt(previous)) input = previous;
    if (!input) {
      const unit = units.find(
        (unit) =>
          unit.kind === "rows" &&
          (unit.label?.sheet ?? null) === cell.sheet &&
          anchorsOf(unit).some((anchor) => anchor.target === entry.id),
      );
      const anchor = unit ? anchorsOf(unit).find((anchor) => anchor.target === entry.id) : null;
      if (!unit || !anchor) return entry;
      const start = unit.text.lastIndexOf("\n", anchor.start - 1) + 1;
      const ending = unit.text.indexOf("\n", anchor.end);
      const quote = unit.text.slice(start, ending < 0 ? unit.text.length : ending);
      input = cellInput(entry, unit, quote, anchor.start - start, anchor.end - start);
    }
    if (
      !input ||
      input.cell?.ref !== entry.id ||
      input.cell.sheet !== cell.sheet ||
      input.citation.check !== "found" ||
      (input.unitStatement && input.unitStatement.citation.check !== "found")
    )
      return entry;
    const figure = sourceFigure(input, units);
    if (!figure) return entry;
    if (entry.id !== targetId && !represented) supplemental.push(input);
    return { ...entry, figure };
  });
  const fact = figureFooting(proven).find((fact) => fact.id === targetId);
  if (
    !fact ||
    fact.sum === null ||
    fact.agrees === null ||
    supplemental.length > limit ||
    fact.componentIds.some((ref) => !used.has(ref))
  )
    return null;
  const included = supplemental.filter(
    (input) => input.cell && fact.componentIds.includes(input.cell.ref),
  );
  return {
    axis: axis.axis,
    componentIds: [...axis.componentIds],
    inputs: included,
    sum: fact.sum,
    agrees: fact.agrees,
  };
}

/** Where each element with an id is in one top-level Block, with what the Block holds for the schedule. */
const placesOfBlock = perBlock((block) => {
  const entries: { id: string; place: Place; heading: boolean }[] = [];
  const tables: [string, SourceGrid][] = [];
  const figures: NodeJSON[] = [];
  let paragraph = 0;
  let heading: string | null | undefined;
  const visit = (element: Y.XmlElement) => {
    if (element.nodeName === "heading") heading = plainText(element);
    if (element.nodeName === "paragraph") paragraph++;
    if (element.nodeName === CALCULATED_FIGURE_NODE) figures.push(nodeOf(element));
    const id = element.getAttribute("id");
    if (typeof id === "string") {
      entries.push({
        id,
        place: { element, heading: heading ?? null, paragraph, citedAt: citationsIn(element) },
        heading: heading !== undefined,
      });
      if (element.nodeName === "table") tables.push([id, gridOfTable(nodeOf(element))]);
    }
    for (const child of element.toArray()) if (child instanceof Y.XmlElement) visit(child);
  };
  visit(block);
  return { entries, tables, figures, paragraphs: paragraph, heading };
});

function citationsIn(element: Y.XmlElement): () => ReadonlySet<number> {
  let starts: ReadonlySet<number> | undefined;
  return () => {
    starts ??= new Set(
      partsOf(element).flatMap(({ node, start }) =>
        node instanceof Y.XmlElement && node.nodeName === CITATION_NODE ? [start] : [],
      ),
    );
    return starts;
  };
}

function placesInElements(elements: readonly Y.XmlElement[]) {
  const places = new Map<string, Place>();
  const tables = new Map<string, SourceGrid>();
  const figures: NodeJSON[] = [];
  let paragraph = 0;
  let heading: string | null = null;
  for (const block of elements) {
    const read = placesOfBlock(block);
    for (const entry of read.entries)
      places.set(entry.id, {
        ...entry.place,
        heading: entry.heading ? entry.place.heading : heading,
        paragraph: paragraph + entry.place.paragraph,
      });
    for (const [id, grid] of read.tables) tables.set(id, grid);
    figures.push(...read.figures);
    paragraph += read.paragraphs;
    if (read.heading !== undefined) heading = read.heading;
  }
  return { places, tables, figures };
}

function placesIn(blocks: Y.XmlFragment) {
  return placesInElements(
    blocks.toArray().filter((block): block is Y.XmlElement => block instanceof Y.XmlElement),
  );
}

function retainedAnalyses(blocks: Y.XmlFragment, nodes: readonly NodeJSON[], mindId: string) {
  const groups = new Map<string, NodeJSON[]>();
  const invalid = new Set<string>();
  const analyses: RetainedFigureAnalysis[] = [];
  for (const node of nodes) {
    try {
      const figure = calculatedFiguresIn([node])[0];
      if (!figure?.figure.analysis) continue;
      if (!figure.analysisId) throw new Error("The calculated figure's Analysis id is missing.");
      groups.set(figure.analysisId, [...(groups.get(figure.analysisId) ?? []), node]);
    } catch (error) {
      const id = node.attrs?.analysisId;
      if (typeof id === "string") invalid.add(id);
      console.error(
        `Mind ${mindId}: reading a calculated figure's Analysis reference failed`,
        error,
      );
    }
  }
  for (const [id, figures] of groups) {
    if (invalid.has(id)) continue;
    try {
      if (!blocks.doc) throw new Error("The Note's Analysis record is unavailable.");
      analyses.push(...figureRunsFor(blocks.doc, figures));
    } catch (error) {
      invalid.add(id);
      console.error(`Mind ${mindId}: reading retained Analysis ${id} failed`, error);
    }
  }
  return { analyses, invalid };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function ownerOf(occurrence: FigureOccurrence, owners: readonly Owner[]): Owner | null {
  if (occurrence.locator.kind === "chart") {
    const blockId = occurrence.locator.blockId;
    return owners.find((owner) => owner.element.getAttribute("id") === blockId) ?? null;
  }
  const { from, to } = occurrence.locator;
  return (
    owners
      .filter(
        (owner) =>
          owner.element.getAttribute("id") === from.blockId &&
          owner.sentences.from < to.offset &&
          owner.sentences.to > from.offset,
      )
      .sort((a, b) => b.check.checkedAt.localeCompare(a.check.checkedAt))[0] ?? null
  );
}

// A verified document's table row is one claim, marked on its first cell and holding the figures
// of every cell in the row (#1368).
function rowOwnerOf(
  occurrence: FigureOccurrence,
  owners: readonly Owner[],
  places: ReadonlyMap<string, Place>,
): Owner | null {
  if (occurrence.locator.kind !== "text" || !occurrence.table) return null;
  const row = places.get(occurrence.locator.from.blockId)?.element.parent?.parent;
  if (!(row instanceof Y.XmlElement)) return null;
  return (
    owners.find(
      (owner) =>
        owner.element.parent?.parent === row &&
        owner.check.figures?.some((figure) => figure.id === occurrence.id),
    ) ?? null
  );
}

function childOf(occurrence: FigureOccurrence, owner: Owner | null) {
  return owner?.check.figures?.find((figure) => figure.id === occurrence.id) ?? null;
}

/** The id already says where in its sentence a figure is, so a sentence moved by an edit before it keeps its figures. */
function sameIdentity(occurrence: FigureOccurrence, child: FigureCheckAttributes) {
  return (
    occurrence.id === child.id &&
    occurrence.reading.chars === child.reading.chars &&
    same(occurrence.calculated, child.calculated)
  );
}

function sameOccurrence(occurrence: FigureOccurrence, child: FigureCheckAttributes) {
  return (
    sameIdentity(occurrence, child) &&
    (child.context === undefined
      ? !occurrence.table && occurrence.reading.ambiguous.length === 0
      : child.context === occurrence.context)
  );
}

function emptyFinding(occurrence: FigureOccurrence): FigureFinding {
  return {
    id: occurrence.id,
    locator: occurrence.locator,
    reading: occurrence.reading,
    calculated: occurrence.calculated,
    context: occurrence.context,
    ...(occurrence.label !== undefined && { label: occurrence.label }),
    source: null,
    sourceInput: null,
    roundedFrom: null,
    difference: null,
    footing: [],
  };
}

function roleOf(
  place: Place | undefined,
  axis: Axis,
  table: Place | undefined,
  grid: SourceGrid,
  column: number,
): FootingEntry["role"] {
  const read = (value: unknown) => (value === "total" || value === "detail" ? value : undefined);
  let cell: unknown = place?.element;
  while (
    cell instanceof Y.XmlElement &&
    cell.nodeName !== "tableCell" &&
    cell.nodeName !== "tableHeader"
  )
    cell = cell.parent;
  if (!(cell instanceof Y.XmlElement)) return undefined;
  if (axis === "row")
    return cell.parent instanceof Y.XmlElement
      ? read(cell.parent.getAttribute("figureRowRole"))
      : undefined;
  const own = read(cell.getAttribute("figureColumnRole"));
  if (own) return own;
  const rows =
    table?.element.toArray().filter((row): row is Y.XmlElement => row instanceof Y.XmlElement) ??
    [];
  for (const [rowIndex, row] of rows.entries()) {
    const cells = row
      .toArray()
      .filter((cell): cell is Y.XmlElement => cell instanceof Y.XmlElement);
    let index = 0;
    for (const [start, slot] of (grid[rowIndex] ?? []).entries()) {
      if (!slot || slot.continued) continue;
      const candidate = cells[index++];
      const span = Number(candidate?.getAttribute("colspan")) || 1;
      if (column >= start && column < start + span) {
        const inherited = read(candidate?.getAttribute("figureColumnRole"));
        if (inherited) return inherited;
      }
    }
  }
  return undefined;
}

/**
 * A table's figures are added up at the scale the note writes them: a scale its caption or
 * heading states applies to every cell alike, so it can't change whether they add up, and
 * no cell's check has to settle it first. A check's other choices, such as a bracket's sign,
 * still count.
 */
function footedReading(written: Figure, checked: Figure | undefined): Figure {
  const reading = checked && checked.scale === written.scale ? checked : written;
  return { ...reading, ambiguous: reading.ambiguous.filter((each) => each.kind !== "scale") };
}

function tableFooting(
  occurrences: readonly FigureOccurrence[],
  findings: ReadonlyMap<string, FigureFinding>,
  layout: ReturnType<typeof placesIn>,
): Map<string, FigureFinding["footing"]> {
  const found = new Map<string, FigureFinding["footing"]>();
  for (const [tableId, grid] of layout.tables) {
    const inTable = occurrences.filter((occurrence) => occurrence.table?.blockId === tableId);
    const at = (row: number, column: number) =>
      inTable.filter(
        (occurrence) => occurrence.table?.row === row && occurrence.table.column === column,
      );
    const width = grid[0]?.length ?? 0;
    const run = (axis: Axis, fixed: number) => {
      const entries: FootingEntry[] = [];
      const count = axis === "row" ? grid.length : width;
      for (let position = 0; position < count; position++) {
        const row = axis === "row" ? position : fixed;
        const column = axis === "row" ? fixed : position;
        const slot = grid[row]?.[column];
        if (!slot || slot.header || slot.continued) continue;
        const values = at(row, column);
        if (axis === "column" && column === 0 && values.length === 0) continue;
        const occurrence = values.length === 1 ? values[0] : undefined;
        const label =
          axis === "row"
            ? (grid[row]?.[0]?.text ?? "")
            : ([
                ...new Set(
                  grid
                    .slice(0, row)
                    .flatMap((slots) => (slots[column]?.header ? [slots[column]?.text ?? ""] : [])),
                ),
              ].at(-1) ?? "");
        const id = occurrence?.id ?? JSON.stringify(["cell", tableId, row, column]);
        const figure = occurrence
          ? footedReading(occurrence.reading, findings.get(occurrence.id)?.reading)
          : null;
        const place =
          occurrence?.locator.kind === "text"
            ? layout.places.get(occurrence.locator.from.blockId)
            : undefined;
        entries.push({
          id,
          label:
            !occurrence && slot.text.trim() === "" && label.trim() === "" ? "" : label || slot.text,
          figure,
          role: roleOf(place, axis, layout.places.get(tableId), grid, column),
        });
      }
      for (const footing of figureFooting(entries)) {
        if (!findings.has(footing.id)) continue;
        found.set(footing.id, [...(found.get(footing.id) ?? []), { ...footing, axis }]);
      }
    };
    for (let column = 0; column < width; column++) run("row", column);
    for (let row = 0; row < grid.length; row++) run("column", row);
  }
  return found;
}

function progressOf(
  occurrences: readonly FigureOccurrence[],
  owners: readonly Owner[],
): FigureSchedule["progress"] {
  const raw = occurrences.flatMap((occurrence) => {
    const owner = ownerOf(occurrence, owners);
    if (!owner) return [];
    const child = childOf(occurrence, owner);
    if (owner.check.figures && !child) return [];
    return [child ?? owner.check];
  });
  const active = raw
    .filter((check) => check.state === "checking" && check.request !== "")
    .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0]?.request;
  if (!active) return null;
  const targets = raw.filter((check) => check.request === active);
  return {
    done: targets.filter((check) => check.state !== "checking").length,
    total: targets.length,
  };
}

/** How an Analysis table's state shows among a schedule's figures (#2378). */
function tableStateShown(shown: AnalysisTableShown): {
  shown: ClaimCheckShown;
  reason: FigureScheduleRow["reason"];
} {
  const { state } = shown;
  switch (state.kind) {
    case "recalculated":
      return { shown: { state: "supported" }, reason: null };
    case "differs":
      return { shown: { state: "unsupported" }, reason: "differs-from-analysis" };
    case "needs-recheck":
      return { shown: { state: "needs-recheck", why: state.why }, reason: "needs-recheck" };
    case "calculated":
      return { shown: { state: "not-checked", reason: "analysis" }, reason: null };
    case "kept-inside":
      return { shown: { state: "not-checked", reason: "kept-inside" }, reason: null };
    case "unavailable":
      return { shown: { state: "not-checked", reason: "analysis-gone" }, reason: null };
  }
}

/**
 * A table's caption line, the top-level line whose marker is bound as the table is, wherever it
 * stands, and the marker's offset in it.
 */
function captionOf(
  blocks: Y.XmlFragment,
  binding: AnalysisTableBinding,
): { element: Y.XmlElement; at: number } | null {
  for (const line of blocks.toArray()) {
    if (!(line instanceof Y.XmlElement) || line.nodeName === "table") continue;
    const marker = partsOf(line).find(({ node }) => {
      const bound =
        node instanceof Y.XmlElement && node.nodeName === ANALYSIS_TABLE_NODE
          ? readTableBinding(node.getAttribute(ANALYSIS_TABLE_ATTRIBUTE))
          : null;
      return bound !== null && sameBinding(bound, binding);
    });
    if (marker) return { element: line, at: marker.start };
  }
  return null;
}

/**
 * Each table that is an Analysis's own, one row however many cells it has (#2378): its state is
 * worked out from the run the Note keeps, never its cells' text against the Documents.
 */
function analysisTableRows(
  blocks: Y.XmlFragment,
  input: FigureScheduleInput,
  places: ReturnType<typeof placesIn>["places"],
): { row: Omit<FigureScheduleRow, "number">; analyses: RetainedFigureAnalysis[] }[] {
  const doc = blocks.doc;
  if (!doc) return [];
  return blocks.toArray().flatMap((table) => {
    if (!(table instanceof Y.XmlElement) || table.nodeName !== "table") return [];
    const binding = keptBinding(doc, table.getAttribute(ANALYSIS_TABLE_ATTRIBUTE));
    const tableId = table.getAttribute("id");
    if (!binding || typeof tableId !== "string") return [];
    const node = nodeOf(table);
    let analyses: RetainedFigureAnalysis[] = [];
    try {
      analyses = figureRunsFor(doc, [node]);
    } catch (error) {
      console.error(`Mind ${input.mindId}: reading Analysis table ${tableId}'s run failed`, error);
    }
    const kept = boundTableFor(node, keptAnalysisTables(analyses));
    const caption = captionOf(blocks, binding);
    const shown = analysisTableShown(
      node,
      kept,
      input.language ?? "en",
      input.versions,
      input.keptInside ?? null,
      caption ? plainText(caption.element) : null,
    );
    const captionId = caption?.element.getAttribute("id");
    const title = caption ? plainText(caption.element).trim() : (kept?.label ?? "");
    const at =
      caption && typeof captionId === "string"
        ? { blockId: captionId, offset: caption.at }
        : { blockId: tableId, offset: 0 };
    const place = places.get(at.blockId);
    const reading: Figure = {
      value: 0,
      scale: 1,
      scaleWord: null,
      unit: { kind: "plain" },
      decimals: 0,
      start: 0,
      end: title.length,
      chars: title,
      currency: null,
      approximate: false,
      rangeTo: null,
      footnote: null,
      ambiguous: [],
    };
    return [
      {
        analyses,
        row: {
          id: JSON.stringify(["analysis-table", tableId]),
          locator: { kind: "text", from: at, to: { ...at, offset: at.offset + 1 } },
          reading,
          calculated: null,
          sourceInput: null,
          roundedFrom: null,
          difference: null,
          footing: [],
          analysisTable: { title, columns: shown.columns },
          sentence: null,
          ...tableStateShown(shown),
          sourceValue: null,
          sourceShown: null,
          checkedAt: null,
          model: null,
          cited: true,
          signOff: null,
          place: { heading: place?.heading ?? null, paragraph: place?.paragraph ?? 0 },
        },
      },
    ];
  });
}

function findingsFrom(
  occurrences: readonly FigureOccurrence[],
  owners: readonly Owner[],
  layout: ReturnType<typeof placesIn>,
  input: CheckedNow,
) {
  const figureContexts = new Map(
    occurrences.map((occurrence) => [occurrence.id, occurrence.context]),
  );
  const findings = new Map<string, FigureFinding>();
  // By occurrence, not id: a figure pasted with another's id reads its own sentence's check (#2378).
  const states: {
    owner: Owner | null;
    child: FigureCheckAttributes | null;
    now: Omit<ClaimCheckNow, "footing">;
    current: boolean;
    finding: FigureFinding;
  }[] = [];
  const repeated = new Set(
    occurrences.map((occurrence) => occurrence.id).filter((id, at, ids) => ids.indexOf(id) !== at),
  );
  for (const occurrence of occurrences) {
    const owner =
      ownerOf(occurrence, owners) ??
      (repeated.has(occurrence.id) ? null : rowOwnerOf(occurrence, owners, layout.places));
    const child = childOf(occurrence, owner);
    // A figure whose id another one shares reads its own words, never the other's.
    const contexts = repeated.has(occurrence.id)
      ? new Map([...figureContexts, [occurrence.id, occurrence.context]])
      : figureContexts;
    const now = { ...input, text: owner?.sentence ?? "", figureContexts: contexts };
    const current =
      child !== null &&
      sameOccurrence(occurrence, child) &&
      figureBasisShown(child, now).state !== "needs-recheck";
    const finding = child
      ? {
          ...(readFigureFinding(child) ?? emptyFinding(occurrence)),
          locator: occurrence.locator,
          calculated: occurrence.calculated,
          context: occurrence.context,
          label: occurrence.label,
          reading: current ? child.reading : occurrence.reading,
        }
      : emptyFinding(occurrence);
    findings.set(occurrence.id, finding);
    states.push({ owner, child, now, current, finding });
  }
  const checking = new Set(
    occurrences.flatMap((occurrence, index) => {
      const state = states[index];
      return (state?.child ?? state?.owner?.check)?.state === "checking" ? [occurrence.id] : [];
    }),
  );
  const footing = new Map(
    [...tableFooting(occurrences, findings, layout)].map(([id, axes]): [string, LiveFooting] => [
      id,
      {
        footing: axes,
        waiting: axes.some((axis) => axis.componentIds.some((each) => checking.has(each))),
      },
    ]),
  );
  return { occurrences, owners, layout, states, findings, footing };
}

function readFindings(blocks: Y.XmlFragment, input: CheckedNow) {
  return findingsFrom(figuresInMind(blocks), checkedSentences(blocks), placesIn(blocks), input);
}

/** Each figure's footing against its table as the Note's marks and numbers are now (#2998). */
export function noteFooting(
  blocks: Y.XmlFragment,
  input: CheckedNow,
): ReadonlyMap<string, LiveFooting> {
  const elements = blocks
    .toArray()
    .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
  const tables = elements.filter(containsTable);
  if (tables.length === 0) return new Map();
  return findingsFrom(
    tableFiguresInBlocks(elements, tables),
    checkedSentencesInBlocks(tables),
    placesInElements(tables),
    input,
  ).footing;
}

async function placesOfBlockAsync(
  block: Y.XmlElement,
  yieldTurn: () => Promise<void>,
  sliceMs: number,
) {
  const entries: { id: string; place: Place; heading: boolean }[] = [];
  const tables: [string, SourceGrid][] = [];
  const figures: NodeJSON[] = [];
  let paragraph = 0;
  let heading: string | null | undefined;
  let sliceStart = performance.now();
  const stack: Y.XmlElement[] = [block];
  while (stack.length > 0) {
    const element = stack.pop();
    if (!element) continue;
    if (element.nodeName === "heading") heading = plainText(element);
    if (element.nodeName === "paragraph") paragraph++;
    if (element.nodeName === CALCULATED_FIGURE_NODE) figures.push(nodeOf(element));
    const id = element.getAttribute("id");
    if (typeof id === "string") {
      entries.push({
        id,
        place: { element, heading: heading ?? null, paragraph, citedAt: citationsIn(element) },
        heading: heading !== undefined,
      });
      if (element.nodeName === "table") tables.push([id, gridOfTable(nodeOf(element))]);
    }
    const children = element.toArray();
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child instanceof Y.XmlElement) stack.push(child);
    }
    if (performance.now() - sliceStart >= sliceMs) {
      await yieldTurn();
      sliceStart = performance.now();
    }
  }
  return { entries, tables, figures, paragraphs: paragraph, heading };
}

/**
 * Table-cell places and footing for a Mind's snapshot, reading only table Blocks and yielding
 * between slices so a long Note never holds the main process past its budget (#3822).
 */
export async function readTableSnapshot(
  blocks: Y.XmlFragment,
  input: CheckedNow,
  yieldTurn: () => Promise<void>,
  sliceMs = 15,
): Promise<{ cellFigures: CellFigurePlace[]; footing: FigureFootingNow[] }> {
  const elements = blocks
    .toArray()
    .filter((child): child is Y.XmlElement => child instanceof Y.XmlElement);
  const tables = elements.filter(containsTable);
  if (tables.length === 0) return { cellFigures: [], footing: [] };
  const occurrences = await tableFiguresInBlocksAsync(elements, tables, yieldTurn, sliceMs);
  const cellFigures = tableCellPlacesOf(occurrences);
  await yieldTurn();
  const places = new Map<string, Place>();
  const grids = new Map<string, SourceGrid>();
  const figures: NodeJSON[] = [];
  const owners: Owner[] = [];
  const seenChecks = new Set<string>();
  let paragraph = 0;
  let heading: string | null = null;
  let sliceStart = performance.now();
  for (const block of tables) {
    const read = await placesOfBlockAsync(block, yieldTurn, sliceMs);
    for (const entry of read.entries)
      places.set(entry.id, {
        ...entry.place,
        heading: entry.heading ? entry.place.heading : heading,
        paragraph: paragraph + entry.place.paragraph,
      });
    for (const [id, grid] of read.tables) grids.set(id, grid);
    figures.push(...read.figures);
    paragraph += read.paragraphs;
    if (read.heading !== undefined) heading = read.heading;
    for (const mark of checkedSentencesInBlocks([block])) {
      if (seenChecks.has(mark.check.id)) continue;
      seenChecks.add(mark.check.id);
      owners.push(mark);
    }
    if (performance.now() - sliceStart >= sliceMs) {
      await yieldTurn();
      sliceStart = performance.now();
    }
  }
  const footing = new Map<string, LiveFooting>();
  if (grids.size > 0) {
    const layout = { places, tables: grids, figures };
    const { findings, states } = findingsFrom(
      occurrences,
      owners,
      { places, tables: new Map(), figures },
      input,
    );
    const checking = new Set(
      occurrences.flatMap((occurrence, index) => {
        const state = states[index];
        return (state?.child ?? state?.owner?.check)?.state === "checking" ? [occurrence.id] : [];
      }),
    );
    sliceStart = performance.now();
    for (const [tableId, grid] of layout.tables) {
      const oneTable = new Map([[tableId, grid]]);
      for (const [id, axes] of tableFooting(occurrences, findings, {
        places,
        tables: oneTable,
        figures,
      })) {
        footing.set(id, {
          footing: axes,
          waiting: axes.some((axis) => axis.componentIds.some((each) => checking.has(each))),
        });
      }
      if (performance.now() - sliceStart >= sliceMs) {
        await yieldTurn();
        sliceStart = performance.now();
      }
    }
  }
  return {
    cellFigures,
    footing: [...footing].map(([id, live]) => ({ id, ...live })),
  };
}

export function figureSchedule(input: FigureScheduleInput): FigureSchedule {
  const { blocks } = input;
  const {
    occurrences,
    owners,
    layout,
    states,
    findings,
    footing: live,
  } = readFindings(blocks, input);
  const retained = retainedAnalyses(blocks, layout.figures, input.mindId);
  const checked = new Set(
    occurrences.flatMap((occurrence, index) => {
      const state = states[index];
      return state?.current &&
        (state.child?.state === "supported" || state.child?.state === "contradicted")
        ? [occurrence.id]
        : [];
    }),
  );
  // A Note outside the walled Folder that keeps a total's source never reads it again, nor shows the
  // rows of it the Note never cited; its cells still foot it from the Note's own numbers.
  const readable = (total: FigureFinding) => {
    const documentId = total.sourceInput?.citation.documentId;
    return !documentId || !input.keptInside?.(documentId);
  };
  const signOffs = figureSignOffs(
    blocks.doc ? signOffsOf(blocks.doc) : [],
    occurrences.map((occurrence) => occurrence.id),
    input.personId ?? null,
  );
  let judged: ReturnType<typeof judgedNow> | undefined;
  const rows = occurrences.map((occurrence, index): FigureScheduleRow => {
    const state = states[index];
    const existing = state?.finding ?? emptyFinding(occurrence);
    const footing = live.get(occurrence.id)?.footing ?? [];
    const finding = {
      ...existing,
      footing,
      sourceFooting:
        state?.current && state.child?.state === "supported" && readable(existing)
          ? sourceFootingsOf(existing, footing, findings, checked, input.documents)
          : [],
    };
    const owner = state?.owner?.check;
    const now = state && {
      ...state.now,
      footing: live,
      judgedWith: () => {
        judged ??= judgedNow(blocks, input.title);
        return (owner && judged.get(owner.id)) ?? null;
      },
    };
    const check = state?.child ?? owner ?? null;
    let shown: FigureScheduleRow["shown"] = { state: "not-checked", reason: "unread" };
    // A figure with a result of its own, from a check made before sentences were judged whole,
    // shows that; any other shows its sentence's check, which read the figure in the sentence.
    // Beside figures that have results of their own, the sentence's verdict isn't this figure's:
    // only its re-check, Keep or run is.
    if (now && state?.owner?.check.kept) {
      shown = claimCheckShown(state.owner.check, now);
    } else if (now && state?.child) {
      shown = !sameIdentity(occurrence, state.child)
        ? { state: "needs-recheck", why: "edited" }
        : figureCheckShown({ ...state.child, ...finding, context: state.child.context }, now);
      if (owner) shown = judgedShown(owner, shown, now);
    } else if (now && state?.owner) {
      const parent = state.owner.check;
      const whole = claimCheckShown({ ...parent, figures: undefined }, now);
      if (
        !parent.figures?.length ||
        whole.state === "needs-recheck" ||
        whole.state === "kept" ||
        whole.state === "checking"
      )
        shown = whole;
    }
    shown = analysisFigureShown(shown, {
      run:
        retained.analyses.find((analysis) => analysis.id === occurrence.calculated?.analysisId) ??
        null,
      result: occurrence.calculated?.figure.analysis?.result ?? null,
      versions: input.versions,
      keptInside: input.keptInside ?? null,
      check: state?.child ?? null,
    });
    if (
      shown.state !== "needs-recheck" &&
      shown.state !== "kept" &&
      shown.state !== "contradicted" &&
      shown.state !== "checking" &&
      figureProblem(finding)
    )
      shown = { state: "unsupported" };
    if (
      occurrence.calculated?.figure.analysis &&
      (!occurrence.calculated.analysisId ||
        retained.invalid.has(occurrence.calculated.analysisId)) &&
      shown.state !== "kept"
    )
      shown = { state: "not-checked", reason: "no-evidence" };
    const reason =
      shown.state === "needs-recheck"
        ? "needs-recheck"
        : shown.state === "contradicted"
          ? "contradicted"
          : shown.state === "unsupported"
            ? (figureProblem(finding) ??
              namedReason(check?.unsupported) ??
              (check?.unsupported?.kind === "units"
                ? "units-may-differ"
                : check && saysNotFound(shown, check, 0)
                  ? "not-found"
                  : "unsupported"))
            : null;
    const place = layout.places.get(
      occurrence.locator.kind === "text"
        ? occurrence.locator.from.blockId
        : occurrence.locator.blockId,
    );
    // A what-if is no Document's number (#2347): it has no source value to show.
    const calculation =
      (check?.calculation?.figure.workbook?.changes.length ?? 0) > 0
        ? undefined
        : check?.calculation?.figure;
    const sourceValue =
      finding.sourceInput?.number.value ??
      (typeof calculation?.value === "number" ? calculation.value : null);
    const sourceShown = finding.sourceInput?.number.chars ?? calculation?.shown ?? null;
    const chart =
      occurrence.locator.kind === "chart" && place
        ? readChart(place.element.getAttributes())
        : null;
    const { locator } = occurrence;
    const chartValue =
      locator.kind === "chart" ? chart?.data.rows[locator.row]?.values[locator.series] : null;
    const cited =
      locator.kind === "chart"
        ? chartValue != null && valueCitations(chartValue).length > 0
        : place?.citedAt().has(locator.to.offset) === true;
    const signOff = signOffs.get(occurrence.id);
    return {
      ...finding,
      number: index + 1,
      cited,
      signOff: signOff
        ? signOffNow(
            signOffShown(
              signOff,
              figureSignOffBasis(finding),
              figureSignOffSources(finding),
              input.versions,
            ),
            input.personId ?? null,
          )
        : null,
      sentence: occurrence.sentence,
      shown,
      reason,
      sourceValue,
      sourceShown,
      checkedAt: check?.checkedAt || null,
      model:
        check?.providerId && check.modelId
          ? { providerId: check.providerId, modelId: check.modelId }
          : null,
      place: {
        heading: place?.heading ?? null,
        paragraph: place?.paragraph ?? 0,
        ...(occurrence.table && {
          table: {
            row: occurrence.table.row,
            column: occurrence.table.column,
            rowLabel: occurrence.table.rowLabel,
            columnLabel: occurrence.table.columnLabel,
          },
        }),
        ...(chart &&
          occurrence.locator.kind === "chart" && {
            chart: {
              rowLabel: chart.data.rows[occurrence.locator.row]?.label ?? "",
              seriesLabel: chart.data.series[occurrence.locator.series] ?? "",
            },
          }),
      },
    };
  });
  const tables = analysisTableRows(blocks, input, layout.places);
  for (const { row, analyses } of tables) {
    const at = rows.findIndex((each) => each.place.paragraph > row.place.paragraph);
    rows.splice(at < 0 ? rows.length : at, 0, { ...row, number: 0 });
    for (const analysis of analyses)
      if (!retained.analyses.some((each) => each.id === analysis.id))
        retained.analyses.push(analysis);
  }
  rows.forEach((row, index) => {
    row.number = index + 1;
  });
  const latest = rows
    .filter((row) => row.checkedAt)
    .sort((a, b) => (b.checkedAt ?? "").localeCompare(a.checkedAt ?? ""))[0];
  return {
    mindId: input.mindId,
    name: input.name,
    basis: input.basis,
    analyses: retained.analyses,
    rows,
    counts: {
      total: rows.length,
      supported: rows.filter((row) => row.shown.state === "supported").length,
      needsLook: rows.filter((row) =>
        ["unsupported", "contradicted", "needs-recheck"].includes(row.shown.state),
      ).length,
      notChecked: rows.filter((row) => row.shown.state === "not-checked").length,
      checking: rows.filter((row) => row.shown.state === "checking").length,
      kept: rows.filter((row) => row.shown.state === "kept").length,
      ownViews: rows.filter((row) => row.shown.state === "own-view").length,
    },
    checkedAt: latest?.checkedAt ?? null,
    model: latest?.model ?? null,
    progress: progressOf(occurrences, owners),
  };
}
