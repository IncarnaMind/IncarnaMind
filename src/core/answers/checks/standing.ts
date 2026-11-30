/**
 * Whether a Note's stored results still stand, for whoever reads them (#3412): what a line is
 * judged with, and the one reading the core gives a stored result, as `claimCheckShown` shows it.
 * Carrying a result to a file's next version, the counts an outside agent is told, a record of the
 * Note's checks and Check this Note's choice of what to check again all read results through it.
 */
import { createHash } from "node:crypto";
import * as Y from "yjs";
import {
  type ClaimCheckShown,
  claimCheckShown,
  type NoteFooting,
} from "../../../shared/claimChecks";
import { mindCheckOf } from "../../../shared/mindCheck";
import { isVerifiedBlock, readVerification, type Verification } from "../../../shared/verification";
import {
  importedSheetPages,
  type ResolvedWorkbookBasis,
  resolveWorkbookBasis,
  type WorkbookCellInput,
  type WorkbookRowInput,
  type WorkbookTableInput,
  workbookCellRowNumber,
  workbookCellSpans,
  workbookItemKey,
} from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  type JudgedWith,
  MIND_SETTINGS_FIELD,
  type SearchScope,
} from "../../api";
import type { RecordCitePlace } from "../../recordCites/referents";
import {
  framesAbove,
  type SectionsRead,
  sentenceContext,
  type TableLayout,
} from "./figureOccurrences";
import {
  checkText,
  everySentence,
  figuresNow,
  markedSentences,
  noteTextOf,
  noteTextOfMarked,
  recordCiteNote,
  type SelectedSentence,
  wordsOf,
} from "./sentences";
import { createTableCache, type TableCache, tableClaim, type WorkbookCells } from "./verifyTables";

// A total's footing is worked out, never a model's check of it: what a run sends reads each total's
// own check alone, so one that couldn't be made is sent whether a cell out in another check holds
// it at Checking or its cells don't add up (#2998). A reading that shows footings gives its own.
const NO_FOOTING: NoteFooting = new Map();

/**
 * Whether a verified file uses per-cell workbook checks (#3920): strictly gated on `workbook.cells`
 * being recorded at import time, so pre-#3920 workbook Notes keep their row-anchored items untouched.
 */
export const isPerCellWorkbook = (verification: Verification | null): boolean =>
  verification?.workbook?.typedBlocks !== undefined && verification.workbook.cells !== undefined;

export function workbookCellsOf(
  verification: Verification | null,
  tableCache?: TableCache,
): WorkbookCells | undefined {
  const workbook = verification?.workbook;
  if (!workbook) return undefined;
  const cached = tableCache?.workbooks.get(workbook);
  if (cached) return cached;
  const built: WorkbookCells = {
    formulas: new Set(workbook.formulaBlocks),
    typed: workbook.typedBlocks ? new Set(workbook.typedBlocks) : null,
    ...(workbook.cells && { cells: workbook.cells }),
  };
  tableCache?.workbooks.set(workbook, built);
  return built;
}

function rootFragment(element: Y.XmlElement): Y.XmlFragment | null {
  let at: unknown = element.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  return at instanceof Y.XmlFragment ? at : null;
}

const ROW_LINE = /^Row (\d+): /;
const OMITTED_ROWS_FOOTER = /^… \(\d+ more rows omitted\)$/;

/**
 * Extracts every table in `blocks` into the shared pure `WorkbookTableInput[]` shape so core and
 * renderer compute bit-identical per-cell bases and skip keys (#3920).
 */
export function workbookTablesFromBlocks(
  blocks: Y.XmlFragment,
  verification: Verification,
): WorkbookTableInput[] {
  const workbook = workbookCellsOf(verification);
  const cellsMap = verification.workbook?.cells;
  const tables: WorkbookTableInput[] = [];
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName !== "table") continue;
    const before = child.prevSibling;
    const caption =
      before instanceof Y.XmlElement && before.nodeName !== "table" ? wordsOf(before).trim() : "";
    const rowEls = child
      .toArray()
      .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
    const first = rowEls[0];
    const firstCell = first?.toArray()[0];
    const headed = firstCell instanceof Y.XmlElement && firstCell.nodeName === "tableHeader";
    const headings =
      headed && first
        ? first.toArray().map((cell) => {
            const para = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
            return para instanceof Y.XmlElement ? wordsOf(para).trim() : "";
          })
        : [];
    const rows: WorkbookRowInput[] = [];
    for (const rowEl of rowEls) {
      if (rowEl.nodeName !== "tableRow") continue;
      let isHeader = false;
      let sheetPage: number | null = null;
      let excelRow: number | null = null;
      const cells: WorkbookCellInput[] = [];
      for (const cellEl of rowEl.toArray()) {
        if (cellEl instanceof Y.XmlElement && cellEl.nodeName === "tableHeader") isHeader = true;
        const para = cellEl instanceof Y.XmlElement ? cellEl.toArray()[0] : null;
        const rawId = para instanceof Y.XmlElement ? para.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
        const blockId = typeof rawId === "string" ? rawId : "";
        if (blockId !== "") {
          if (sheetPage === null) {
            const page = verification.pages[blockId];
            if (page !== undefined) sheetPage = page;
          }
          if (excelRow === null) {
            const ref = cellsMap?.[blockId];
            if (ref) excelRow = workbookCellRowNumber(ref);
          }
        }
        const rawText = para instanceof Y.XmlElement ? wordsOf(para) : "";
        const text = rawText.trim();
        const isFormula = blockId !== "" && workbook?.formulas.has(blockId) === true;
        const isTyped = blockId !== "" && workbook?.typed?.has(blockId) === true;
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
      }
      rows.push({ excelRow, sheetPage, isHeader, cells });
    }
    tables.push({ caption, headings, rows });
  }
  return tables;
}

/**
 * Resolves the unified per-cell workbook basis and active skips for `blocks` using the shared
 * file-alone single-pass resolver (#3920).
 */
export function resolveWorkbookBasisFromBlocks(
  blocks: Y.XmlFragment,
  verification: Verification,
  skipped?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return resolveWorkbookBasis(
    workbookTablesFromBlocks(blocks, verification),
    verification.sheets,
    skipped ?? skippedIn(blocks),
    importedSheetPages(verification.pages),
  );
}

/**
 * Each sheet's text patched with the live table rows currently in `blocks`, preserving cover or
 * notes sheets, sheet headers and omitted-row footers, including inserted TipTap rows and
 * dropping deleted imported rows (#3920).
 */
export function liveSheetText(
  blocks: Y.XmlFragment,
  verification: Verification,
): Record<string, string> | undefined {
  const stored = verification.sheets;
  if (!stored) return undefined;
  const cellsMap = verification.workbook?.cells;
  if (!cellsMap) return { ...stored };
  interface LivePageRows {
    byExcelRow: Map<number, string | null>;
    leadingInserted: string[];
    insertedAfter: Map<number, string[]>;
  }
  const byPage = new Map<string, LivePageRows>();
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName !== "table") continue;
    let tablePage: number | undefined;
    const tableRows: { excelRow: number | null; liveLine: string | null }[] = [];
    for (const row of child.toArray()) {
      if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
      let excelRow: number | null = null;
      const texts: string[] = [];
      for (const cell of row.toArray()) {
        const para = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
        const id = para instanceof Y.XmlElement ? para.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
        if (typeof id === "string") {
          if (tablePage === undefined) tablePage = verification.pages[id];
          if (excelRow === null) {
            const ref = cellsMap[id];
            if (ref) excelRow = workbookCellRowNumber(ref);
          }
        }
        texts.push(para instanceof Y.XmlElement ? wordsOf(para).trim() : "");
      }
      while (texts.length > 0 && texts.at(-1) === "") texts.pop();
      const liveLine =
        texts.length === 0
          ? null
          : excelRow !== null
            ? `Row ${excelRow}: ${texts.join(" | ")}`
            : texts.join(" | ");
      tableRows.push({ excelRow, liveLine });
    }
    if (tablePage === undefined) {
      const before = child.prevSibling;
      const beforeId =
        before instanceof Y.XmlElement ? before.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
      if (typeof beforeId === "string") tablePage = verification.pages[beforeId];
    }
    if (tablePage === undefined) continue;
    const key = String(tablePage);
    let pageRows = byPage.get(key);
    if (!pageRows) {
      pageRows = {
        byExcelRow: new Map(),
        leadingInserted: [],
        insertedAfter: new Map(),
      };
      byPage.set(key, pageRows);
    }
    let lastExcelRow: number | null = null;
    for (const row of tableRows) {
      if (row.excelRow !== null) {
        pageRows.byExcelRow.set(row.excelRow, row.liveLine);
        lastExcelRow = row.excelRow;
      } else if (row.liveLine !== null) {
        if (lastExcelRow === null) {
          pageRows.leadingInserted.push(row.liveLine);
        } else {
          const list = pageRows.insertedAfter.get(lastExcelRow);
          if (list) list.push(row.liveLine);
          else pageRows.insertedAfter.set(lastExcelRow, [row.liveLine]);
        }
      }
    }
  }
  const imported = importedSheetPages(verification.pages);
  const result: Record<string, string> = {};
  for (const [page, text] of Object.entries(stored)) {
    const pageRows = byPage.get(page);
    if (!pageRows) {
      if (!imported?.has(page)) result[page] = text;
      continue;
    }
    const lines: string[] = [];
    const emittedAfter = new Set<number>();
    let emittedLeading = false;
    let skipContinuation = false;
    const flushRemainingInserted = () => {
      if (!emittedLeading) {
        emittedLeading = true;
        lines.push(...pageRows.leadingInserted);
      }
      for (const [anchor, inserted] of pageRows.insertedAfter) {
        if (!emittedAfter.has(anchor)) {
          emittedAfter.add(anchor);
          lines.push(...inserted);
        }
      }
    };
    for (const line of text.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        if (!emittedLeading) {
          emittedLeading = true;
          lines.push(...pageRows.leadingInserted);
        }
        const rowNum = Number(match[1]);
        if (pageRows.byExcelRow.has(rowNum)) {
          const replacement = pageRows.byExcelRow.get(rowNum);
          if (replacement !== null && replacement !== undefined) lines.push(replacement);
          const inserted = pageRows.insertedAfter.get(rowNum);
          if (inserted) {
            lines.push(...inserted);
            emittedAfter.add(rowNum);
          }
        }
        skipContinuation = true;
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line)) {
          flushRemainingInserted();
          skipContinuation = false;
          lines.push(line);
        } else if (line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        if (OMITTED_ROWS_FOOTER.test(line)) flushRemainingInserted();
        lines.push(line);
        if (line.startsWith('Sheet "') && !emittedLeading) {
          emittedLeading = true;
          lines.push(...pageRows.leadingInserted);
        }
      }
    }
    flushRemainingInserted();
    result[page] = lines.join("\n");
  }
  return result;
}

/** The slide a deck's line is on, as the file holds it (#3455); null for a line of no slide. */
export function slideOf(
  sentence: SelectedSentence,
  verification: Verification | null,
): number | null {
  const page = verification?.pages[sentence.blockId];
  return page !== undefined && verification?.slides?.[String(page)] !== undefined ? page : null;
}

/**
 * What a deck's line is checked with, by the file's check and the Note's own alike (#3455): its
 * claim, a table row whole with its headings, read with its slide as the file holds it, which
 * says what a number in a box of its own is, in place of the lines above it in the Note; undefined
 * for a line of no slide.
 */
export function deckSaidOf(
  sentence: SelectedSentence,
  verification: Verification | null,
  tableCache?: TableCache,
): (ReturnType<typeof checkText> & { onSlide: number }) | undefined {
  const slide = slideOf(sentence, verification);
  const held = slide === null ? undefined : verification?.slides?.[String(slide)];
  if (slide === null || held === undefined) return undefined;
  const row = tableClaim(sentence, workbookCellsOf(verification, tableCache), tableCache);
  const said = row === null || row === "not-a-claim" ? checkText(sentence) : row;
  return { ...said, context: held, onSlide: slide };
}

/** The sheet a workbook's row is on, as the file holds it (#3506); null for a line of no sheet. */
export function sheetOf(
  sentence: SelectedSentence,
  verification: Verification | null,
): number | null {
  const page = verification?.pages[sentence.blockId];
  return page !== undefined && verification?.sheets?.[String(page)] !== undefined ? page : null;
}

/**
 * What a workbook's row is checked with, by the file's check and the Note's own alike (#3506):
 * its table-row claim read with its sheet as the file holds it, so its section headings, notes
 * and units go with it; undefined for a line of no sheet or an ineligible cell.
 */
export function sheetSaidOf(
  sentence: SelectedSentence,
  verification: Verification | null,
  liveSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): (ReturnType<typeof checkText> & { onSheet: number }) | undefined {
  const sheet = sheetOf(sentence, verification);
  if (sheet === null) return undefined;
  const resolvedSheets =
    liveSheets ??
    (verification
      ? (() => {
          const blocks = rootFragment(sentence.element);
          return blocks ? liveSheetText(blocks, verification) : verification.sheets;
        })()
      : undefined);
  const held = resolvedSheets?.[String(sheet)];
  if (held === undefined) return undefined;
  const row = tableClaim(sentence, workbookCellsOf(verification, tableCache), tableCache);
  if (row === "not-a-claim") return undefined;
  const said = row ?? checkText(sentence);
  const context = said.context ? `${said.context}\n\n${held}` : held;
  return { ...said, context, onSheet: sheet };
}

/** A line as a file's check reads it: a table row whole with its headings, else the sentence. */
export function claimOf(
  sentence: SelectedSentence,
  verification: Verification | null,
  liveSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): (ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number }) | undefined {
  const row = tableClaim(sentence, workbookCellsOf(verification, tableCache), tableCache);
  if (row === "not-a-claim") return undefined;
  return (
    deckSaidOf(sentence, verification, tableCache) ??
    sheetSaidOf(sentence, verification, liveSheets, tableCache) ??
    row ??
    checkText(sentence)
  );
}

/**
 * What a line's check is given: its claim, and what it is read with: a deck's line its slide
 * (`deckSaidOf`), a workbook's row its sheet (`sheetSaidOf`), a table row whole, else the
 * sentence with what stands above it.
 */
export const saidOf = (
  sentence: SelectedSentence,
  verification: Verification | null,
  liveSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number } =>
  deckSaidOf(sentence, verification, tableCache) ??
  sheetSaidOf(sentence, verification, liveSheets, tableCache) ??
  claimOf(sentence, verification, liveSheets, tableCache) ?? {
    claim: sentence.text,
    context: sentence.context,
  };

/**
 * What a line's result stands on, of what its check is given (`saidOf`): the claim and what frames
 * its line by the Note's own structure (#3455). A deck's line: its slide. A per-cell workbook cell:
 * its unified cell, neighbour and sheet framing basis (#3920). A legacy workbook row: its sheet.
 * Else: what its paragraph says before it, its table's caption/section, and `framesAbove`.
 */
export function standsOn(
  sentence: SelectedSentence,
  verification: Verification | null,
  skipped?: ReadonlySet<string>,
  resolvedBasis?: ResolvedWorkbookBasis,
  tableCache?: TableCache,
): { claim: string; context: string } {
  if (verification && isPerCellWorkbook(verification)) {
    const basis =
      resolvedBasis ??
      (() => {
        const blocks = rootFragment(sentence.element);
        return blocks ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped) : undefined;
      })();
    const item = basis?.items.get(
      workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text),
    );
    if (item) return { claim: item.claim, context: item.context };
  }
  const workbook = workbookCellsOf(verification, tableCache);
  const row = tableClaim(sentence, workbook, tableCache);
  const said = saidOf(sentence, verification, undefined, tableCache);
  if (said.onSlide !== undefined || said.onSheet !== undefined) return said;
  const table =
    row !== null && row !== "not-a-claim" && row.context !== row.claim ? [row.context] : [];
  return {
    claim: said.claim,
    context: [
      wordsOf(sentence.element, 0, sentence.from).trim(),
      ...table,
      ...framesAbove(sentence.element),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

/** The fingerprint of what a result stands on (`standsOn`, `ClaimCheckBasis.judgedWith`). */
export const fingerprintOf = ({ claim, context }: { claim: string; context: string }): string =>
  createHash("sha256").update(`${claim}\n\n${context}`).digest("base64url").slice(0, 22);

/**
 * Whether the Note's title, as the sidebar and its tab name it, frames its sentences (#3986). Not
 * yet: renaming a Note asks for no new check of them, while a "# Title" heading in its text frames
 * the sentences under it as any heading does. Every check and every reading passes the title, so
 * counting it is this one line; its tests are written for either.
 */
export const TITLE_FRAMES = false;

/** What one reading of a Note keeps while it works out its sentences' framings. */
interface FramingRead {
  layouts: Map<Y.XmlElement, TableLayout>;
  sections: SectionsRead;
  digests: Map<string, string>;
}

/**
 * What frames a sentence of `element` in its Note beyond its own words (`sentenceContext`), as a
 * result records it (`JudgedWith.framing`, #3986): the headings it is under, the lines that lead
 * into it, a table's caption, header row, its row and its column. A sentence nothing frames has
 * one too, so a heading put above it later reads otherwise.
 */
function framingOf(element: Y.XmlElement, read: FramingRead, title: string): string {
  const {
    frame = {},
    row = "",
    column = "",
  } = sentenceContext(element, read.layouts, true, "", read.sections);
  const context = JSON.stringify([
    TITLE_FRAMES ? title.trim() : "",
    frame.heading ?? "",
    frame.above ?? "",
    frame.table ?? "",
    frame.headers ?? "",
    frame.rowLine ?? "",
    row,
    column,
  ]).normalize("NFC");
  let digest = read.digests.get(context);
  if (digest === undefined) {
    digest = fingerprintOf({ claim: "framing:v1", context });
    read.digests.set(context, digest);
  }
  return digest;
}

/**
 * `framingOf` for the sentences of one Note as it is now. The figure schedule reads every
 * sentence's at each change (#3986): what stands above a list is read once for its items.
 */
export function framingReader(title: string): (element: Y.XmlElement) => string {
  const read: FramingRead = { layouts: new Map(), sections: new Map(), digests: new Map() };
  const known = new Map<Y.XmlElement, string>();
  return (element) => {
    let framing = known.get(element);
    if (framing === undefined) {
      framing = framingOf(element, read, title);
      known.set(element, framing);
    }
    return framing;
  };
}

/** A letter or digit: a line with none states nothing to sort. */
const WORDS = /[\p{L}\p{N}]/u;

/**
 * The lines a file's check sorts into claims, in the Note's order, each with the claim it is judged
 * as: a table row whole with its headings (or per cell for a #3920 workbook), else the sentence.
 */
export function fileCheckLines(
  blocks: Y.XmlFragment,
  verification: Verification,
  tableCache: TableCache = createTableCache(),
): (SelectedSentence & { said: string })[] {
  const doc = blocks.doc;
  if (!doc) return [];
  const workbook = workbookCellsOf(verification, tableCache);
  return everySentence(blocks, { headings: true }).flatMap((sentence) => {
    if (!isVerifiedBlock(doc, verification, sentence.blockId)) return [];
    const row = tableClaim(sentence, workbook, tableCache);
    if (row === "not-a-claim") return [];
    const said = (row ?? checkText(sentence)).claim;
    // The model decides which lines state a claim, a short one with a figure too (#3412).
    return WORDS.test(said) ? [{ ...sentence, said }] : [];
  });
}

/** The fingerprint of what a line's result stands on (`ClaimCheckBasis.judgedWith`). */
export function judgedWithOf(
  sentence: SelectedSentence,
  verification: Verification | null,
  skipped?: ReadonlySet<string>,
  resolvedBasis?: ResolvedWorkbookBasis,
  tableCache?: TableCache,
): string {
  if (verification && isPerCellWorkbook(verification)) {
    const basis =
      resolvedBasis ??
      (() => {
        const blocks = rootFragment(sentence.element);
        return blocks ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped) : undefined;
      })();
    const item = basis?.items.get(
      workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text),
    );
    if (item) return item.basisHash;
  }
  return fingerprintOf(standsOn(sentence, verification, skipped, resolvedBasis, tableCache));
}

const verificationIn = (blocks: Y.XmlFragment): Verification | null =>
  blocks.doc ? (readVerification(blocks.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) ?? null) : null;

const skippedIn = (blocks: Y.XmlFragment): ReadonlySet<string> =>
  new Set((blocks.doc ? mindCheckOf(blocks.doc)?.skipped : undefined) ?? []);

/**
 * What each result in `blocks` that keeps what it was judged with would be judged with now, by
 * the result's id, of each kind it recorded: the one source of it, for the core's readings and the
 * window's (#3455, #3986). `title`: the Note's (`TITLE_FRAMES`).
 */
export function judgedNow(
  blocks: Y.XmlFragment,
  title: string,
  skippedOverride?: ReadonlySet<string>,
): Map<string, JudgedWith> {
  const judged = new Map<string, JudgedWith>();
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return judged;
  const framing = framingReader(title);
  let fileOf: ((mark: (typeof marks)[number]) => string | undefined) | undefined;
  const fileReader = () => {
    const verification = verificationIn(blocks);
    const skipped = skippedOverride ?? skippedIn(blocks);
    const tableCache = createTableCache();
    const resolvedBasis =
      verification && isPerCellWorkbook(verification)
        ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped)
        : undefined;
    const sentencesByElement = new Map<Y.XmlElement, SelectedSentence[]>();
    for (const sentence of everySentence(blocks, { headings: true })) {
      const list = sentencesByElement.get(sentence.element);
      if (list) list.push(sentence);
      else sentencesByElement.set(sentence.element, [sentence]);
    }
    return ({ element, from, to }: (typeof marks)[number]) => {
      const sentence = sentencesByElement
        .get(element)
        ?.find((each) => each.from < to && each.to > from);
      return sentence
        ? judgedWithOf(sentence, verification, skipped, resolvedBasis, tableCache)
        : undefined;
    };
  };
  for (const mark of marks) {
    const { check } = mark;
    if (judged.has(check.id) || !check.judgedWith) continue;
    const now: JudgedWith = {};
    if (check.judgedWith.file !== undefined) {
      fileOf ??= fileReader();
      const file = fileOf(mark);
      if (file !== undefined) now.file = file;
    }
    if (check.judgedWith.framing !== undefined) now.framing = framing(mark.element);
    if (now.file !== undefined || now.framing !== undefined) judged.set(check.id, now);
  }
  return judged;
}

/** Whoever reads a Note's results, and the Note's Documents and settings as they are now. */
export interface Reader {
  /** Each live Document's current version, by id; null while they aren't known. */
  versions: ReadonlyMap<string, string> | null;
  folderId: string | null;
  scope: SearchScope | null;
  /** The Documents the reader reaches: an outside agent's; null for the User, who reaches all. */
  reach: ReadonlySet<string> | null;
  footing?: NoteFooting;
  /** The Note's title now, which frames its sentences only once `TITLE_FRAMES` says it does. */
  title: string;
}

/** A stored result's place, as `checkedSentences` gives one. */
interface MarkedPlace {
  sentence: string;
  citations: SelectedSentence["citations"];
  noteText?: string;
  place?: RecordCitePlace;
}

/** How each stored result in `blocks` shows for `reader` now. */
export function readingOf(
  blocks: Y.XmlFragment,
  reader: Reader,
  skippedOverride?: ReadonlySet<string>,
) {
  const { figureContexts } = figuresNow(blocks);
  const note = recordCiteNote(blocks);
  const verification = verificationIn(blocks);
  const skipped = skippedOverride ?? skippedIn(blocks);
  const tableCache = createTableCache();
  let resolvedBasis: ResolvedWorkbookBasis | undefined;
  let basisLoaded = false;
  const basis = () => {
    if (!basisLoaded) {
      basisLoaded = true;
      resolvedBasis =
        verification && isPerCellWorkbook(verification)
          ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped)
          : undefined;
    }
    return resolvedBasis;
  };
  let judged: Map<string, JudgedWith> | undefined;
  const framing = framingReader(reader.title);
  const now = {
    footing: reader.footing ?? NO_FOOTING,
    versions: reader.versions,
    folderId: reader.folderId,
    scope: reader.scope,
    figureContexts,
    reach: reader.reach,
  };
  return {
    /** A sentence's result, read with the sentence as the Note holds it now. */
    ofSentence: (sentence: SelectedSentence, check: ClaimCheckAttributes): ClaimCheckShown =>
      claimCheckShown(check, {
        ...now,
        text: sentence.text,
        citations: sentence.citations,
        note: note({ blockId: sentence.blockId, from: sentence.from }),
        noteText: () => noteTextOf(sentence),
        judgedWith: () => ({
          ...(check.judgedWith?.file !== undefined && {
            file: judgedWithOf(sentence, verification, skipped, basis(), tableCache),
          }),
          ...(check.judgedWith?.framing !== undefined && { framing: framing(sentence.element) }),
        }),
      }),
    /** A result at its mark, read with the sentences its mark is in. */
    ofMarked: (marked: MarkedPlace, check: ClaimCheckAttributes): ClaimCheckShown =>
      claimCheckShown(check, {
        ...now,
        text: marked.sentence,
        citations: marked.citations,
        note: note(marked.place),
        ...noteTextOfMarked(marked),
        judgedWith: () => {
          judged ??= judgedNow(blocks, reader.title, skipped);
          return judged.get(check.id) ?? null;
        },
      }),
  };
}
