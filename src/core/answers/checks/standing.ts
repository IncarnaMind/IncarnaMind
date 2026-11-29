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
import { workbookCellRowNumber } from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  MIND_SETTINGS_FIELD,
  type SearchScope,
} from "../../api";
import type { RecordCitePlace } from "../../recordCites/referents";
import { framesAbove } from "./figureOccurrences";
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
import {
  createTableCache,
  legacyWorkbookRowClaim,
  type TableCache,
  tableClaim,
  type WorkbookCells,
  workbookRowNeighbours,
} from "./verifyTables";

// A total's footing is worked out, never a model's check of it: what a run sends reads each total's
// own check alone, so one that couldn't be made is sent whether a cell out in another check holds
// it at Checking or its cells don't add up (#2998). A reading that shows footings gives its own.
const NO_FOOTING: NoteFooting = new Map();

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

function patchSheets(
  blocks: Y.XmlFragment,
  verification: Verification,
  mode: "all" | "framing",
): Record<string, string> | undefined {
  const stored = verification.sheets;
  if (!stored) return undefined;
  const cellsMap = verification.workbook?.cells;
  if (!cellsMap) return { ...stored };
  const workbook = workbookCellsOf(verification);
  const byPage = new Map<string, Map<number, string | null>>();
  for (const child of blocks.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName !== "table") continue;
    for (const row of child.toArray()) {
      if (!(row instanceof Y.XmlElement) || row.nodeName !== "tableRow") continue;
      let page: number | undefined;
      let excelRow: number | null = null;
      let hasTyped = false;
      let hasFormula = false;
      let isHeader = false;
      const texts: string[] = [];
      for (const cell of row.toArray()) {
        if (cell instanceof Y.XmlElement && cell.nodeName === "tableHeader") isHeader = true;
        const para = cell instanceof Y.XmlElement ? cell.toArray()[0] : null;
        const id = para instanceof Y.XmlElement ? para.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
        if (typeof id === "string") {
          if (page === undefined) page = verification.pages[id];
          if (excelRow === null) {
            const ref = cellsMap[id];
            if (ref) excelRow = workbookCellRowNumber(ref);
          }
          if (workbook?.typed?.has(id)) hasTyped = true;
          if (workbook?.formulas.has(id)) hasFormula = true;
        }
        texts.push(para instanceof Y.XmlElement ? wordsOf(para).trim() : "");
      }
      if (page === undefined || excelRow === null) continue;
      const key = String(page);
      const updates = byPage.get(key) ?? new Map<number, string | null>();
      const nonEmpty = texts.filter((each) => each !== "").length;
      if (mode === "framing" && !isHeader && (hasTyped || hasFormula || nonEmpty > 1)) {
        updates.set(excelRow, null);
        byPage.set(key, updates);
        continue;
      }
      while (texts.length > 0 && texts.at(-1) === "") texts.pop();
      updates.set(excelRow, texts.length > 0 ? `Row ${excelRow}: ${texts.join(" | ")}` : null);
      byPage.set(key, updates);
    }
  }
  const result: Record<string, string> = {};
  for (const [page, text] of Object.entries(stored)) {
    const updates = byPage.get(page);
    if (!updates || updates.size === 0) {
      result[page] = text;
      continue;
    }
    const lines: string[] = [];
    let skipContinuation = false;
    for (const line of text.split("\n")) {
      const match = ROW_LINE.exec(line);
      if (match?.[1]) {
        const rowNum = Number(match[1]);
        if (updates.has(rowNum)) {
          const replacement = updates.get(rowNum);
          if (replacement !== null && replacement !== undefined) lines.push(replacement);
          skipContinuation = true;
        } else {
          lines.push(line);
          skipContinuation = false;
        }
      } else if (skipContinuation) {
        if (OMITTED_ROWS_FOOTER.test(line) || line.startsWith('Sheet "')) {
          skipContinuation = false;
          lines.push(line);
        }
      } else {
        lines.push(line);
      }
    }
    result[page] = lines.join("\n");
  }
  return result;
}

/**
 * Each sheet's text patched with the live table rows currently in `blocks`, preserving cover or
 * notes sheets, sheet headers, pre-table unit lines and omitted-row footers (#3920).
 */
export function liveSheetText(
  blocks: Y.XmlFragment,
  verification: Verification,
): Record<string, string> | undefined {
  return patchSheets(blocks, verification, "all");
}

/**
 * Each sheet's framing text (headers, single-cell banners/unit lines, cover sheets and footers,
 * without static data rows), computed once per check or reading pass for O(N) standing (#3920).
 */
export function framingSheetText(
  blocks: Y.XmlFragment,
  verification: Verification,
): Record<string, string> | undefined {
  return patchSheets(blocks, verification, "framing");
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
): (ReturnType<typeof checkText> & { onSlide: number }) | undefined {
  const slide = slideOf(sentence, verification);
  const held = slide === null ? undefined : verification?.slides?.[String(slide)];
  if (slide === null || held === undefined) return undefined;
  const row = tableClaim(sentence, workbookCellsOf(verification));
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
 * and units go with it; undefined for a line of no sheet or a formula-only row.
 */
export function sheetSaidOf(
  sentence: SelectedSentence,
  verification: Verification | null,
): (ReturnType<typeof checkText> & { onSheet: number }) | undefined {
  const sheet = sheetOf(sentence, verification);
  const blocks = verification ? rootFragment(sentence.element) : null;
  const liveSheets = blocks && verification ? liveSheetText(blocks, verification) : undefined;
  const held = sheet === null ? undefined : (liveSheets ?? verification?.sheets)?.[String(sheet)];
  if (sheet === null || held === undefined) return undefined;
  const row = tableClaim(sentence, workbookCellsOf(verification));
  if (row === "not-a-claim") return undefined;
  const said = row ?? checkText(sentence);
  const context = said.context ? `${said.context}\n\n${held}` : held;
  return { ...said, context, onSheet: sheet };
}

/** A line as a file's check reads it: a table row whole with its headings, else the sentence. */
export function claimOf(
  sentence: SelectedSentence,
  verification: Verification | null,
): (ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number }) | undefined {
  const row = tableClaim(sentence, workbookCellsOf(verification));
  if (row === "not-a-claim") return undefined;
  return (
    deckSaidOf(sentence, verification) ??
    sheetSaidOf(sentence, verification) ??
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
): ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number } =>
  deckSaidOf(sentence, verification) ??
  sheetSaidOf(sentence, verification) ??
  claimOf(sentence, verification) ?? { claim: sentence.text, context: sentence.context };

/**
 * What a line's result stands on, of what its check is given (`saidOf`): the claim and what frames
 * its line by the Note's own structure (#3455). A deck's line: its slide. A workbook's row: its
 * sheet. Else: what its paragraph says before it, where "it" and "this" point; for a table row,
 * its table's caption and section label; and what the Note's structure puts above it (`framesAbove`).
 * A line of its own section, or of a sibling section, is sent only for what the claim's words refer
 * to: were it in, editing one claim would put every finding after it behind Needs re-check. A frame
 * only its meaning shows ("The figures below are in thousands." among a section's lines) is left out
 * with them.
 */
export function standsOn(
  sentence: SelectedSentence,
  verification: Verification | null,
  skipped?: ReadonlySet<string>,
  framingSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): { claim: string; context: string } {
  const workbook = workbookCellsOf(verification, tableCache);
  const row = tableClaim(sentence, workbook, tableCache);
  // Per-cell workbook marks stand on their cell address, claim, table frame, qualifying live
  // row neighbours and sheet framing — keeping numeric siblings independent while invalidating
  // when row qualifiers, units, skipped labels or banners change (#3920).
  if (row !== null && row !== "not-a-claim" && row.frame !== undefined && workbook) {
    const resolvedSkipped =
      skipped ??
      new Set(
        (sentence.element.doc ? mindCheckOf(sentence.element.doc)?.skipped : undefined) ?? [],
      );
    const neighbours = workbookRowNeighbours(sentence, workbook, resolvedSkipped, tableCache);
    const claim = row.cell ? `${row.cell}: ${row.claim}` : row.claim;
    const sheet = sheetOf(sentence, verification);
    const blocks =
      framingSheets === undefined && verification ? rootFragment(sentence.element) : null;
    const resolvedSheets =
      framingSheets ??
      (blocks && verification
        ? patchSheets(blocks, verification, "framing")
        : verification?.sheets);
    const held = sheet === null ? undefined : resolvedSheets?.[String(sheet)];
    if (sheet !== null && held !== undefined) {
      return {
        claim,
        context: [row.frame, neighbours, held].filter(Boolean).join("\n\n"),
      };
    }
    return {
      claim,
      context: [
        wordsOf(sentence.element, 0, sentence.from).trim(),
        row.frame,
        neighbours,
        ...framesAbove(sentence.element),
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
  }
  const said = saidOf(sentence, verification);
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

/** A letter or digit: a line with none states nothing to sort. */
const WORDS = /[\p{L}\p{N}]/u;

/**
 * The lines a file's check sorts into claims, in the Note's order, each with the claim it is judged
 * as: a table row whole with its headings, anchored to its first cell, else the sentence.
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
  framingSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): string {
  return fingerprintOf(standsOn(sentence, verification, skipped, framingSheets, tableCache));
}

/**
 * What a pre-#3920 row-anchored workbook mark stood on (column 0 with the row's values and its
 * sheet text, or its table/frame context before #3506); null outside a per-cell workbook or on a
 * cell that wasn't a legacy row anchor.
 */
export function legacyWorkbookStandsOn(
  sentence: SelectedSentence,
  verification: Verification | null,
  tableCache?: TableCache,
): { claim: string; context: string } | null {
  const workbook = workbookCellsOf(verification, tableCache);
  if (!verification || !workbook || workbook.typed === null) return null;
  const row = legacyWorkbookRowClaim(sentence, workbook, tableCache);
  if (row === null || row === "not-a-claim") return null;
  const sheet = sheetOf(sentence, verification);
  const held = sheet === null ? undefined : verification.sheets?.[String(sheet)];
  if (sheet !== null && held !== undefined) {
    return { claim: row.claim, context: row.context ? `${row.context}\n\n${held}` : held };
  }
  const table = row.context !== row.claim ? [row.context] : [];
  return {
    claim: row.claim,
    context: [
      wordsOf(sentence.element, 0, sentence.from).trim(),
      ...table,
      ...framesAbove(sentence.element),
    ]
      .filter(Boolean)
      .join("\n\n"),
  };
}

function judgedWithForMark(
  sentence: SelectedSentence,
  check: Pick<ClaimCheckAttributes, "judgedWith">,
  verification: Verification | null,
  skipped?: ReadonlySet<string>,
  framingSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
): string {
  const current = judgedWithOf(sentence, verification, skipped, framingSheets, tableCache);
  if (check.judgedWith === current) return current;
  if (verification?.workbook?.cells !== undefined) return current;
  const legacy = legacyWorkbookStandsOn(sentence, verification, tableCache);
  if (legacy === null) return current;
  const legacyHash = fingerprintOf(legacy);
  if (
    check.judgedWith === legacyHash ||
    tableClaim(sentence, workbookCellsOf(verification, tableCache), tableCache) === "not-a-claim"
  ) {
    return legacyHash;
  }
  return current;
}

const verificationIn = (blocks: Y.XmlFragment): Verification | null =>
  blocks.doc ? (readVerification(blocks.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) ?? null) : null;

const skippedIn = (blocks: Y.XmlFragment): ReadonlySet<string> =>
  new Set((blocks.doc ? mindCheckOf(blocks.doc)?.skipped : undefined) ?? []);

/**
 * What each result in `blocks` that keeps what it was judged with would be judged with now, by
 * the result's id: the one source of it, for the core's readings and the window's (#3455).
 */
export function judgedNow(
  blocks: Y.XmlFragment,
  skippedOverride?: ReadonlySet<string>,
): Map<string, string> {
  const judged = new Map<string, string>();
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return judged;
  const verification = verificationIn(blocks);
  const skipped = skippedOverride ?? skippedIn(blocks);
  const tableCache = createTableCache();
  const framingSheets =
    verification?.workbook?.typedBlocks !== undefined
      ? framingSheetText(blocks, verification)
      : undefined;
  const sentencesByElement = new Map<Y.XmlElement, SelectedSentence[]>();
  for (const sentence of everySentence(blocks, { headings: true })) {
    const list = sentencesByElement.get(sentence.element);
    if (list) list.push(sentence);
    else sentencesByElement.set(sentence.element, [sentence]);
  }
  for (const { element, from, to, check } of marks) {
    if (judged.has(check.id)) continue;
    const sentence = sentencesByElement
      .get(element)
      ?.find((each) => each.from < to && each.to > from);
    if (sentence) {
      judged.set(
        check.id,
        judgedWithForMark(sentence, check, verification, skipped, framingSheets, tableCache),
      );
    }
  }
  return judged;
}

/**
 * Stored check ids whose `judgedWith` matches a pre-#3920 row-anchored workbook claim: lets the
 * renderer distinguish a legacy row mark on an empty-col-0 row from a new per-cell mark (#3920).
 */
export function legacyWorkbookMarkIds(blocks: Y.XmlFragment): Set<string> {
  const ids = new Set<string>();
  const verification = verificationIn(blocks);
  if (!verification?.workbook?.typedBlocks || verification.workbook.cells !== undefined) return ids;
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return ids;
  const tableCache = createTableCache();
  const sentencesByElement = new Map<Y.XmlElement, SelectedSentence[]>();
  for (const sentence of everySentence(blocks, { headings: true })) {
    const list = sentencesByElement.get(sentence.element);
    if (list) list.push(sentence);
    else sentencesByElement.set(sentence.element, [sentence]);
  }
  for (const { element, from, to, check } of marks) {
    if (ids.has(check.id)) continue;
    const sentence = sentencesByElement
      .get(element)
      ?.find((each) => each.from < to && each.to > from);
    if (!sentence || check.text !== sentence.text) continue;
    const legacy = legacyWorkbookStandsOn(sentence, verification, tableCache);
    if (legacy !== null && fingerprintOf(legacy) === check.judgedWith) ids.add(check.id);
  }
  return ids;
}

const SETTLED_LEGACY: ReadonlySet<ClaimCheckAttributes["state"]> = new Set([
  "supported",
  "unsupported",
  "contradicted",
]);

const isSettledLegacy = (check: Pick<ClaimCheckAttributes, "state" | "reason">): boolean =>
  SETTLED_LEGACY.has(check.state) ||
  (check.state === "not-checked" && check.reason === "library-unsettled");

/**
 * Workbook table rows whose pre-#3920 row-anchored mark still stands for `reader`: their cells
 * are already covered and need no re-check until the row, sheet or Documents change.
 */
export function legacyCoveredRows(
  blocks: Y.XmlFragment,
  verification: Verification | null,
  reader: Reader,
): ReadonlySet<Y.XmlElement> {
  const covered = new Set<Y.XmlElement>();
  if (!verification?.workbook?.typedBlocks || verification.workbook.cells !== undefined) {
    return covered;
  }
  const marks = markedSentences(blocks);
  if (marks.length === 0) return covered;
  const tableCache = createTableCache();
  const sentencesByElement = new Map<Y.XmlElement, SelectedSentence[]>();
  for (const sentence of everySentence(blocks, { headings: true })) {
    const list = sentencesByElement.get(sentence.element);
    if (list) list.push(sentence);
    else sentencesByElement.set(sentence.element, [sentence]);
  }
  const reading = readingOf(blocks, reader);
  for (const { element, from, to, check } of marks) {
    if (check.judgedWith === undefined || !isSettledLegacy(check)) continue;
    const cell = element.parent;
    const row = cell instanceof Y.XmlElement ? cell.parent : null;
    if (!(row instanceof Y.XmlElement && row.nodeName === "tableRow")) continue;
    const sentence = sentencesByElement
      .get(element)
      ?.find((each) => each.from < to && each.to > from);
    if (!sentence || check.text !== sentence.text) continue;
    const legacy = legacyWorkbookStandsOn(sentence, verification, tableCache);
    if (legacy === null || fingerprintOf(legacy) !== check.judgedWith) continue;
    if (reading.ofSentence(sentence, check).state === "needs-recheck") continue;
    covered.add(row);
  }
  return covered;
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
  let framingSheets: Readonly<Record<string, string>> | undefined;
  let framingLoaded = false;
  const framing = () => {
    if (!framingLoaded) {
      framingLoaded = true;
      framingSheets =
        verification?.workbook?.typedBlocks !== undefined
          ? framingSheetText(blocks, verification)
          : undefined;
    }
    return framingSheets;
  };
  let judged: Map<string, string> | undefined;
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
        judgedWith: () =>
          judgedWithForMark(sentence, check, verification, skipped, framing(), tableCache),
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
          judged ??= judgedNow(blocks, skipped);
          return judged.get(check.id) ?? null;
        },
      }),
  };
}
