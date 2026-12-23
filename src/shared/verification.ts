/**
 * What a Mind made to verify a document someone else wrote keeps (#97): the
 * Document it reads, the page each of its Blocks came from, and the
 * sentences found to make claims, once they are found, each with its
 * `occurrence` and `parts`, and the `sortedText` they were sorted from
 * (#2002). It lives in the Mind's Yjs settings, not in its Blocks. An older
 * version's writer drops the fields it doesn't know when it writes this
 * record: only the content schema bump in ADR-0003's claim-parts amendment
 * keeps those Notes from it. A Word file verified (#110) is a Mind imported
 * from it, whose Blocks know their place in the file instead of a page.
 */

import type * as Y from "yjs";
import { type ClaimPartPlan, MIND_SETTINGS_FIELD, type MindCheckRun } from "../core/api";
import { readPartPlans } from "./claimParts";

import { isRecord } from "./record";
import { isPrintedName } from "./units";
import { wordSourceOf } from "./wordFiles";

export const VERIFICATION_KEY = "verification";
const KEY = VERIFICATION_KEY;

/** A sentence of the document that makes a claim: its Block and its words. */
export interface VerifiedClaim {
  blockId: string;
  text: string;
  occurrence?: number;
  parts?: ClaimPartPlan[];
  /** Its sort's reply couldn't be read, twice (#3506): it is not checked, and sorted again at the next check. */
  unsorted?: true;
}

/** A formula whose saved result is not what the workbook's own cells work out to (#3278). */
export interface FormulaDifference {
  /** The paragraph of its cell in the Note. */
  blockId: string;
  /** Where it is in the workbook: "C14". */
  cell: string;
  saved: string;
  worked: string;
}

/**
 * A total whose range stops short of the figures right beside it (#4972): something to look at,
 * since a figure can be left out on purpose.
 */
export interface FormulaLeftOut {
  /** The paragraph of the total's cell in the Note. */
  blockId: string;
  cell: string;
  /** The total's row in the file, from its label to the total, to go to. */
  quote: string;
  /** Each figure left out: what its row or column is called, and as the file shows it. */
  figures: readonly { heading: string; shown: string }[];
  /** How many more totals of the same row or column leave out the same. */
  more: number;
}

/** What a checked workbook's sheet held, beside the claims its typed-in numbers make (#3278). */
export interface WorkbookCheck {
  /** The sheet checked; "" for every sheet of the workbook (#3412). */
  sheet: string;
  /** The range checked, "B2:M40"; null for the whole sheet. */
  range: string | null;
  /** The paragraphs of the cells that hold a formula: their numbers are worked out by the workbook. */
  formulaBlocks: readonly string[];
  /**
   * The paragraphs of the cells that hold a typed-in number (#3412): a row with none of them is
   * the formulas' alone, never a claim. Absent in a Note checked before.
   */
  typedBlocks?: readonly string[];
  /** Each imported table cell's workbook address (`"Actual!B2"`), by paragraph Block id (#3920). */
  cells?: Readonly<Record<string, string>>;
  /** Formulas worked out again and compared. */
  checked: number;
  /** Formulas worked out here whose result the file didn't save, so nothing to compare (#3412). */
  unsaved?: number;
  /** Formulas the engine can't work out, left as they are. */
  unchecked: number;
  differs: readonly FormulaDifference[];
  /** Absent when none does, and in a Note checked before (#4972). */
  leftOut?: readonly FormulaLeftOut[];
}

/** A picture of a file large enough to hold a chart (#4992). */
export interface UnreadPicture {
  /** The page or the slide it is on; null in a Word file, which has none. */
  page: number | null;
  /** The words nearest it, to find it by; "" where its page is known. */
  words: string;
}

/** What of a file no check reads, as found when its check was made. */
export interface FileUnread {
  /** A PDF's pages with no text to read. */
  pages: readonly number[];
  /** The names the PDF gives those of them it doesn't name by their number, by page (#5040). */
  printed?: Readonly<Record<string, string>>;
  pictures: readonly UnreadPicture[];
}

export interface Verification {
  documentId: string;
  /** The Document's name when the Mind was made, for when it is gone. */
  documentName: string;
  /** The page of the document each Block came from, by Block id; none for a Word file. */
  pages: Readonly<Record<string, number>>;
  /** The sentences that make claims, once found; null before. */
  claims: readonly VerifiedClaim[] | null;
  /**
   * Whether its Word export gets comments on what needs a look (#110): off until the User turns
   * it on for this Note, since they quote the User's Documents in a file that goes back.
   */
  comments: boolean;
  sortedText?: string;
  /** A workbook's sheet, its formulas as worked out again; none for a PDF or a Word file. */
  workbook?: WorkbookCheck;
  unread?: FileUnread;
  /**
   * How much of a Block's text is on its own page, for a PDF's sentence that runs over the page's
   * end (#4992): its last sentence goes on from there on the next page.
   */
  overPages?: Readonly<Record<string, number>>;
  /**
   * The lines whose result an earlier version's check gave and which still stands, so its last
   * check didn't make them again (#3412); none after a check of every line.
   */
  kept?: number;
  /**
   * How many results that needed a look stay with what the file read as before (#5047), since its
   * words there read otherwise now, and when it was read again.
   */
  readOtherwise?: { count: number; at: string };
  /**
   * The number Word draws before each heading of a Word file, by Block id (#5090), which the Block
   * itself doesn't hold; absent in a check made before.
   */
  headingNumbers?: Readonly<Record<string, string>>;
  /** A deck's slides as the file holds them, by slide number, for what its lines are read with (#3455). */
  slides?: Readonly<Record<string, string>>;
  /** A workbook's sheets as the file holds them, by sheet page number, for what its rows are read with (#3506). */
  sheets?: Readonly<Record<string, string>>;
  /**
   * A Canvas's check (#4170): `documentId` is the Canvas's id, and `charts` the charts its page
   * draws, whose figures the check doesn't read.
   */
  canvas?: { charts: number };
}

/** Whether a line of the file is one of the claims its check found. */
export const matchesClaim = (
  line: Pick<VerifiedClaim, "blockId" | "text"> & { occurrence: number },
  claims: readonly VerifiedClaim[],
): boolean =>
  claims.some(
    (claim) =>
      claim.blockId === line.blockId &&
      claim.text === line.text &&
      (claim.occurrence ?? 0) === line.occurrence,
  );

function claimsOf(value: unknown): VerifiedClaim[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((each): VerifiedClaim[] => {
    if (!isRecord(each) || typeof each.blockId !== "string" || typeof each.text !== "string")
      return [];
    const parts = readPartPlans(each.parts, each.text);
    return [
      {
        blockId: each.blockId,
        text: each.text,
        ...(typeof each.occurrence === "number" &&
          Number.isInteger(each.occurrence) &&
          each.occurrence >= 0 && { occurrence: each.occurrence }),
        ...(parts && { parts }),
        ...(each.unsorted === true && { unsorted: true as const }),
      },
    ];
  });
}

function pagesOf(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] >= 1,
    ),
  );
}

function unreadFrom(value: unknown): FileUnread | null {
  if (!isRecord(value)) return null;
  const pages = Array.isArray(value.pages)
    ? value.pages.filter((each): each is number => count(each) > 0)
    : [];
  const pictures = Array.isArray(value.pictures)
    ? value.pictures.flatMap((each: unknown): UnreadPicture[] =>
        isRecord(each)
          ? [
              {
                page: count(each.page) || null,
                words: typeof each.words === "string" ? each.words : "",
              },
            ]
          : [],
      )
    : [];
  if (pages.length + pictures.length === 0) return null;
  const printed = isRecord(value.printed)
    ? Object.fromEntries(
        Object.entries(textsOf(value.printed)).filter(([, name]) => isPrintedName(name)),
      )
    : {};
  return { pages, ...(Object.keys(printed).length > 0 && { printed }), pictures };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];

const textsOf = (value: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

const count = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;

function leftOutFrom(value: unknown): FormulaLeftOut[] {
  if (
    !isRecord(value) ||
    typeof value.blockId !== "string" ||
    typeof value.cell !== "string" ||
    typeof value.quote !== "string" ||
    !Array.isArray(value.figures)
  )
    return [];
  const figures = value.figures.flatMap((each: unknown) =>
    isRecord(each) && typeof each.heading === "string" && typeof each.shown === "string"
      ? [{ heading: each.heading, shown: each.shown }]
      : [],
  );
  const { blockId, cell, quote } = value;
  return figures.length > 0 ? [{ blockId, cell, quote, figures, more: count(value.more) }] : [];
}

function readWorkbook(value: unknown): WorkbookCheck | undefined {
  if (!isRecord(value) || typeof value.sheet !== "string") return undefined;
  const differs = Array.isArray(value.differs)
    ? value.differs.flatMap((each): FormulaDifference[] =>
        isRecord(each) &&
        typeof each.blockId === "string" &&
        typeof each.cell === "string" &&
        typeof each.saved === "string" &&
        typeof each.worked === "string"
          ? [{ blockId: each.blockId, cell: each.cell, saved: each.saved, worked: each.worked }]
          : [],
      )
    : [];
  return {
    sheet: value.sheet,
    range: typeof value.range === "string" ? value.range : null,
    formulaBlocks: strings(value.formulaBlocks),
    ...(Array.isArray(value.typedBlocks) && { typedBlocks: strings(value.typedBlocks) }),
    ...(isRecord(value.cells) && { cells: textsOf(value.cells) }),
    checked: count(value.checked),
    ...(value.unsaved !== undefined && { unsaved: count(value.unsaved) }),
    unchecked: count(value.unchecked),
    differs,
    ...(Array.isArray(value.leftOut) && { leftOut: value.leftOut.flatMap(leftOutFrom) }),
  };
}

/** What a Mind's settings say it verifies; null for a Mind that verifies nothing. */
export function readVerification(settings: Y.Map<unknown>): Verification | null {
  const value = settings.get(KEY);
  if (!isRecord(value) || typeof value.documentId !== "string" || value.documentId === "") {
    return null;
  }
  const known = readVerifications.get(value);
  if (known) return known;
  const read = verificationFrom(value, value.documentId, workbookOf(settings, value.workbook));
  readVerifications.set(value, read);
  return read;
}

/**
 * Each record read, by the record the settings hold until it is written again: a workbook's runs
 * thousands of pages and cells, and a check reads it on every report it lands (#3948).
 */
const readVerifications = new WeakMap<object, Verification>();

/**
 * The workbook each Note's record last held, with its stored form. A record is written again for
 * its claims or its comments with the workbook as it was, and what reads a Note's marks by its
 * workbook reads every Block again for a new one (#3506).
 */
const lastWorkbooks = new WeakMap<Y.Map<unknown>, { stored: string; workbook: WorkbookCheck }>();

function workbookOf(settings: Y.Map<unknown>, value: unknown): WorkbookCheck | undefined {
  const stored = JSON.stringify(value) ?? "";
  const last = lastWorkbooks.get(settings);
  if (last?.stored === stored) return last.workbook;
  const workbook = readWorkbook(value);
  if (workbook) lastWorkbooks.set(settings, { stored, workbook });
  return workbook;
}

function verificationFrom(
  value: Record<string, unknown>,
  documentId: string,
  workbook: WorkbookCheck | undefined,
): Verification {
  const unread = unreadFrom(value.unread);
  const overPages = pagesOf(value.overPages);
  return {
    documentId,
    documentName: typeof value.documentName === "string" ? value.documentName : "",
    pages: pagesOf(value.pages),
    claims: claimsOf(value.claims),
    comments: value.comments === true,
    ...(typeof value.sortedText === "string" && { sortedText: value.sortedText }),
    ...(workbook && { workbook }),
    ...(unread && { unread }),
    ...(Object.keys(overPages).length > 0 && { overPages }),
    ...(count(value.kept) > 0 && { kept: count(value.kept) }),
    ...(isRecord(value.readOtherwise) &&
      typeof value.readOtherwise.at === "string" &&
      count(value.readOtherwise.count) > 0 && {
        readOtherwise: {
          count: count(value.readOtherwise.count),
          at: value.readOtherwise.at,
        },
      }),
    ...(isRecord(value.headingNumbers) && { headingNumbers: textsOf(value.headingNumbers) }),
    ...(isRecord(value.slides) && { slides: textsOf(value.slides) }),
    ...(isRecord(value.sheets) && { sheets: textsOf(value.sheets) }),
    ...(isRecord(value.canvas) && { canvas: { charts: count(value.canvas.charts) } }),
  };
}

/** The Verification of a Mind's document. */
export const verificationOf = (doc: Y.Doc): Verification | null =>
  readVerification(doc.getMap(MIND_SETTINGS_FIELD));

/** Whether a Mind's document checks a workbook, without reading the record of all its cells. */
export function checksWorkbook(doc: Y.Doc): boolean {
  const stored = doc.getMap(MIND_SETTINGS_FIELD).get(KEY);
  return isRecord(stored) && isRecord(stored.workbook);
}

/**
 * Whether a Block holds the verified document's text, not what the User wrote beside it: a PDF's
 * Block has its page, a Word file's was imported from the file.
 */
export const isVerifiedBlock = (doc: Y.Doc, verification: Verification, blockId: string): boolean =>
  blockId in verification.pages || wordSourceOf(doc, blockId) !== null;

/** Records what a Mind verifies, in place of what it recorded. */
export function writeVerification(settings: Y.Map<unknown>, verification: Verification): void {
  settings.set(KEY, {
    documentId: verification.documentId,
    documentName: verification.documentName,
    pages: { ...verification.pages },
    claims: verification.claims ? verification.claims.map((each) => ({ ...each })) : null,
    comments: verification.comments,
    ...(verification.sortedText !== undefined && { sortedText: verification.sortedText }),
    ...(verification.workbook && {
      workbook: {
        ...verification.workbook,
        formulaBlocks: [...verification.workbook.formulaBlocks],
        ...(verification.workbook.typedBlocks && {
          typedBlocks: [...verification.workbook.typedBlocks],
        }),
        ...(verification.workbook.cells && { cells: { ...verification.workbook.cells } }),
        differs: verification.workbook.differs.map((each) => ({ ...each })),
        ...(verification.workbook.leftOut && {
          leftOut: verification.workbook.leftOut.map((each) => ({
            ...each,
            figures: each.figures.map((figure) => ({ ...figure })),
          })),
        }),
      },
    }),
    ...(verification.unread && {
      unread: {
        pages: [...verification.unread.pages],
        ...(verification.unread.printed && { printed: { ...verification.unread.printed } }),
        pictures: verification.unread.pictures.map((each) => ({ ...each })),
      },
    }),
    ...(verification.overPages && { overPages: { ...verification.overPages } }),
    ...(verification.kept !== undefined && { kept: verification.kept }),
    ...(verification.readOtherwise && { readOtherwise: { ...verification.readOtherwise } }),
    ...(verification.headingNumbers && { headingNumbers: { ...verification.headingNumbers } }),
    ...(verification.slides !== undefined && { slides: { ...verification.slides } }),
    ...(verification.sheets !== undefined && { sheets: { ...verification.sheets } }),
    ...(verification.canvas && { canvas: { ...verification.canvas } }),
  });
}

/** How many results that needed a look are on words that read otherwise now, until a check is run. */
export const readOtherwiseSince = (
  verification: Pick<Verification, "readOtherwise"> | null,
  run: MindCheckRun | null,
): number => {
  const since = verification?.readOtherwise;
  return since && (run === null || run.at < since.at) ? since.count : 0;
};

/** Calls `listener` whenever what the Mind verifies may have changed. Returns how to stop. */
export function observeVerification(doc: Y.Doc, listener: () => void): () => void {
  const settings = doc.getMap(MIND_SETTINGS_FIELD);
  settings.observe(listener);
  return () => settings.unobserve(listener);
}
