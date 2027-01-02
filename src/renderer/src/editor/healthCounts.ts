/**
 * A Mind's health (#96, #1909): its Citations found and not found, whatever
 * their sentence's verdict, and its claims: those a check covers (unsupported,
 * contradicted, or with a Citation), and those still to check. One rule counts
 * the sentences a check reads (`checkedSentence` in ../../../shared/claimChecks):
 * a claim no check covers now is to check.
 *
 * Its own sentences count: in paragraphs, lists, quotes, Answers and table
 * cells added to it, and in footnotes, not in headings, Questions, code or formulas.
 * Changes still waiting don't count: the words and Citations they would add
 * aren't the Mind's yet.
 */

import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  CHART_NODE,
  type CitationAttributes,
  type CitationCheck,
} from "../../../core/api";
import type { AnalysisTableShown } from "../../../shared/analysisTables";
import { isAppRecordLine } from "../../../shared/appRecordLines";
import { chartCheckText, chartPoints, fromAnalysisOnly, readChart } from "../../../shared/charts";
import {
  type CheckedSentence,
  checkedSentence,
  type KeptMark,
  keptOn,
} from "../../../shared/claimChecks";
import { isDash } from "../../../shared/dashCells";
import { emptyHealth } from "../../../shared/emptyHealth";
import { readTableBinding } from "../../../shared/figureRuns";
import { isLeftOut } from "../../../shared/mailThread";
import { isSkippedLine, sentenceKey } from "../../../shared/mindCheck";
import { countSentence, countTable, type NoteHealth } from "../../../shared/noteHealth";
import { isLabelAlone } from "../../../shared/rowResults";
import { INLINE_NODE, isClaim } from "../../../shared/sentences";
import { ALL_LINES_READS, withRecuts } from "../../../shared/skippedRecuts";
import { leavesCheckShort } from "../../../shared/unreadKinds";
import { unreadPlacesOf } from "../../../shared/unreadPlaces";
import type { Verification, WorkbookCheck } from "../../../shared/verification";
import { changeOf } from "../../../shared/wordChanges";
import { isNotFoundCell, separateWorkbookNotFound } from "../../../shared/workbookNotFound";
import {
  importedSheetPages,
  isOnlyWorkedOutRow,
  isWorkbookClaimCell,
  isWorkbookSectionRow,
  parseWorkbookSkipKey,
  resolveWorkbookBasis,
  type WorkbookRowCell,
  workbookCellClaim,
  workbookRowLabel,
} from "../../../shared/workbookTable";
import { blankAnswersOf } from "./blankAnswers";
import { keptSpans, type ShownClaim, shownClaims } from "./claimChecks";
import { chartClaimAt, claimOverlapping, claimsDisjoint, claimsWithin } from "./claimLookup";
import { footnotePlaces } from "./footnotePlaces";
import type { KeptPlace } from "./keptMarks";
import { lineText, mailThreadOnPage } from "./mailThread";
import { BLOCK_ID_ATTRIBUTE } from "./noteSchema";
import { sentencesOf } from "./paragraphSentences";
import { isSwitchedOff } from "./questionSchema";
import { recutKeysOn, skippedOn } from "./referenceBlocks";
import {
  cellsOfCheckedRow,
  claimInCell,
  holdsStandingResult,
  isStandingRowClaim,
  isTextBox,
  rowLeftOut,
  rowsLeftOutIn,
  tablesIn,
} from "./rowResults";
import { formLabelCells, inValueCell, noFigureCells, rowNameCells } from "./tableGrids";
import { cellText, workbookRowCells, workbookTablesFromDoc } from "./workbookCells";

export { CHECK_ROWS, type CheckRow, checkRows, type NoteHealth } from "../../../shared/noteHealth";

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
  /** Unchanged sentences the app wrote from its own record (AI use statement, #4872). */
  appRecordLines?: ReadonlySet<string>;
  /** The marks the User keeps as their own view, at their places. */
  kept?: readonly KeptPlace[];
  omitted?: readonly KeptMark[];
  /** Whether the Note keeps the run a bound table names; one it lost is counted as a typed table. */
  tableKept?: (table: ProseMirrorNode) => boolean;
  captionTitle?: (attributes: Record<string, unknown>) => string | null;
  /** A verified file's metadata, used for per-cell workbook framing and unified skip keys (#3920). */
  verification?: Verification | null;
  /** A verified workbook's cells when no full `Verification` is supplied (unit tests). */
  workbook?: WorkbookCheck | null;
  /** True for a workbook or CSV file so mostly-uncovered Not-found cells count apart. */
  tabular?: boolean;
  /** Whether heading blocks count as sentences, as a file's check reads them (#3412, #4374). */
  headings?: boolean;
  /** The User asked for the mail thread below their draft to be checked too (`mailThreadChecked`). */
  threadChecked?: boolean;
  wasChecked?: boolean;
  checkReads?: number;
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
  hasFigures?: boolean;
  heading?: boolean;
  noteHeading?: boolean;
  state: CheckedSentence;
  /** The sentence sits in a Block an outside AI wrote or changed since the last whole check (#3862). */
  inUncheckedBlock?: boolean;
  /** The last check left it out, having found nothing to check in it (#4278). */
  skippedByCheck?: boolean;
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

const isGeneratedCaption = (
  paragraph: ProseMirrorNode,
  titleOf: SentenceInput["captionTitle"],
): boolean => {
  let marker: ProseMirrorNode | null = null;
  let other = false;
  paragraph.forEach((child) => {
    if (child.type.name === ANALYSIS_TABLE_NODE && !marker) marker = child;
    else if (!child.isText) other = true;
  });
  if (!marker || other) return false;
  const title = titleOf?.((marker as ProseMirrorNode).attrs);
  return title != null && lineText(paragraph).replaceAll(INLINE_NODE, "").trim() === title.trim();
};

/** Hears each sentence a check reads, a footnote's where its number stands, and each Analysis's table. */
function eachSentence(
  doc: ProseMirrorNode,
  given: SentenceInput,
  hear: (place: SentencePlace) => void,
  hearTable?: (table: ProseMirrorNode, pos: number) => void,
): void {
  const input = { ...given, claims: given.claims.filter((claim) => !claim.footnote) };
  const heard: { at: number; hear(): void }[] = [];
  const switchedOff: { from: number; to: number }[] = [];
  doc.forEach((node, from) => {
    if (isSwitchedOff(node)) switchedOff.push({ from, to: from + node.nodeSize });
  });
  const visit = (place: SentencePlace) => {
    if (
      place.claim === null &&
      switchedOff.some(({ from, to }) => place.from >= from && place.from < to)
    )
      return;
    heard.push({ at: place.from, hear: () => hear(place) });
  };
  const visitTable = (table: ProseMirrorNode, at: number) => {
    heard.push({ at, hear: () => hearTable?.(table, at) });
  };
  const disjointClaims = claimsDisjoint(input.claims);
  const skipped = skippedOn(doc, input.skipped ?? [], (input.checkReads ?? 0) >= ALL_LINES_READS);
  const appRecordLines =
    input.appRecordLines && input.appRecordLines.size > 0
      ? withRecuts(input.appRecordLines, recutKeysOn(doc))
      : undefined;
  const uncheckedBlocks = input.uncheckedBlocks ?? new Set<string>();
  const kept = input.kept ?? [];
  const verification = input.verification ?? null;
  const workbook = verification?.workbook ?? input.workbook ?? null;
  const perCellWorkbook = workbook?.typedBlocks !== undefined && workbook.cells !== undefined;
  const hasWorkbookSkip =
    perCellWorkbook &&
    skipped.size > 0 &&
    [...skipped].some((entry) => parseWorkbookSkipKey(entry) !== null);
  const resolvedBasis =
    hasWorkbookSkip && workbook
      ? resolveWorkbookBasis(
          workbookTablesFromDoc(doc, verification, workbook),
          verification?.sheets,
          skipped,
          importedSheetPages(verification?.pages),
        )
      : null;
  const inNote = verification === null && workbook === null && input.headings !== true;
  const thread = inNote && input.threadChecked !== true ? mailThreadOnPage(doc) : null;
  const formulaIds = workbook ? new Set(workbook.formulaBlocks) : null;
  const typedIds = workbook?.typedBlocks ? new Set(workbook.typedBlocks) : null;
  const skippedCells = new Set<number>();
  const rowStarts = new Set<number>();
  const rowsLeftOut = verification && !workbook ? rowsLeftOutIn(doc, skipped) : null;
  const workbookCells = new Map<
    number,
    { colHeading: string; column: number; rowCells: WorkbookRowCell[] }
  >();
  let tableHeadings: string[] = [];
  let tableAt: { node: ProseMirrorNode; pos: number } | null = null;
  const saysNothing = (cellPos: number | null, words: string, isKept: boolean) => {
    if (tableAt === null || cellPos === null) return false;
    const at = cellPos - tableAt.pos;
    return (
      (perCellWorkbook && isDash(words) && noFigureCells(tableAt.node).has(at)) ||
      ((perCellWorkbook || inNote) && formLabelCells(tableAt.node).has(at)) ||
      (inNote && !isKept && rowNameCells(tableAt.node).has(at))
    );
  };
  const walk = (
    node: ProseMirrorNode,
    pos: number,
    blockId: unknown,
    table: boolean,
    cellPos: number | null,
  ): void => {
    const descend = () => {
      const nextTable = table || node.type.name === "table";
      const nextCellPos = node.type.name === "tableCell" ? pos : cellPos;
      const outer = tableAt;
      if (node.type.name === "table") tableAt = { node, pos };
      node.forEach((child, offset) => {
        walk(child, pos + 1 + offset, blockId, nextTable, nextCellPos);
      });
      tableAt = outer;
    };
    const descendToTables = () => {
      for (const [inner, at] of tablesIn(node, pos)) walk(inner, at, blockId, true, null);
    };
    const isHeading =
      node.type.name === "heading" &&
      (input.headings === true ||
        (inNote && holdsStandingResult(node, pos, input.claims, disjointClaims)));
    if (changeOf(node) !== null) return;
    if (UNCOUNTED.has(node.type.name) && !isHeading) {
      if (node.type.name === "tableHeader") descendToTables();
      return;
    }
    // An Analysis's own table and its caption are its run's, never sentences to check (#2378).
    if (
      node.type.name === "table" &&
      readTableBinding(node.attrs[ANALYSIS_TABLE_ATTRIBUTE]) &&
      (input.tableKept?.(node) ?? true)
    ) {
      visitTable(node, pos);
      return;
    }
    if (workbook) {
      if (node.type.name === "table") {
        const firstRow = node.firstChild;
        tableHeadings = [];
        if (firstRow?.firstChild?.type.name === "tableHeader") {
          firstRow.forEach((headerCell) => {
            tableHeadings.push(cellText(headerCell));
          });
        }
        descend();
        return;
      }
      if (node.type.name === "tableRow") {
        if (node.firstChild?.type.name === "tableHeader") return;
        let offset = pos + 1;
        const cells = workbookRowCells(node, typedIds, formulaIds, workbook?.cells).map(
          (cell, index) => {
            const from = offset;
            offset += node.child(index).nodeSize;
            return { ...cell, from, to: offset };
          },
        );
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
        const rowCells: WorkbookRowCell[] = cells.map(({ text, head, isFormula, isTyped }) => ({
          text,
          head,
          isFormula,
          isTyped,
        }));
        cells.forEach((c, col) => {
          workbookCells.set(c.from, {
            colHeading: tableHeadings[col] ?? "",
            column: col,
            rowCells,
          });
        });
        descend();
        return;
      }
    }
    if (input.headings === true && !workbook && node.type.name === "table" && isTextBox(node)) {
      node.descendants((block, offset, parent) => {
        if (parent?.type.name !== "tableCell")
          return !UNCOUNTED.has(block.type.name) && changeOf(block) === null;
        walk(block, pos + 1 + offset, blockId, false, null);
        return false;
      });
      return;
    }
    if (input.headings === true && !workbook && node.type.name === "tableRow") {
      if (node.firstChild?.type.name === "tableHeader") {
        descendToTables();
        return;
      }
      const cells: { at: number; words: string; claimed: boolean }[] = [];
      node.forEach((cell, offset) => {
        const at = pos + 1 + offset;
        const claimed = claimInCell(cell, at, input.claims, disjointClaims) !== null;
        cells.push({ at, words: cellText(cell), claimed });
      });
      const claimed = cells.some((cell) => cell.claimed);
      const words = cells.map((cell) => cell.words);
      if (
        !claimed &&
        (isWorkbookSectionRow(words) ||
          isLabelAlone(words) ||
          rowsLeftOut?.has(pos) ||
          rowLeftOut(node, skipped))
      ) {
        descendToTables();
        return;
      }
      const first = cells.find((cell) => cell.words !== "");
      for (const cell of cells) if (cell !== first && !cell.claimed) skippedCells.add(cell.at);
      if (first && cells.some((cell) => cell !== first && cell.words !== ""))
        rowStarts.add(first.at);
      descend();
      return;
    }
    if (inNote && node.type.name === "tableRow") {
      for (const cell of cellsOfCheckedRow(node, pos, input, disjointClaims, skipped))
        skippedCells.add(cell);
    }
    if (node.type.name === "tableCell" && skippedCells.has(pos)) {
      descendToTables();
      return;
    }
    if (node.type.name === "paragraph" && isGeneratedCaption(node, input.captionTitle)) return;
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
        hasFigures: true,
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
    if (node.type.name !== "paragraph" && !isHeading) return;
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
    const leftOut = thread?.get(node);
    const cellInfo = workbook && table && cellPos !== null ? workbookCells.get(cellPos) : undefined;
    const place = perCellWorkbook && cellInfo ? "workbookCell" : table ? "tableCell" : "text";
    for (const sentence of sentencesOf(node, place)) {
      const from = pos + sentence.from;
      const to = pos + sentence.to;
      const words = sentence.text;
      const { hasFigures } = sentence;
      const claim = claimOverlapping(input.claims, disjointClaims, from, to);
      if (isHeading && input.headings !== true && claim === null) continue;
      const isKept = keptOn(kept, { from, to, text: words });
      if (claim === null && isLeftOut(leftOut, sentence.from - 1)) continue;
      if (claim === null && saysNothing(cellPos, words, isKept)) continue;
      if (
        perCellWorkbook &&
        cellInfo &&
        claim === null &&
        !isWorkbookClaimCell(cellInfo.rowCells, cellInfo.column, words, cellInfo.colHeading)
      ) {
        continue;
      }
      const lineBlock = typeof ownId === "string" ? ownId : "";
      if (
        claim === null &&
        sentence.cited.length === 0 &&
        isAppRecordLine(appRecordLines, lineBlock, sentence.key)
      ) {
        continue;
      }
      const skippedByWorkbook = !workbook
        ? isSkippedLine(skipped, lineBlock, sentence.key) &&
          !(table && hasFigures && inValueCell(doc, pos))
        : cellInfo
          ? perCellWorkbook
            ? resolvedBasis !== null &&
              typeof ownId === "string" &&
              resolvedBasis.isSkipped(ownId, sentence.occurrence, words)
            : skipped.size > 0 &&
              skipped.has(
                sentenceKey(
                  workbookCellClaim(
                    words.trim(),
                    workbookRowLabel(cellInfo.rowCells, cellInfo.column),
                    cellInfo.colHeading,
                  ),
                ),
              )
          : isSkippedLine(skipped, lineBlock, sentence.key);
      const state = checkedSentence({
        text: words,
        hasFigures: hasFigures || (perCellWorkbook && cellInfo !== undefined),
        check: claim?.shown ?? null,
        // As the core sends it: a value cell's figure is never left out by another sentence's words.
        skipped: skippedByWorkbook || keptOn(input.omitted ?? [], { from, to, text: words }),
        kept: isKept,
        allLines:
          inNote ||
          (input.headings === true && (!table || (cellPos !== null && rowStarts.has(cellPos)))),
      });
      visit({
        from,
        to,
        text: words,
        claim,
        citations: sentence.cited.map((each) => ({ ...each, pos: pos + each.pos })),
        blockId,
        inTable: table,
        hasFigures,
        ...(isHeading && { heading: true }),
        ...(isHeading && inNote && { noteHeading: true }),
        state,
        ...(inUncheckedBlock && { inUncheckedBlock: true }),
        ...(skippedByWorkbook && { skippedByCheck: true }),
      });
    }
  };
  doc.forEach((child, offset) => {
    walk(child, offset, child.attrs[BLOCK_ID_ATTRIBUTE], false, null);
  });
  const noted = given.claims.filter((claim) => claim.footnote);
  footnotePlaces(doc, input, noted, skipped, (pos, node) =>
    inBlocks(doc, pos, node, uncheckedBlocks),
  ).forEach(visit);
  heard.sort((a, b) => a.at - b.at);
  for (const each of heard) each.hear();
}

export function noteHealth(doc: ProseMirrorNode, input: NoteHealthInput): NoteHealth {
  const health = emptyHealth();
  const notFoundAt: number[] = [];
  let substantive = Boolean(
    input.wasChecked ||
      input.verification ||
      input.workbook ||
      input.headings ||
      input.claims.length ||
      input.kept?.length,
  );
  eachSentence(
    doc,
    input,
    (place) => {
      if (isClaim(place.text) || place.hasFigures || place.citations.length || place.claim)
        substantive = true;
      const counted = {
        ...place,
        citations: place.citations.map((citation) => ({
          ...citation,
          check: input.citationCheck(citation.attributes, citation.pos),
        })),
      };
      countSentence(health, counted, input.unexamined, input.unchecked);
      if (isNotFoundCell(counted)) notFoundAt.push(place.from);
    },
    (table, pos) => {
      const shown = input.tableShown?.(table);
      if (shown) {
        substantive = true;
        countTable(health, pos, shown);
      }
    },
  );
  if (!substantive) {
    const quiet = emptyHealth();
    quiet.unreadPlaces = unreadPlacesOf(doc);
    quiet.blankAnswers = blankAnswersOf(doc);
    return quiet;
  }
  separateWorkbookNotFound(
    health,
    notFoundAt,
    Boolean(input.verification?.workbook || input.workbook || input.tabular),
  );
  health.lookClaims.sort((a, b) => a - b);
  health.unreadPlaces = unreadPlacesOf(doc);
  health.blankAnswers = blankAnswersOf(doc);
  return health;
}

/** What a check found and what is left of a Mind, for the card's one summary line (#1941). */
export interface HealthSummary {
  /** The covered claims a check found supported. */
  supported: number;
  /**
   * What needs a look: the claims, counted once each however many things are wrong with one,
   * and the Citations not found on them, which the reason names separately (#1941).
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
  return unread > 0 || health.unreadPlaces?.some(leavesCheckShort) ? null : { kind: "all" };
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
  threadChecked = false,
  captionTitle?: SentenceInput["captionTitle"],
  checkReads?: number,
): SentencePlace[] {
  const places: SentencePlace[] = [];
  eachSentence(
    state.doc,
    {
      claims: shownClaims(state),
      skipped,
      kept: keptSpans(state),
      omitted,
      threadChecked,
      captionTitle,
      checkReads,
    },
    (place) => {
      if (place.state.kind === "to-check" && (!within || within(place))) places.push(place);
    },
  );
  return places;
}
