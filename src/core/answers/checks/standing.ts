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
  judgedOtherwise,
  type NoteFooting,
} from "../../../shared/claimChecks";
import { isVerifiedBlock, readVerification, type Verification } from "../../../shared/verification";
import { workbookCellLines } from "../../../shared/workbookCell";
import {
  importedSheetPages,
  liveWorkbookSheets,
  type ResolvedWorkbookBasis,
  type WorkbookBases,
  type WorkbookCellInput,
  type WorkbookRowInput,
  type WorkbookTableInput,
  workbookBases,
  workbookCellRowNumber,
  workbookFramingSheets,
  workbookItemKey,
  workbookReadBy,
  workbookReadByRows,
} from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  type JudgedWith,
  MIND_SETTINGS_FIELD,
  type SearchScope,
} from "../../api";
import type { RecordCitePlace } from "../../recordCites/referents";
import { skippedIn } from "../../referenceChecks/list";
import { framesAbove } from "./figureOccurrences";
import {
  createFramingPartsReader,
  framingNowFor,
  type SentenceFramingParts,
} from "./sentenceFraming";
import {
  checkText,
  claimTextOf,
  everySentence,
  figuresNow,
  markedSentences,
  noteTextOf,
  noteTextOfMarked,
  recordCiteNote,
  type SelectedSentence,
  wordsOf,
  workbookCellsOfCheck,
} from "./sentences";
import {
  cachedPerNoteByFlag,
  cachedPerVerification,
  createWorkbookBasisCache,
} from "./standingCache";
import { sumsReadNow } from "./tableTotals";
import { createTableCache, type TableCache, tableClaim, type WorkbookCells } from "./verifyTables";
import { cellBlockIdOf, cellTree } from "./workbookCellTree";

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

export const workbookCellsOf = (verification: Verification | null): WorkbookCells | undefined =>
  verification?.workbook ? workbookCellsOfCheck(verification.workbook) : undefined;

function rootFragment(element: Y.XmlElement): Y.XmlFragment | null {
  let at: unknown = element.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  return at instanceof Y.XmlFragment ? at : null;
}

/**
 * Extracts every table in `blocks` into the shared pure `WorkbookTableInput[]` shape so core and
 * renderer compute bit-identical per-cell bases and skip keys (#3920).
 */
export const workbookTablesFromBlocks = cachedPerVerification(
  (blocks: Y.XmlFragment, verification: Verification): readonly WorkbookTableInput[] => {
    const workbook = workbookCellsOf(verification);
    const cellsMap = verification.workbook?.cells;
    const tables: WorkbookTableInput[] = [];
    for (const child of blocks.toArray()) {
      if (!(child instanceof Y.XmlElement) || child.nodeName !== "table") continue;
      const before = child.prevSibling;
      const caption =
        before instanceof Y.XmlElement && before.nodeName !== "table" ? wordsOf(before).trim() : "";
      const beforeId =
        before instanceof Y.XmlElement ? before.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
      const fallbackSheetPage =
        typeof beforeId === "string" ? (verification.pages[beforeId] ?? null) : null;
      const rowEls = child
        .toArray()
        .filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
      const headerRowEl = rowEls.find((each) => {
        const firstCell = each.toArray()[0];
        return firstCell instanceof Y.XmlElement && firstCell.nodeName === "tableHeader";
      });
      const headings = headerRowEl
        ? headerRowEl
            .toArray()
            .map((cell) =>
              cell instanceof Y.XmlElement ? workbookCellLines(cell, cellTree).text : "",
            )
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
          const lines =
            cellEl instanceof Y.XmlElement ? workbookCellLines(cellEl, cellTree, cellsMap) : null;
          const blockId = lines?.blockId ?? "";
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
          const isFormula = blockId !== "" && workbook?.formulas.has(blockId) === true;
          const isTyped = blockId !== "" && workbook?.typed?.has(blockId) === true;
          const cellRef = blockId !== "" ? cellsMap?.[blockId] : undefined;
          cells.push({
            blockId,
            text: lines?.text ?? "",
            ...(lines?.head !== undefined && { head: lines.head }),
            isFormula,
            isTyped,
            ...(cellRef && { cellRef }),
            sentences: !isHeader && lines && blockId !== "" ? lines.sentences() : [],
          });
        }
        rows.push({ excelRow, sheetPage, isHeader, cells });
      }
      tables.push({
        caption,
        headings,
        rows,
        ...(fallbackSheetPage !== null && { sheetPage: fallbackSheetPage }),
      });
    }
    return tables;
  },
);

/** Every sentence in `blocks`, memoized across check-only transactions by `headings` (#4094). */
export const cachedEverySentence = cachedPerNoteByFlag((blocks, headings) =>
  everySentence(blocks, headings ? { headings: true } : undefined),
);

/** Pre-computed per-cell workbook bases for `(blocks, verification)`, memoized across check-only transactions (#4094). */
export const workbookBasesFromBlocks = cachedPerVerification(
  (blocks: Y.XmlFragment, verification: Verification): WorkbookBases =>
    workbookBases(
      workbookTablesFromBlocks(blocks, verification),
      verification.sheets,
      importedSheetPages(verification.pages),
    ),
);

/** Shared skip-keyed basis resolver cache for `(blocks, verification)` (#4094). */
export const workbookBasisCacheFromBlocks = cachedPerVerification(
  (blocks: Y.XmlFragment, verification: Verification) =>
    createWorkbookBasisCache(() => workbookBasesFromBlocks(blocks, verification)),
);

/**
 * Resolves the unified per-cell workbook basis and active skips for `blocks` using the shared
 * file-alone single-pass resolver (#3920), reusing the Note's cached bases across check-only updates (#4094).
 */
export function resolveWorkbookBasisFromBlocks(
  blocks: Y.XmlFragment,
  verification: Verification,
  skipped?: ReadonlySet<string>,
): ResolvedWorkbookBasis {
  return workbookBasisCacheFromBlocks(blocks, verification).resolve(skipped ?? skippedIn(blocks));
}

type ReadonlySheets = Readonly<Record<string, string>>;

/**
 * Each sheet's text patched from the same resolved table rows that `resolveWorkbookBasisFromBlocks`
 * stands on (#3920, #3974): preserves unimported cover/notes sheets, keeps the general preview
 * bounded, includes every framing row (even past the preview cut) and drops deleted imported rows.
 */
export const liveSheetText = cachedPerVerification(
  (blocks: Y.XmlFragment, verification: Verification): ReadonlySheets | undefined => {
    const stored = verification.sheets;
    if (!stored) return undefined;
    if (!verification.workbook?.cells) return { ...stored };
    return liveWorkbookSheets(
      workbookTablesFromBlocks(blocks, verification),
      stored,
      importedSheetPages(verification.pages),
    );
  },
);

/** Each sheet's resolved framing rows only, for bounded delivery when full previews exceed the Tool result bound (#3974). */
export const liveSheetFramingText = cachedPerVerification(
  (blocks: Y.XmlFragment, verification: Verification): ReadonlySheets | undefined => {
    const stored = verification.sheets;
    if (!stored) return undefined;
    if (!verification.workbook?.cells) return { ...stored };
    return workbookFramingSheets(
      workbookTablesFromBlocks(blocks, verification),
      stored,
      importedSheetPages(verification.pages),
    );
  },
);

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
  const row = tableClaim(sentence, workbookCellsOf(verification), tableCache);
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
  framingSheets?: Readonly<Record<string, string>>,
): (ReturnType<typeof checkText> & { onSheet: number }) | undefined {
  const sheet = sheetOf(sentence, verification);
  if (sheet === null) return undefined;
  const blocks =
    liveSheets === undefined || framingSheets === undefined ? rootFragment(sentence.element) : null;
  const resolvedSheets =
    liveSheets ??
    (verification
      ? blocks
        ? liveSheetText(blocks, verification)
        : verification.sheets
      : undefined);
  const sheetKey = String(sheet);
  const held = resolvedSheets?.[sheetKey];
  if (held === undefined) return undefined;
  const resolvedFraming =
    framingSheets ??
    (verification
      ? blocks
        ? liveSheetFramingText(blocks, verification)
        : verification.sheets
      : undefined);
  const otherFraming = resolvedFraming
    ? Object.entries(resolvedFraming)
        .filter(([page, text]) => page !== sheetKey && text !== "")
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, text]) => text)
    : [];
  const row = tableClaim(sentence, workbookCellsOf(verification), tableCache);
  if (row === "not-a-claim") return undefined;
  const said = row ?? checkText(sentence);
  const sheetContext = [held, ...otherFraming].join("\n\n");
  const context = said.context ? `${said.context}\n\n${sheetContext}` : sheetContext;
  return { ...said, context, onSheet: sheet };
}

/** A line as a file's check reads it: a table row whole with its headings, else the sentence. */
export function claimOf(
  sentence: SelectedSentence,
  verification: Verification | null,
  liveSheets?: Readonly<Record<string, string>>,
  tableCache?: TableCache,
  framingSheets?: Readonly<Record<string, string>>,
): (ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number }) | undefined {
  const row = tableClaim(sentence, workbookCellsOf(verification), tableCache);
  if (row === "not-a-claim") return undefined;
  return (
    deckSaidOf(sentence, verification, tableCache) ??
    sheetSaidOf(sentence, verification, liveSheets, tableCache, framingSheets) ??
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
  framingSheets?: Readonly<Record<string, string>>,
): ReturnType<typeof checkText> & { onSlide?: number; onSheet?: number } =>
  deckSaidOf(sentence, verification, tableCache) ??
  sheetSaidOf(sentence, verification, liveSheets, tableCache, framingSheets) ??
  claimOf(sentence, verification, liveSheets, tableCache, framingSheets) ?? {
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
    if (item) return { claim: item.claim, context: item.basisHash };
  }
  const workbook = workbookCellsOf(verification);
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

/** The digest of what a line's totals add up (`KeptSums.read`), and nothing where it has none (#2994). */
export const sumsDigest = (read: string): string =>
  read && fingerprintOf({ claim: "sums:v1", context: read.normalize("NFC") });

/**
 * Whether the Note's title, as the sidebar and its tab name it, frames its sentences (#3986). Not
 * yet: renaming a Note asks for no new check of them, while a "# Title" heading in its text frames
 * the sentences under it as any heading does. Every check and every reading passes the title, so
 * counting it is this one line; its tests are written for either.
 */
export const TITLE_FRAMES = false;

/** What of a Note's title frames its sentences: the whole of it once `TITLE_FRAMES` says so. */
export const framingTitle = (title: string) => (TITLE_FRAMES ? title.trim() : "");

export type { SentenceFramingParts };

/** Two-part framing reader for one Note as it is now (#4873). */
export const framingPartsReader = (
  title: string,
): ((element: Y.XmlElement) => SentenceFramingParts) =>
  createFramingPartsReader("", framingTitle(title), fingerprintOf);

/** Digest of an opening-lines string matching `SentenceFramingParts.opening` (#4873). */
export const openingDigest = (opening: string): string =>
  fingerprintOf({ claim: "opening:v1", context: opening.normalize("NFC") });

/** Legacy combined framing reader (`framing:v1`), kept for frozen in-app checks (#3986, #4873). */
export function framingReader(title: string): (element: Y.XmlElement) => string {
  const parts = framingPartsReader(title);
  return (element) => parts(element).legacy;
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
  sentences?: readonly SelectedSentence[],
): (SelectedSentence & { said: string })[] {
  const doc = blocks.doc;
  if (!doc) return [];
  const workbook = workbookCellsOf(verification);
  const perCell = isPerCellWorkbook(verification);
  return (sentences ?? cachedEverySentence(blocks, true)).flatMap((sentence) => {
    const knownBy = perCell ? cellBlockIdOf(sentence.element, workbook?.cells) : sentence.blockId;
    if (!isVerifiedBlock(doc, verification, knownBy)) return [];
    const row = tableClaim(sentence, workbook, tableCache);
    if (row === "not-a-claim") return [];
    const said = row ? row.claim : claimTextOf(sentence);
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

/**
 * What a file's line would be judged with now, of the kinds its result recorded: a workbook's
 * figure whose result kept the framing rows that apply to it, by those rows (#3986); else by the
 * file.
 */
function fileNow(
  sentence: SelectedSentence,
  recorded: JudgedWith,
  verification: Verification | null,
  skipped: ReadonlySet<string>,
  resolvedBasis: ResolvedWorkbookBasis | undefined,
  tableCache: TableCache,
): JudgedWith {
  const item =
    recorded.rows !== undefined
      ? resolvedBasis?.items.get(
          workbookItemKey(sentence.blockId, sentence.occurrence, sentence.text),
        )
      : undefined;
  if (item && recorded.rows !== undefined && resolvedBasis) {
    return {
      rows: workbookReadBy(
        item,
        workbookReadByRows(recorded.rows),
        resolvedBasis.sheetRows(),
        resolvedBasis.rowKinds(),
      ),
    };
  }
  return recorded.file !== undefined
    ? { file: judgedWithOf(sentence, verification, skipped, resolvedBasis, tableCache) }
    : {};
}

const verificationIn = (blocks: Y.XmlFragment): Verification | null =>
  blocks.doc ? (readVerification(blocks.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) ?? null) : null;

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
  return new Map(
    [...judgedEach(blocks, title, skippedOverride)].map(({ id, now }) => [id, now] as const),
  );
}

/**
 * The results in `blocks` that read otherwise now than what they were judged with, with what each
 * would be judged with now (`judgedNow`), by id: what a reading needs of `judgedNow` to say which
 * need a new check, kept for Home's rows when the Note is stored (#3986).
 */
export function reframedNow(blocks: Y.XmlFragment, title: string): Map<string, JudgedWith> {
  const reframed = new Map<string, JudgedWith>();
  for (const { id, recorded, now } of judgedEach(blocks, title)) {
    if (judgedOtherwise(recorded, now)) reframed.set(id, now);
  }
  return reframed;
}

function* judgedEach(
  blocks: Y.XmlFragment,
  title: string,
  skippedOverride?: ReadonlySet<string>,
): Generator<{ id: string; recorded: JudgedWith; now: JudgedWith }> {
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return;
  const framing = framingPartsReader(title);
  let fileOf: ((mark: (typeof marks)[number], recorded: JudgedWith) => JudgedWith) | undefined;
  let sumsNow: ((element: Y.XmlElement) => string) | undefined;
  const fileReader = () => {
    const verification = verificationIn(blocks);
    const skipped = skippedOverride ?? skippedIn(blocks);
    const tableCache = createTableCache();
    const resolvedBasis =
      verification && isPerCellWorkbook(verification)
        ? resolveWorkbookBasisFromBlocks(blocks, verification, skipped)
        : undefined;
    const sentencesByElement = new Map<Y.XmlElement, SelectedSentence[]>();
    for (const sentence of cachedEverySentence(blocks, true)) {
      const list = sentencesByElement.get(sentence.element);
      if (list) list.push(sentence);
      else sentencesByElement.set(sentence.element, [sentence]);
    }
    return ({ element, from, to }: (typeof marks)[number], recorded: JudgedWith) => {
      const sentence = sentencesByElement
        .get(element)
        ?.find((each) => each.from < to && each.to > from);
      return sentence
        ? fileNow(sentence, recorded, verification, skipped, resolvedBasis, tableCache)
        : {};
    };
  };
  const seen = new Set<string>();
  for (const mark of marks) {
    const { check } = mark;
    if (seen.has(check.id) || !check.judgedWith) continue;
    const now: JudgedWith = {};
    if (check.judgedWith.file !== undefined || check.judgedWith.rows !== undefined) {
      fileOf ??= fileReader();
      Object.assign(now, fileOf(mark, check.judgedWith));
    }
    Object.assign(now, framingNowFor(check.judgedWith, mark.element, framing));
    if (check.judgedWith.sum !== undefined) {
      sumsNow ??= sumsReadNow(verificationIn(blocks));
      now.sum = sumsDigest(sumsNow(mark.element));
    }
    if (Object.keys(now).length > 0) {
      seen.add(check.id);
      yield { id: check.id, recorded: check.judgedWith, now };
    }
  }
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

/**
 * How each stored result in `blocks` shows for `reader` now. `resolved` is the workbook's basis
 * under those skips when the caller has resolved it already, as one report does once (#3948).
 */
export function readingOf(
  blocks: Y.XmlFragment,
  reader: Reader,
  skippedOverride?: ReadonlySet<string>,
  resolved?: ResolvedWorkbookBasis,
) {
  const { figureContexts } = figuresNow(blocks);
  const note = recordCiteNote(blocks);
  const verification = verificationIn(blocks);
  const skipped = skippedOverride ?? skippedIn(blocks);
  const tableCache = createTableCache();
  let resolvedBasis = resolved;
  let basisLoaded = resolved !== undefined;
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
  const framing = framingPartsReader(reader.title);
  const sumsNow = sumsReadNow(verification);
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
          ...(check.judgedWith &&
            fileNow(sentence, check.judgedWith, verification, skipped, basis(), tableCache)),
          ...framingNowFor(check.judgedWith, sentence.element, framing),
          ...(check.judgedWith?.sum !== undefined && {
            sum: sumsDigest(sumsNow(sentence.element)),
          }),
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
