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
import { isVerifiedBlock, readVerification, type Verification } from "../../../shared/verification";
import { type ClaimCheckAttributes, MIND_SETTINGS_FIELD, type SearchScope } from "../../api";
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
import { legacyWorkbookRowClaim, tableClaim, type WorkbookCells } from "./verifyTables";

// A total's footing is worked out, never a model's check of it: what a run sends reads each total's
// own check alone, so one that couldn't be made is sent whether a cell out in another check holds
// it at Checking or its cells don't add up (#2998). A reading that shows footings gives its own.
const NO_FOOTING: NoteFooting = new Map();

export function workbookCellsOf(verification: Verification | null): WorkbookCells | undefined {
  const workbook = verification?.workbook;
  if (!workbook) return undefined;
  return {
    formulas: new Set(workbook.formulaBlocks),
    typed: workbook.typedBlocks ? new Set(workbook.typedBlocks) : null,
  };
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
  const held = sheet === null ? undefined : verification?.sheets?.[String(sheet)];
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
): { claim: string; context: string } {
  const row = tableClaim(sentence, workbookCellsOf(verification));
  // Per-cell workbook marks stand on their own claim, table frame and sheet — never live sibling
  // cells, so accepting a change in one cell keeps sibling verdicts standing (#3920).
  if (row !== null && row !== "not-a-claim" && row.frame !== undefined) {
    const sheet = sheetOf(sentence, verification);
    const held = sheet === null ? undefined : verification?.sheets?.[String(sheet)];
    if (sheet !== null && held !== undefined) {
      return { claim: row.claim, context: row.frame ? `${row.frame}\n\n${held}` : held };
    }
    return {
      claim: row.claim,
      context: [
        wordsOf(sentence.element, 0, sentence.from).trim(),
        row.frame,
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
): (SelectedSentence & { said: string })[] {
  const doc = blocks.doc;
  if (!doc) return [];
  return everySentence(blocks, { headings: true }).flatMap((sentence) => {
    if (!isVerifiedBlock(doc, verification, sentence.blockId)) return [];
    const said = claimOf(sentence, verification)?.claim;
    // The model decides which lines state a claim, a short one with a figure too (#3412).
    return said !== undefined && WORDS.test(said) ? [{ ...sentence, said }] : [];
  });
}

/** The fingerprint of what a line's result stands on (`ClaimCheckBasis.judgedWith`). */
export function judgedWithOf(
  sentence: SelectedSentence,
  verification: Verification | null,
): string {
  return fingerprintOf(standsOn(sentence, verification));
}

/**
 * What a pre-#3920 row-anchored workbook mark stood on (column 0 with the row's values and its
 * sheet text, or its table/frame context before #3506); null outside a per-cell workbook or on a
 * cell that wasn't a legacy row anchor.
 */
export function legacyWorkbookStandsOn(
  sentence: SelectedSentence,
  verification: Verification | null,
): { claim: string; context: string } | null {
  const workbook = workbookCellsOf(verification);
  if (!verification || !workbook || workbook.typed === null) return null;
  const row = legacyWorkbookRowClaim(sentence, workbook);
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
): string {
  const current = judgedWithOf(sentence, verification);
  if (check.judgedWith === current) return current;
  const legacy = legacyWorkbookStandsOn(sentence, verification);
  if (legacy === null) return current;
  const legacyHash = fingerprintOf(legacy);
  if (
    check.judgedWith === legacyHash ||
    tableClaim(sentence, workbookCellsOf(verification)) === "not-a-claim"
  ) {
    return legacyHash;
  }
  return current;
}

const verificationIn = (blocks: Y.XmlFragment): Verification | null =>
  blocks.doc ? (readVerification(blocks.doc.getMap<unknown>(MIND_SETTINGS_FIELD)) ?? null) : null;

/**
 * What each result in `blocks` that keeps what it was judged with would be judged with now, by
 * the result's id: the one source of it, for the core's readings and the window's (#3455).
 */
export function judgedNow(blocks: Y.XmlFragment): Map<string, string> {
  const judged = new Map<string, string>();
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return judged;
  const verification = verificationIn(blocks);
  const sentences = everySentence(blocks, { headings: true });
  for (const { element, from, to, check } of marks) {
    if (judged.has(check.id)) continue;
    const sentence = sentences.find(
      (each) => each.element === element && each.from < to && each.to > from,
    );
    if (sentence) judged.set(check.id, judgedWithForMark(sentence, check, verification));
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
  if (!verification?.workbook?.typedBlocks) return ids;
  const marks = markedSentences(blocks).filter(({ check }) => check.judgedWith !== undefined);
  if (marks.length === 0) return ids;
  const sentences = everySentence(blocks, { headings: true });
  for (const { element, from, to, check } of marks) {
    if (ids.has(check.id)) continue;
    const sentence = sentences.find(
      (each) => each.element === element && each.from < to && each.to > from,
    );
    if (!sentence || check.text !== sentence.text) continue;
    const legacy = legacyWorkbookStandsOn(sentence, verification);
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
  if (!verification?.workbook?.typedBlocks) return covered;
  const marks = markedSentences(blocks);
  if (marks.length === 0) return covered;
  const sentences = everySentence(blocks, { headings: true });
  const reading = readingOf(blocks, reader);
  for (const { element, from, to, check } of marks) {
    if (check.judgedWith === undefined || !isSettledLegacy(check)) continue;
    const cell = element.parent;
    const row = cell instanceof Y.XmlElement ? cell.parent : null;
    if (!(row instanceof Y.XmlElement && row.nodeName === "tableRow")) continue;
    const sentence = sentences.find(
      (each) => each.element === element && each.from < to && each.to > from,
    );
    if (!sentence || check.text !== sentence.text) continue;
    const legacy = legacyWorkbookStandsOn(sentence, verification);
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
export function readingOf(blocks: Y.XmlFragment, reader: Reader) {
  const { figureContexts } = figuresNow(blocks);
  const note = recordCiteNote(blocks);
  const verification = verificationIn(blocks);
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
        judgedWith: () => judgedWithForMark(sentence, check, verification),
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
          judged ??= judgedNow(blocks);
          return judged.get(check.id) ?? null;
        },
      }),
  };
}
