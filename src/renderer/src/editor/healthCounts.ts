/**
 * A Mind's health (#96, #1909): its Citations found and not found, whatever
 * their sentence's verdict, and its claims: those a check covers (unsupported,
 * contradicted, or with a Citation), and those still to check. One rule counts
 * the sentences a check reads (`checkedSentence` in ../../../shared/claimChecks):
 * a claim no check covers now is to check.
 *
 * Its own sentences count: in paragraphs, lists, quotes, Answers and table
 * cells added to it, not in headings, Questions, code, formulas or footnotes.
 * Changes still waiting don't count: the words and Citations they would add
 * aren't the Mind's yet.
 */
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CALCULATED_FIGURE_NODE,
  CHART_NODE,
  CITATION_NODE,
  type CitationAttributes,
  type CitationCheck,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import type { AnalysisTableShown } from "../../../shared/analysisTables";
import { readCalculatedFigureEvidence } from "../../../shared/calculatedFigures";
import {
  chartCheckText,
  chartPoints,
  fromAnalysisOnly,
  givesValue,
  gridOfTable,
  readChart,
  type SourceGrid,
} from "../../../shared/charts";
import {
  type CheckedSentence,
  checkedSentence,
  type KeptMark,
  keptOn,
} from "../../../shared/claimChecks";
import {
  checkableSentenceSpans,
  claimSentenceFrame,
  type WaitingProposalRange,
} from "../../../shared/claimSentences";
import { readTableBinding } from "../../../shared/figureRuns";
import { holdsFigures } from "../../../shared/figures";
import type { InlineTextPiece } from "../../../shared/inlineText";
import { memoized } from "../../../shared/memo";
import { isSkippedLine, sentenceKey } from "../../../shared/mindCheck";
import {
  countSentence,
  countTable,
  emptyHealth,
  type NoteHealth,
} from "../../../shared/noteHealth";
import { readProposalAttribute } from "../../../shared/proposals";
import { INLINE_NODE, onlyNamesItsTable } from "../../../shared/sentences";
import { onlyNamesItsSource } from "../../../shared/sourceNames";
import type { Verification, WorkbookCheck } from "../../../shared/verification";
import {
  importedSheetPages,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookSectionRow,
  resolveWorkbookBasis,
  type WorkbookCellInput,
  type WorkbookRowCell,
  type WorkbookRowInput,
  type WorkbookTableInput,
  workbookCellClaim,
  workbookCellRowNumber,
  workbookCellSpans,
  workbookRowLabel,
} from "../../../shared/workbookTable";
import { keptSpans, type ShownClaim, shownClaims } from "./claimChecks";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { skippedOn } from "./referenceBlocks";
import { cellRawWords, cellWords, proposed, workbookRowCells } from "./workbookCells";

export { CHECK_ROWS, type CheckRow, checkRows, type NoteHealth } from "../../../shared/noteHealth";

export const HEALTH_PARTS = [
  "found",
  "notFound",
  "unsupported",
  "contradicted",
  "toCheck",
  "noCitation",
] as const;
export type HealthPart = (typeof HEALTH_PARTS)[number];

/** Whether a sentence holds a figure, read once while its words stay the same: the health is counted again after every change. */
const holdsFiguresOnce = memoized(20_000, (words: string) => words, holdsFigures);

/**
 * Blocks whose text isn't counted: a table's header cell among them, which names its column or
 * row, as no check reads one (`inTableHeader`, #2378, #3465).
 */
const UNCOUNTED: ReadonlySet<string> = new Set([
  "question",
  "heading",
  "codeBlock",
  "blockMath",
  "tableHeader",
]);

/** What each sentence counts with, read the same way from the core and the window. */
export interface SentenceInput {
  claims: readonly ShownClaim[];
  /**
   * The last whole-Mind check found these sentences make no claim, by `sentenceKey`, or left
   * them out with their Block, by `blockLineKey` (#4244).
   */
  skipped?: ReadonlySet<string>;
  /** The last whole-Mind check couldn't tell whether these make a claim, by `sentenceKey`. */
  unexamined?: ReadonlySet<string>;
  /** Sentences an outside check task left unreported (#3862), by `sentenceKey`. */
  unchecked?: ReadonlySet<string>;
  /** Blocks an outside AI wrote or changed since the last whole check (#3862), by Block id. */
  uncheckedBlocks?: ReadonlySet<string>;
  /** The marks the User keeps as their own view, at their places. */
  kept?: readonly KeptMark[];
  omitted?: readonly KeptMark[];
  /** Whether the Note keeps the run a bound table names; one it lost is counted as a typed table. */
  tableKept?: (table: ProseMirrorNode) => boolean;
  /** A verified file's metadata, used for per-cell workbook framing and unified skip keys (#3920). */
  verification?: Verification | null;
  /** A verified workbook's cells when no full `Verification` is supplied (unit tests). */
  workbook?: WorkbookCheck | null;
}

export interface NoteHealthInput extends SentenceInput {
  citationCheck: (attributes: CitationAttributes, pos?: number) => CitationCheck;
  /**
   * What an Analysis's own table shows (#2378): it needs a look once, as one figure; a column not
   * recalculated counts as one figure not recalculated; one worked out again is a verdict earned.
   */
  tableShown?: (table: ProseMirrorNode) => AnalysisTableShown | null;
}

/** One sentence a check reads, where it is and how it counts. */
export interface SentencePlace {
  kind?: "chart";
  /** The whole sentence's first and last characters in the document. */
  from: number;
  to: number;
  /** As checks read it: an inline node as U+FFFC, a line break as "\n". */
  text: string;
  claim: ShownClaim | null;
  citations: { attributes: CitationAttributes; at: number; pos: number }[];
  /** Its top-level Block's id: what a write's "Check the rest" scopes itself to (#1909). */
  blockId: unknown;
  /** It is in a table cell. */
  inTable: boolean;
  state: CheckedSentence;
  /** The sentence sits in a Block an outside AI wrote or changed since the last whole check (#3862). */
  inUncheckedBlock?: boolean;
}

const inBlocks = (
  doc: ProseMirrorNode,
  pos: number,
  node: ProseMirrorNode,
  ids: ReadonlySet<string>,
): boolean => {
  if (ids.size === 0) return false;
  const own = node.attrs[BLOCK_ID_ATTRIBUTE];
  if (typeof own === "string" && ids.has(own)) return true;
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const id = $pos.node(depth).attrs[BLOCK_ID_ATTRIBUTE];
    if (typeof id === "string" && ids.has(id)) return true;
  }
  return false;
};

/** Each table's grid, read once while the table stays the same. */
const grids = new WeakMap<ProseMirrorNode, SourceGrid>();

/** Whether the paragraph at `pos` is in a table's value cell (`givesValue`), as the core reads it. */
function inValueCell(doc: ProseMirrorNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth - 2; depth > 0; depth--) {
    const table = $pos.node(depth);
    if (table.type.name !== "table") continue;
    const grid = grids.get(table) ?? gridOfTable(table.toJSON());
    grids.set(table, grid);
    return givesValue(grid, $pos.index(depth), $pos.index(depth + 1));
  }
  return false;
}

/** A line's text as the core's check reads it: an inline node as U+FFFC, a line break as "\n". */
const lineText = (paragraph: ProseMirrorNode): string =>
  paragraph.textBetween(0, paragraph.content.size, "\n", (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : INLINE_NODE,
  );

function workbookTablesFromDoc(
  doc: ProseMirrorNode,
  verification: Verification | null,
  workbook: WorkbookCheck,
): WorkbookTableInput[] {
  const formulaIds = new Set(workbook.formulaBlocks);
  const typedIds = workbook.typedBlocks ? new Set(workbook.typedBlocks) : null;
  const cellsMap = workbook.cells;
  const tables: WorkbookTableInput[] = [];
  let previousNonTable = "";
  doc.forEach((child) => {
    if (proposed(child)) return;
    if (child.type.name !== "table") {
      previousNonTable = child.isTextblock ? cellWords(child) : "";
      return;
    }
    const caption = previousNonTable;
    previousNonTable = "";
    const firstRow = child.firstChild;
    const headed = firstRow?.firstChild?.type.name === "tableHeader";
    const headings: string[] = [];
    if (headed && firstRow) {
      firstRow.forEach((headerCell) => {
        const para = headerCell.firstChild;
        headings.push(para ? cellWords(para) : "");
      });
    }
    const rows: WorkbookRowInput[] = [];
    child.forEach((rowNode) => {
      if (rowNode.type.name !== "tableRow") return;
      let isHeader = false;
      let sheetPage: number | null = null;
      let excelRow: number | null = null;
      const cells: WorkbookCellInput[] = [];
      rowNode.forEach((cellNode) => {
        if (cellNode.type.name === "tableHeader") isHeader = true;
        const para = cellNode.firstChild;
        const rawId = para?.attrs[BLOCK_ID_ATTRIBUTE];
        const blockId = typeof rawId === "string" ? rawId : "";
        if (blockId !== "") {
          if (sheetPage === null && verification) {
            const page = verification.pages[blockId];
            if (page !== undefined) sheetPage = page;
          }
          if (excelRow === null && cellsMap) {
            const ref = cellsMap[blockId];
            if (ref) excelRow = workbookCellRowNumber(ref);
          }
        }
        const rawText = para ? cellRawWords(para) : "";
        const text = rawText.trim();
        const isFormula = blockId !== "" && formulaIds.has(blockId);
        const isTyped = blockId !== "" && typedIds?.has(blockId) === true;
        const cellRef = blockId !== "" ? cellsMap?.[blockId] : undefined;
        const sentences: { blockId: string; occurrence: number; text: string }[] = [];
        if (!isHeader && blockId !== "") {
          const occurrences = new Map<string, number>();
          for (const span of workbookCellSpans(rawText)) {
            const sentenceText = rawText.slice(span.from, span.to);
            const occurrence = occurrences.get(sentenceText) ?? 0;
            occurrences.set(sentenceText, occurrence + 1);
            sentences.push({ blockId, occurrence, text: sentenceText });
          }
        }
        cells.push({
          blockId,
          text,
          isFormula,
          isTyped,
          ...(cellRef && { cellRef }),
          sentences,
        });
      });
      rows.push({ excelRow, sheetPage, isHeader, cells });
    });
    tables.push({ caption, headings, rows });
  });
  return tables;
}

const holdsTableMarker = (paragraph: ProseMirrorNode): boolean => {
  let holds = false;
  paragraph.forEach((child) => {
    if (child.type.name === ANALYSIS_TABLE_NODE) holds = true;
  });
  return holds;
};

const STANDING_ROW_STATES: ReadonlySet<ShownClaim["shown"]["state"]> = new Set([
  "supported",
  "unsupported",
  "contradicted",
  "own-view",
]);

const isStandingRowClaim = (claim: ShownClaim): boolean =>
  claim.check.judgedWith?.file !== undefined &&
  (STANDING_ROW_STATES.has(claim.shown.state) ||
    (claim.shown.state === "not-checked" && claim.shown.reason === "library-unsettled"));

/** A paragraph's sentence a check reads, its places counted from the paragraph's own position. */
interface ParagraphSentence {
  from: number;
  to: number;
  text: string;
  cited: { attributes: CitationAttributes; at: number; pos: number }[];
  hasFigures: boolean;
  key: string;
  occurrence: number;
}

/**
 * Each paragraph's sentences, read once while the paragraph stays the same: the health is counted
 * again after every change, and a synced change keeps every paragraph it didn't reach (#3943).
 */
const paragraphSentences = new WeakMap<ProseMirrorNode, readonly ParagraphSentence[]>();
const workbookCellSentences = new WeakMap<ProseMirrorNode, readonly ParagraphSentence[]>();

const hasWaitingProposal = (node: ProseMirrorNode): boolean =>
  readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]) !== null ||
  node.marks.some(
    (mark) => mark.type.name === PROPOSAL_INSERT_MARK || mark.type.name === PROPOSAL_DELETE_MARK,
  );

function readParagraphSentences(
  paragraph: ProseMirrorNode,
  inWorkbookCell: boolean,
): readonly ParagraphSentence[] {
  const pieces: InlineTextPiece[] = [];
  const waitingProposals: WaitingProposalRange[] = [];
  const citations: { attributes: CitationAttributes; at: number; pos: number }[] = [];
  const figures: { from: number; to: number }[] = [];
  let projectedAt = 0;
  paragraph.forEach((child, offset) => {
    const from = 1 + offset;
    const to = from + child.nodeSize;
    if (hasWaitingProposal(child)) waitingProposals.push({ from, to });
    if (child.isText) {
      const words = child.text ?? "";
      pieces.push({ kind: "text", text: words, from, to });
      projectedAt += words.length;
      return;
    }
    const type = child.type.name;
    if (type === CITATION_NODE) {
      citations.push({ attributes: child.attrs as CitationAttributes, at: projectedAt, pos: from });
      pieces.push({ kind: "citation", from, to });
      return;
    }
    if (type === "hardBreak") {
      pieces.push({ kind: "break", from, to });
      projectedAt += 1;
      return;
    }
    const figure =
      type === CALCULATED_FIGURE_NODE ? readCalculatedFigureEvidence(child.attrs) : null;
    if (type === CALCULATED_FIGURE_NODE) figures.push({ from, to });
    pieces.push({ kind: "atom", from, to, ...(figure && { shown: figure.figure.shown }) });
    projectedAt += (figure?.figure.shown ?? INLINE_NODE).length;
  });
  const frame = claimSentenceFrame(pieces, { waitingProposals, workbookCell: inWorkbookCell });
  return checkableSentenceSpans(frame).flatMap((span) => {
    const cited = citations.filter((each) => each.pos >= span.from && each.pos < span.extent);
    // As the core reads it: a sentence that only names its source is no check's (#3093).
    if (
      onlyNamesItsSource(
        span.text,
        cited.map((each) => each.attributes),
      )
    )
      return [];
    const hasFigures =
      figures.some((figure) => figure.from >= span.from && figure.to <= span.to) ||
      holdsFiguresOnce(span.text);
    return [
      {
        from: span.from,
        to: span.extent,
        text: span.text,
        cited,
        hasFigures,
        key: sentenceKey(span.text),
        occurrence: span.occurrence,
      },
    ];
  });
}

export function sentencesOf(
  paragraph: ProseMirrorNode,
  fallbackToWorkbookCells = false,
): readonly ParagraphSentence[] {
  const cache = fallbackToWorkbookCells ? workbookCellSentences : paragraphSentences;
  const known = cache.get(paragraph);
  if (known) return known;
  const read = readParagraphSentences(paragraph, fallbackToWorkbookCells);
  cache.set(paragraph, read);
  return read;
}

/** Whether claims are sorted and non-overlapping, so lookups can halve instead of scanning every claim (#3943). */
function claimsDisjoint(claims: readonly ShownClaim[]): boolean {
  for (let i = 1; i < claims.length; i++) {
    const prev = claims[i - 1];
    const curr = claims[i];
    if (prev && curr && prev.to > curr.from) return false;
  }
  return true;
}

function claimOverlapping(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
  to: number,
): ShownClaim | null {
  if (!disjoint) return claims.find((each) => each.from < to && each.to > from) ?? null;
  let low = 0;
  let high = claims.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const each = claims[mid];
    if (each && each.to <= from) low = mid + 1;
    else high = mid;
  }
  const hit = claims[low];
  return hit && hit.from < to && hit.to > from ? hit : null;
}

function claimsWithin(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
  to: number,
): ShownClaim[] {
  if (!disjoint) return claims.filter((claim) => claim.from >= from && claim.to <= to);
  let low = 0;
  let high = claims.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const each = claims[mid];
    if (each && each.from < from) low = mid + 1;
    else high = mid;
  }
  const found: ShownClaim[] = [];
  for (let i = low; i < claims.length; i++) {
    const each = claims[i];
    if (!each || each.from > to) break;
    if (each.to <= to) found.push(each);
  }
  return found;
}

function chartClaimAt(
  claims: readonly ShownClaim[],
  disjoint: boolean,
  from: number,
): ShownClaim | null {
  if (!disjoint)
    return claims.find((claim) => claim.kind === "chart" && claim.from === from) ?? null;
  let low = 0;
  let high = claims.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const each = claims[mid];
    if (each && each.from < from) low = mid + 1;
    else high = mid;
  }
  for (let i = low; i < claims.length; i++) {
    const each = claims[i];
    if (!each || each.from > from) break;
    if (each.kind === "chart") return each;
  }
  return null;
}

function eachSentence(
  doc: ProseMirrorNode,
  input: SentenceInput,
  visit: (place: SentencePlace) => void,
  visitTable?: (table: ProseMirrorNode, pos: number) => void,
): void {
  const disjointClaims = claimsDisjoint(input.claims);
  const skipped = skippedOn(doc, input.skipped ?? []);
  const uncheckedBlocks = input.uncheckedBlocks ?? new Set<string>();
  const kept = input.kept ?? [];
  const verification = input.verification ?? null;
  const workbook = verification?.workbook ?? input.workbook ?? null;
  const perCellWorkbook = workbook?.typedBlocks !== undefined && workbook.cells !== undefined;
  const resolvedBasis =
    perCellWorkbook && workbook
      ? resolveWorkbookBasis(
          workbookTablesFromDoc(doc, verification, workbook),
          verification?.sheets,
          skipped,
          importedSheetPages(verification?.pages),
        )
      : null;
  const formulaIds = workbook ? new Set(workbook.formulaBlocks) : null;
  const typedIds = workbook?.typedBlocks ? new Set(workbook.typedBlocks) : null;
  const skippedCells = new Set<number>();
  const workbookCells = new Map<
    number,
    { rowLabel: string; colHeading: string; column: number; rowCells: WorkbookRowCell[] }
  >();
  let tableHeadings: string[] = [];
  const walk = (node: ProseMirrorNode, pos: number, blockId: unknown, table: boolean): void => {
    const descend = () => {
      const nextTable = table || node.type.name === "table";
      node.forEach((child, offset) => {
        walk(child, pos + 1 + offset, blockId, nextTable);
      });
    };
    if (UNCOUNTED.has(node.type.name) || hasWaitingProposal(node)) return;
    // An Analysis's own table and its caption are its run's, never sentences to check (#2378).
    if (
      node.type.name === "table" &&
      readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]) &&
      (input.tableKept?.(node) ?? true)
    ) {
      visitTable?.(node, pos);
      return;
    }
    if (workbook) {
      if (node.type.name === "table") {
        const firstRow = node.firstChild;
        tableHeadings = [];
        if (firstRow?.firstChild?.type.name === "tableHeader") {
          firstRow.forEach((headerCell) => {
            const para = headerCell.firstChild;
            tableHeadings.push(para ? cellWords(para) : "");
          });
        }
        descend();
        return;
      }
      if (node.type.name === "tableRow") {
        if (node.firstChild?.type.name === "tableHeader") return;
        let offset = pos + 1;
        const cells = workbookRowCells(node, typedIds, formulaIds).map((cell, index) => {
          const from = offset;
          offset += node.child(index).nodeSize;
          return { ...cell, from, to: offset };
        });
        const rowEnd = pos + node.nodeSize;
        const rowClaims = claimsWithin(input.claims, disjointClaims, pos, rowEnd);
        const texts = cells.map((c) => c.text);
        if (rowClaims.length === 0 && isWorkbookSectionRow(texts)) return;
        if (perCellWorkbook) {
          if (isOnlyWorkedOutRow(cells)) {
            for (const c of cells) {
              if (
                c.isFormula &&
                !rowClaims.some((claim) => claim.from >= c.from && claim.to <= c.to)
              ) {
                skippedCells.add(c.from);
              }
            }
          }
        } else {
          if (typedIds !== null && rowClaims.length === 0 && isOnlyWorkedOutRow(cells)) {
            return;
          }
          const anchorIndex = cells.findIndex((c) => c.text !== "");
          const anchor = anchorIndex >= 0 ? cells[anchorIndex] : undefined;
          const anchorStanding =
            anchor !== undefined &&
            rowClaims.some(
              (claim) =>
                claim.from >= anchor.from && claim.to <= anchor.to && isStandingRowClaim(claim),
            );
          const laterMarked =
            anchorIndex >= 0 &&
            cells
              .slice(anchorIndex + 1)
              .some((c) => rowClaims.some((claim) => claim.from >= c.from && claim.to <= c.to));
          if (anchorStanding && !laterMarked) {
            for (const c of cells.slice(anchorIndex + 1)) skippedCells.add(c.from);
          }
        }
        const rowCells: WorkbookRowCell[] = cells.map(({ text, isFormula, isTyped }) => ({
          text,
          isFormula,
          isTyped,
        }));
        cells.forEach((c, col) => {
          workbookCells.set(c.from, {
            rowLabel: workbookRowLabel(rowCells, col),
            colHeading: tableHeadings[col] ?? "",
            column: col,
            rowCells,
          });
        });
        descend();
        return;
      }
      if (node.type.name === "tableCell" && skippedCells.has(pos)) return;
    }
    if (
      node.type.name === "paragraph" &&
      holdsTableMarker(node) &&
      onlyNamesItsTable(lineText(node))
    )
      return;
    if (node.type.name === CHART_NODE) {
      const chart = readChart(node.attrs);
      if (chartPoints(chart).length === 0 || fromAnalysisOnly(chart)) return;
      const text = chartCheckText(chart);
      const from = pos;
      const to = pos + node.nodeSize;
      const claim = chartClaimAt(input.claims, disjointClaims, from);
      const inUncheckedBlock = inBlocks(doc, pos, node, uncheckedBlocks);
      visit({
        kind: "chart",
        from,
        to,
        text,
        claim,
        citations: [],
        blockId: node.attrs[BLOCK_ID_ATTRIBUTE],
        inTable: false,
        state: checkedSentence({
          text,
          hasFigures: true,
          check: claim?.shown ?? null,
          // As the core reads it: a check's model may find a chart has nothing to check (#3465).
          skipped: skipped.has(sentenceKey(text)),
          kept: keptOn(kept, { from, to, text }),
        }),
        ...(inUncheckedBlock && { inUncheckedBlock: true }),
      });
      return;
    }
    if (!node.isTextblock) {
      descend();
      return;
    }
    if (node.type.name !== "paragraph") return;
    const ownId = node.attrs[BLOCK_ID_ATTRIBUTE];
    if (
      typedIds === null &&
      formulaIds !== null &&
      typeof ownId === "string" &&
      formulaIds.has(ownId) &&
      claimOverlapping(input.claims, disjointClaims, pos, pos + node.nodeSize) === null
    ) {
      return;
    }
    const inUncheckedBlock = inBlocks(doc, pos, node, uncheckedBlocks);
    const value = table && inValueCell(doc, pos);
    const cellInfo = (() => {
      if (!workbook || !table) return undefined;
      const $pos = doc.resolve(pos);
      return $pos.parent.type.name === "tableCell"
        ? workbookCells.get($pos.before($pos.depth))
        : undefined;
    })();
    for (const sentence of sentencesOf(node, perCellWorkbook && cellInfo !== undefined)) {
      const from = pos + sentence.from;
      const to = pos + sentence.to;
      const words = sentence.text;
      const { hasFigures } = sentence;
      const claim = claimOverlapping(input.claims, disjointClaims, from, to);
      if (
        perCellWorkbook &&
        cellInfo &&
        claim === null &&
        !isWorkbookClaimCell(cellInfo.rowCells, cellInfo.column, words, cellInfo.colHeading)
      ) {
        continue;
      }
      const cellClaim = cellInfo
        ? workbookCellClaim(words.trim(), cellInfo.rowLabel, cellInfo.colHeading)
        : undefined;
      const lineBlock = typeof ownId === "string" ? ownId : "";
      const skippedByWorkbook = !workbook
        ? isSkippedLine(skipped, lineBlock, sentence.key) && !(value && hasFigures)
        : cellInfo
          ? perCellWorkbook && resolvedBasis && typeof ownId === "string"
            ? resolvedBasis.isSkipped(ownId, sentence.occurrence, words)
            : cellClaim !== undefined && skipped.has(sentenceKey(cellClaim))
          : isSkippedLine(skipped, lineBlock, sentence.key);
      const state = checkedSentence({
        text: perCellWorkbook && cellClaim !== undefined ? cellClaim : words,
        hasFigures: hasFigures || (perCellWorkbook && cellInfo !== undefined),
        check: claim?.shown ?? null,
        // As the core sends it: a value cell's figure is never left out by another sentence's words.
        skipped: skippedByWorkbook || keptOn(input.omitted ?? [], { from, to, text: words }),
        kept: keptOn(kept, { from, to, text: words }),
      });
      visit({
        from,
        to,
        text: words,
        claim,
        citations: sentence.cited.map((each) => ({ ...each, pos: pos + each.pos })),
        blockId,
        inTable: table,
        state,
        ...(inUncheckedBlock && { inUncheckedBlock: true }),
        ...(skippedByWorkbook && { skippedByCheck: true }),
      });
    }
  };
  doc.forEach((child, offset) => {
    walk(child, offset, child.attrs[BLOCK_ID_ATTRIBUTE], false);
  });
}

export function noteHealth(doc: ProseMirrorNode, input: NoteHealthInput): NoteHealth {
  const health = emptyHealth();
  eachSentence(
    doc,
    input,
    (place) =>
      countSentence(
        health,
        {
          ...place,
          citations: place.citations.map((citation) => ({
            ...citation,
            check: input.citationCheck(citation.attributes, citation.pos),
          })),
        },
        input.unexamined,
        input.unchecked,
      ),
    (table, pos) => {
      const shown = input.tableShown?.(table);
      if (shown) countTable(health, pos, shown);
    },
  );
  health.lookClaims.sort((a, b) => a - b);
  return health;
}

/** What a check found and what is left of a Mind, for the card's one summary line (#1941). */
export interface HealthSummary {
  /** The covered claims a check found supported. */
  supported: number;
  /**
   * What needs a look: the claims, counted once each however many things are wrong with one
   * (D276), and the Citations not found on them, which the reason names separately (#1941).
   */
  look: { claims: number; contradicted: number; unsupported: number; notFound: number };
  /** The claims nothing has checked yet. */
  toCheck: number;
  /** The supported claims that cite nowhere, so they still need a Citation. */
  noCitation: number;
  /** The claims Supported, not yet cited (#3019). */
  notYetCited: number;
}

/**
 * The card's one summary, counted and decided from the same `NoteHealth` its
 * rows show, so the two can never disagree (#1941): "everything checked" only
 * when nothing is left — no sentence that needs a look, none not checked, none
 * Supported, not yet cited, and no file a narrowed check couldn't read (#1915).
 * A supported sentence with no Citation counts as done (#2831). Null while a
 * check runs or a problem shows: the card says that in its place.
 */
export function healthSummary(
  health: NoteHealth,
  { running, problem, unread }: { running: boolean; problem: boolean; unread: number },
): { kind: "all" } | { kind: "left"; summary: HealthSummary } | null {
  if (running || problem || health.checkable === 0 || health.checking.length > 0) return null;
  const summary: HealthSummary = {
    supported: health.supported,
    look: {
      claims: health.lookClaims.length,
      contradicted: health.contradicted.length,
      unsupported: health.unsupported.length,
      notFound: health.lookNotFound.length,
    },
    toCheck: health.toCheck.length,
    noCitation: health.noCitation.length,
    notYetCited: health.notYetCited.length,
  };
  // A supported sentence counts as done: finding a Citation for it is the check's job (#2831).
  const left = summary.look.claims + summary.toCheck + summary.notYetCited;
  if (left > 0) return { kind: "left", summary };
  return unread > 0 ? null : { kind: "all" };
}

/**
 * Every sentence a check reads that no check covers now, where it is and what
 * it cites (#1909); `within` keeps only those a write's Blocks hold.
 */
export function sentencesToCheck(
  state: EditorState,
  skipped: ReadonlySet<string> = new Set(),
  within?: (place: SentencePlace) => boolean,
  omitted: readonly KeptMark[] = [],
): SentencePlace[] {
  const places: SentencePlace[] = [];
  eachSentence(
    state.doc,
    { claims: shownClaims(state), skipped, kept: keptSpans(state), omitted },
    (place) => {
      if (place.state.kind === "to-check" && (!within || within(place))) places.push(place);
    },
  );
  return places;
}

/**
 * The whole sentences a check still has to make in this Note, as ranges to
 * check (#1909); `within` keeps only those a write's Blocks hold.
 */
export function toCheckRanges(
  state: EditorState,
  skipped: ReadonlySet<string> = new Set(),
  within?: (place: SentencePlace) => boolean,
  omitted: readonly KeptMark[] = [],
): { from: number; to: number }[] {
  return sentencesToCheck(state, skipped, within, omitted).map(({ from, to }) => ({ from, to }));
}
