/**
 * The one reader that turns a Mind's Blocks, in the Yjs document, into plain
 * data. Question context and the Markdown and .docx exports all read through
 * `readBlocks` and `readBlock`, and each only decides how to write what was
 * read; whatever copies a Mind's text out reads the same way. A rule about
 * what counts as the Mind's text is made here, once, and applies to all of
 * them. Exports read once, so the two formats always agree on what is
 * exported, and on the order (and so the numbers) of the footnotes: a
 * Citation's and those the User wrote are numbered together, in the order
 * they appear.
 *
 * Node types are those the editor stores (Tiptap's names, see `noteSchema`),
 * plus Tiptap's tables and images, which are read when a Mind has them. What a
 * Word import kept as it is reads as the text it holds or shows (a text box's,
 * a field's result), a Word footnote as a footnote, and a deletion, a comment
 * and the invisible marks as nothing (`wordAtomText`).
 *
 * What this version doesn't know:
 *
 * - A node type it doesn't know is read as the Blocks inside it, or, when it
 *   holds only inline content, as a paragraph of that text. Nothing a Mind
 *   holds is lost by a node it can't name, and nothing is invented.
 * - A mark it doesn't know (one that isn't in `Marks`) is dropped: the text
 *   under it is kept, unmarked. To carry another mark, add it to `Marks` and
 *   `marksOf`, and every writer can see it (each writer shows the marks it
 *   has a way to show).
 * - An inline node it doesn't know is read as its text, without marks.
 * - An attribute that is missing or of the wrong type reads as its default:
 *   a heading is level 1, a list starts at 1, a text attribute is "".
 *
 * Proposals still waiting (see `PROPOSAL_INSERT_MARK`) aren't the Mind's text
 * yet: what one adds is left out, and what one removes is read as it is. A
 * Word export reads them too, for review (`ReadOptions.review`, #107).
 */
import * as Y from "yjs";
import { isAppLink } from "../shared/appLinks";
import { figureShownText, readCalculatedFigureAttributes } from "../shared/calculatedFigures";
import {
  type ChartAttributes,
  chartSources,
  chosenSeries,
  everyPlace,
  readChart,
} from "../shared/charts";
import { type RecheckReason, readClaimCheck } from "../shared/claimChecks";
import type { HeadVerdictWord } from "../shared/claimReason";
import {
  cellProblemMessage,
  comparisonCellOf,
  comparisonNameOf,
  comparisonQuestionsOf,
  visibleComparisonQuestions,
} from "../shared/comparisons";
import type { CustomListNumbering } from "../shared/customNumbering";
import {
  calculatedSources,
  figureRunsFor,
  labelledCitations,
  readTableBinding,
  sameBinding,
} from "../shared/figureRuns";
import { madeForFootnote } from "../shared/footnoteChecks";
import { type MessageKey, type MessageParams, translate } from "../shared/i18n";
import { withoutInertBrackets } from "../shared/inertBrackets";
import { citationLocation } from "../shared/locations";
import type { TableAlign } from "../shared/markdownTables";
import {
  countingCheckOf,
  countingMarksOf,
  hasMarkIn,
  isCheckKey,
  markValueOf,
} from "../shared/markKeys";
import { cutTitle } from "../shared/naming";
import { type NumberingScheme, nextNumbers } from "../shared/numbering";
import { tableColumnState } from "../shared/omittedColumns";
import {
  readParagraphFormat,
  readTextColor,
  readTextFont,
  readTextSize,
} from "../shared/paragraphFormat";
import {
  addOnlyTargets,
  outOfDateProposals,
  proposalRequestOf,
  readProposalAttribute,
  readProposalRef,
} from "../shared/proposals";
import { comparisonCellTarget } from "../shared/signOffs";
import { keepsTypedWords } from "../shared/typedWords";
import { readWordAtom, wordAtomText, wordNoteNumberingOf } from "../shared/wordFiles";
import { DEFAULT_NOTE_NUMBERING } from "../shared/wordNotes";
import {
  ANALYSIS_TABLE_ATTRIBUTE,
  ANALYSIS_TABLE_NODE,
  ANSWER_BLOCK,
  type AnalysisTableBinding,
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  type CalculatedFigure,
  type CalculatedFigureAttributes,
  CHART_NODE,
  type CheckedSum,
  CITATION_NODE,
  type Citation,
  type CitationAttributes,
  type CitedWork,
  type ClaimCalculation,
  type ClaimChange,
  COMMENT_MARK,
  COMPARISON_ROW_NODE,
  COMPARISON_TABLE_NODE,
  type ComparisonQuestion,
  DOCUMENT_CHIP_NODE,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  KEPT_USER_MARK,
  MISSING_NUMBER_NODE,
  NOTE_TAB_NODE,
  NOTE_TAB_TITLE_ATTRIBUTE,
  PAGE_BREAK_NODE,
  PARAGRAPH_FORMAT_ATTRIBUTE,
  type ParagraphFormat,
  PICTURE_NODE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalRequest,
  QUESTION_BLOCK,
  type RecordCiteResult,
  type RetainedFigureAnalysis,
  type SignOffNow,
  type SignOffTarget,
  type StyledRun,
  SUBSCRIPT_MARK,
  SUPERSCRIPT_MARK,
  TABLE_OF_CONTENTS_NODE,
  TEXT_COLOR_MARK,
  TEXT_FONT_MARK,
  TEXT_SIZE_MARK,
  type UnsupportedReason,
  WORD_ATOM_NODE,
  WORD_BLOCK_NODE,
  WORD_CHANGE_ID,
  type WordLook,
  type WordNoteNumbering,
} from "./api";
import { detectOwnLanguage, LANGUAGE_SAMPLE, type TextLanguage } from "./documents/textLanguage";
import { isRecord } from "./errors";
import { leftOut } from "./leftOut";
import { hasDistinctRowProposal, readTableRows, tablePartKept } from "./mindTableRead";
import { type TableDimensions, tableBlock, withWordLook } from "./tableDimensions";

const endnoteNumbering = (element: Y.XmlElement): WordNoteNumbering["endnote"] =>
  ((element.doc && wordNoteNumberingOf(element.doc)) ?? DEFAULT_NOTE_NUMBERING).endnote;

/** The table a caption's marker names: the one top-level table bound as the marker is (#2378). */
function boundTableOf(marker: Y.XmlElement, binding: AnalysisTableBinding): Y.XmlElement | null {
  let at: unknown = marker.parent;
  while (at instanceof Y.XmlElement) at = at.parent;
  if (!(at instanceof Y.XmlFragment)) return null;
  for (const each of at.toArray()) {
    if (!(each instanceof Y.XmlElement) || each.nodeName !== "table") continue;
    const bound = readTableBinding(each.getAttribute(ANALYSIS_TABLE_ATTRIBUTE));
    if (bound && sameBinding(bound, binding)) return each;
  }
  return null;
}

export interface Marks {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: boolean;
  highlight: boolean;
  code: boolean;
  /** The link's target, or null. */
  link: string | null;
  /** The comments the text is on (#328), by the records' ids; absent when it is on none. */
  comments?: string[];
  /** Hex "RRGGBB". */
  color?: string;
  font?: string;
  /** In points. */
  size?: number;
  vertical?: "superscript" | "subscript";
}

/** A Citation's footnote: one per Citation, in the order they appear. */
export interface Footnote {
  /** The exact Citation token issued to the agent reading this Note. */
  agentCite?: string;
  /** The Document's name and the Citation's Location, e.g. "Tides, p. 12–13" or "Deck, slide 4". */
  source: string;
  /** The quote wasn't found, or can't be checked: the footnote gets the "[unverified]" marker. */
  unverified: boolean;
  /** A web page's address, which `source` names: a format with links makes it one. */
  link?: string;
  /** Its check failed, which a Word file can say in a comment (#107). */
  failed?: FailedCheck;
  /**
   * People's own checks of it (#1933), each a line under its source: "Checked by Ada · 28 Oct
   * 2026", or "… before it changed" for one made before its text, quote or version did.
   */
  checked?: readonly string[];
}

/** How a Citation's check failed (#107). */
export interface FailedCheck {
  check: "not-found" | "unsupported" | "contradicted";
  /** The quote the check looked for. */
  quote: string | null;
  /** What the evidence says, when the check of the claim has a line on it. */
  verdict: string | null;
}

export interface RecordCiteComment {
  raw: string;
  outcome: RecordCiteResult["outcome"];
  source: string | null;
  passage: string | null;
  covered: string | null;
  uncovered: string | null;
  candidates: string[];
  nearby: { source: string; passage: string } | null;
}

/** A sentence whose check has a Word comment, with what the comment says. */
export type FailedSentence = {
  id: string;
  recordCites?: RecordCiteComment[];
  /** Its totals that aren't what the rows above them add to (#2994). */
  sums?: CheckedSum[];
  /** A verified document's table row checked as one claim: its comment covers the whole row. */
  row?: true;
  /** A footnote's or endnote's: its comment is on its number, so it says these words of it. */
  inNote?: string;
  /** True when `inNote` comes from an endnote rather than a footnote. */
  inEndnote?: true;
  /** What to write instead, and the sentence it is written in. */
  change?: { sentence: string; change: ClaimChange };
  /** The User's Documents its comment names; one kept inside a Folder is never named (#4050). */
  names?: string[];
} & (
  | { check: "record-cites" }
  | { check: "sums" }
  | {
      check: "contradicted";
      says: string | null;
      worked: (Pick<ClaimCalculation, "stated" | "relation"> & { shown: string }) | null;
      /**
       * The Passage that says otherwise, and its Document and Location, as its card shows them.
       * No quote where the verdict rests on the Passage and no line of it is one (#3118).
       */
      quoted: { quote: string | null; source: string } | null;
    }
  | {
      check: "unsupported";
      /** The card's own word for it, when it has one, and why, as the check stored it (#4956). */
      named: { word: HeadVerdictWord; why: UnsupportedReason | null } | null;
      /** The Passage it was judged on, wherever the check keeps it; no quote as for a contradiction. */
      quoted: { quote: string | null; source: string } | null;
      nearest: { quote: string; source: string } | null;
      covers: { covered: string; uncovered: string; quote: string; source: string } | null;
      /** What the sentence's own Citations support and don't, as its card says. */
      citations: { count: number; covered: string; uncovered: string } | null;
      /** Nothing in its scope was about it, as its card says (`saysNotFound`): "Not found". */
      notFound: boolean;
      /** Why it is unsupported, in the check's words; null when it gave none. */
      reason: string | null;
      /** The check found a contradiction it couldn't confirm (#2184). */
      unconfirmed: boolean;
    }
  | { check: "own-workings" }
  | { check: "needs-recheck"; why: RecheckReason }
  | { check: "cited-case-unchecked"; unsupported: boolean }
);

/** Part of a change still waiting to be accepted (a Proposal), read for review (#107). */
export interface Pending {
  /** The Proposal it is part of. */
  id: string;
  /** When it was asked for, or made, ISO 8601; null when the Mind doesn't say. */
  at: string | null;
  /** Who made it: someone in a Word file (#108), or an outside agent (#352); else IncarnaMind. */
  by?: string;
  /** The words the User typed in a Block it adds whole aren't part of it (`keepsTypedWords`, #5192). */
  keepsTyped?: true;
}

/**
 * What changes still waiting do to some content, read for review
 * (`ReadOptions.review`): it is what one adds, or what one removes, or both
 * (words one adds that another removes).
 */
export interface Pendings {
  inserted?: Pending;
  deleted?: Pending;
}

export interface Image {
  src: string;
  alt: string;
  /** The size the Note shows it at, in pixels: an imported Word picture's, as Word drew it. */
  width?: number;
  height?: number;
}

/**
 * A Citation a calculated figure is worked out from (`labelledCitations`), with the input's label
 * or the range's name. A writer makes its footnote with `ReadOptions.footnote` only when it
 * writes it: Question context gives an id to each Citation it reads, and shows none of these.
 */
export interface FigureSource {
  label: string;
  citation: Citation;
  work: CitedWork;
}

export type Inline = (
  | {
      kind: "text";
      text: string;
      marks: Marks;
      /** AI text (`GENERATED_MARK`), when read for review. */
      ai?: true;
      sentenceCheck?: FailedSentence;
    }
  | { kind: "math"; latex: string }
  | { kind: "break" }
  /** A page break (#746): where the text after it starts a new page, in a writer with pages. */
  | { kind: "pageBreak" }
  | { kind: "citation"; footnote: Footnote; work: CitedWork; citation?: CitationAttributes }
  /**
   * A calculated figure (ADR-0021), written as `figure.shown` where a writer has nothing more to
   * show; `analysis` is the title of the saved Analysis it came from (#447). Its sources are null
   * when that Analysis isn't saved in the Note.
   */
  | {
      kind: "figure";
      figure: CalculatedFigure;
      sources: FigureSource[] | null;
      analysis: string | null;
    }
  /**
   * A footnote the User wrote, at its marker: its text. A Citation in it is
   * part of that text (written as its source), not a footnote of its own.
   * An Analysis table's note (#2378) names, in `cites`, the input rows its text speaks of.
   * A Word file's endnote (#746) carries how that file numbers its endnotes: it is printed
   * after the text, in that numbering, apart from the footnotes.
   */
  | {
      kind: "footnote";
      content: Inline[];
      cites?: Footnote[];
      endnote?: WordNoteNumbering["endnote"];
    }
  | { kind: "image"; image: Image }
  /**
   * Citations written in a citation style (#289) by the exports (./exports/citations), never
   * read from a Mind: one Citation, or several side by side, in the text, or as a note.
   */
  | {
      kind: "cite";
      runs: StyledRun[];
      note: boolean;
      unverified: boolean;
      /** What it cites, as one key: the sources and places of its Citations. */
      of?: string;
      /** The footnotes of its Citations whose check failed. */
      failed?: Footnote[];
      /** As a note: its Citations' people's checks (`Footnote.checked`). */
      checked?: readonly string[];
      /** As a note: the Citations this note stands for, for Word bookmark round-trip (#109). */
      citations?: readonly CitationAttributes[];
    }
) &
  Pendings;

/** A Bibliography entry, as a citation style writes it: its number set apart, if any, then its text. */
export interface BibliographyItem {
  label: StyledRun[] | null;
  runs: StyledRun[];
  /** People's own checks of the source's Citations, a line each (`Footnote.checked`). */
  checked?: readonly string[];
}

/** A cell, with what a change still waiting that adds or takes out its row or column does to it. */
export interface TableCell extends Pendings {
  header: boolean;
  /** How many columns the cell spans, from 1. */
  colspan: number;
  /** How many rows the cell spans, from 1. */
  rowspan: number;
  /** How its text is aligned; null: as the text flows. */
  align: TableAlign;
  content: Block[];
  /** Cell-level tracked change when different from its row's (column insertion/deletion, #5192). */
  cellChange?: Pendings;
}

/**
 * One place in a row of a table laid out as Word and Markdown lay one out:
 * a cell where it starts, the cell again where it spans down from a row
 * above (`continued`), or null for a place no cell fills. A cell over
 * several columns takes one place: its `colspan` covers the rest.
 */
export interface TableSlot {
  cell: TableCell | null;
  continued: boolean;
}

export type Block = (
  | { kind: "paragraph"; content: Inline[]; format?: ParagraphFormat }
  | { kind: "heading"; level: number; content: Inline[]; format?: ParagraphFormat }
  | { kind: "code"; language: string; code: string }
  | { kind: "math"; latex: string }
  | {
      kind: "list";
      ordered: boolean;
      start: number;
      items: Block[][];
      /** A checklist's state, in the same order as its items; absent on ordinary lists. */
      checked?: boolean[];
      /**
       * A numbered list's scheme and its items' level (#1419), and each item's marker as the
       * editor draws it ("(a)", "1.2.", "（一）"); absent on bullets and checklists.
       */
      numbering?: {
        scheme: NumberingScheme;
        level: number;
        markers: string[];
        custom?: CustomListNumbering;
      };
    }
  | { kind: "quote"; content: Block[] }
  | { kind: "rule" }
  /**
   * A plain table, or a comparison table: `widths` gives each column's share
   * of the width in a writer that lays columns out unevenly, the Document
   * column first, as the User sized the columns on the page.
   */
  | ({ kind: "table"; rows: TableCell[][]; widths?: number[] } & TableDimensions)
  | { kind: "image"; image: Image }
  /**
   * A chart (#436): what it draws, for a picture of it; its values as a table,
   * the heading row first, without their Citations; and the places they were
   * quoted from, and its calculated values' Inputs were (#2307), one Citation
   * each, side by side; a file names them in its caption, taking no number, as
   * the Note shows none (#2412). An export that draws its picture adds it as
   * `picture`.
   */
  | {
      kind: "chart";
      chart: ChartAttributes;
      table: TableCell[][];
      sources: Inline[];
      uncited: number;
      calculated: number;
      picture?: Image;
      /** It draws a table that is in the Mind, whose cells hold its values and their Citations. */
      ofTable?: true;
    }
  | { kind: "question"; content: Inline[] }
  /** A table of contents (#1935): built from the Note's headings by whatever draws it. */
  | { kind: "toc" }
  /** Where a tab of the Note starts (#3414), with its title: "" for none. */
  | { kind: "tab"; title: string }
  /** The Bibliography a citation style adds at the end of an export (./exports/citations). */
  | { kind: "bibliography"; heading: string; items: BibliographyItem[]; hangingIndent: boolean }
) &
  Pendings & {
    /** Top-level Yjs Block id when read with `ReadOptions.blockIds` (#4854). */
    blockId?: string;
  };

export interface ReadOptions {
  includeQuestions: boolean;
  /** For an AI: what stands in place of a Block the User left out of what it is given, or of several in a row. */
  leftOutText?(several: boolean): string;
  /**
   * For a file that leaves the app: an outside agent's inert brackets read as written (#352), and a
   * link to a Note, which opens nothing elsewhere, as its words (#5062).
   */
  leavesApp?: boolean;
  /** Pre-read Word look for the current pass so tables don't re-decode it per table. */
  wordLook?: WordLook | null;
  /** The footnote for a Citation, from its node's attributes. */
  footnote(attributes: Record<string, unknown>): Footnote;
  /** Optional wall-gated replacement for a Citation's `CitedWork` metadata (#4059). */
  citedWork?(attributes: Record<string, unknown>): CitedWork;
  /**
   * Optional wall-gated replacement for a footnote tied to a walled Citation or walled workbook
   * text figure: non-null replaces the entire footnote body with that label while preserving
   * sequential footnote numbering (#4059).
   */
  withheldFootnote?(element: Y.XmlElement): string | null;
  /** Optional wall-gated replacement for a `DOCUMENT_CHIP_NODE`'s displayed Document name (#4915). */
  withheldDocumentChip?(element: Y.XmlElement): string | null;
  /** Optional wall-gated replacement for a whole Analysis-bound table. */
  withheldAnalysisTable?(table: Y.XmlElement): string | null;
  /**
   * Drop the space the editor keeps before a Citation, or the User left before
   * a footnote, so that a footnote's number goes right after the word it
   * follows, as in print. Inside a footnote's text, spaces stay.
   */
  trimBeforeCitation: boolean;
  /**
   * Drop the space before a footnote but not before a Citation, whatever `trimBeforeCitation`
   * says: in a citation style (#289), a Citation may be words in the text, and the style
   * decides (./exports/citations).
   */
  trimBeforeFootnote?: boolean;
  /** The numbered list a list being read is nested in: its scheme, and its items' level and numbers. */
  outerList?: OuterList;
  /**
   * A comparison table's own words (#98): its first column's heading, and what a cell
   * without an Answer says. Absent: in English.
   */
  comparisonText?(key: MessageKey, params?: MessageParams): string;
  /** Whether a Document was deleted: its comparison table row says its source was removed. */
  documentRemoved?(documentId: string): boolean;
  /** Optional wall-gated replacement for a comparison row's Document column name (#4059); undefined keeps the row's normal name. */
  comparisonRowName?(documentId: string): string | undefined;
  /**
   * Whether a comparison table's hidden columns are read. An export leaves
   * them out, as the file is for someone who shouldn't see them; every other
   * reader keeps them, as hiding is display only.
   */
  leaveOutHiddenColumns?: boolean;
  /** People's marks on a comparison table's cell, as each shows now (#1933). Absent: none are read. */
  cellSignOffs?(target: SignOffTarget, cell: Y.XmlElement): SignOffNow[];
  /**
   * Read for a Word file's review (#107, see `reviewReading`): what changes still
   * waiting add is read too, and each part of one is marked (`Pendings`), and
   * AI text is marked `ai`. One of the AI's out of date is read as if it
   * weren't there, as accepting every change leaves it; someone's change from
   * the Word file stays theirs to resolve (#108). One the User asked for that
   * applies at once is read as applied while its marks are still there, when
   * `applies` says so (#2321). Or read with someone's changes from a Word file
   * as changes, and the AI's as everywhere else (`theirChangesReading`, #734).
   * Absent everywhere else: a change's words aren't the Mind's until it is accepted.
   */
  review?: ReviewReading;
  /** The sentence checks that aren't good, by check id: their text is read with `sentenceCheck`. */
  sentenceChecks?: ReadonlyMap<string, FailedSentence>;
  /**
   * An Analysis table's footnote, from the run the Note keeps (#2378): what it was worked out
   * by and from, for the table beneath its caption. Null, or absent: its caption's marker is read
   * as nothing, as the editor's text does.
   */
  tableNote?(run: RetainedFigureAnalysis, table: Y.XmlElement): string | null;
  /** Set by the reader in an Answer from before AI text was marked, which is the AI's as a whole. */
  wholeAnswerAi?: boolean;
  /** Omits `GENERATED_MARK` runs when keeping User words from an older mixed-merged suggested cell. */
  omitGenerated?: boolean;
  /**
   * The words the mark where a figure couldn't be calculated reads as, in the language the figure
   * footnotes use (#2577). Absent: it is read as nothing.
   */
  missingNumber?: string;
  /** Carry each top-level Block's `blockId` onto the Blocks read from it (#4854). */
  blockIds?: boolean;
}

/** What reading for review needs to know of a Mind's changes (`reviewReading`). */
export interface ReviewReading {
  /** Whether a change, by id, is read as if it weren't there: one of the AI's out of date. */
  skips(id: string): boolean;
  /**
   * Whether a request's changes are read as applied though their marks are still in the Mind: the
   * User asked for them in the turn that reads it, and the window applies them at once (#2321).
   */
  applies(request: string): boolean;
  /** When a request's changes were made, and by whom if not by IncarnaMind. */
  made(request: string): Omit<Pending, "id">;
}

/** What a Mind's Blocks need for reading them for review (`ReadOptions.review`). */
export function reviewReading(
  blocks: Y.XmlFragment,
  applied: ReadonlySet<string> = new Set(),
): ReviewReading {
  const { doc } = blocks;
  const stale = new Set(
    [...outOfDateProposals(blocks)].filter((id) => !id.startsWith(WORD_CHANGE_ID)),
  );
  return {
    skips: (id) => stale.has(id),
    applies: (request) => applied.has(request),
    made: (request) => madeBy(doc ? proposalRequestOf(doc, request) : null),
  };
}

/**
 * Reading a Mind with someone's changes from a Word file as changes (#734):
 * each part of one marked (`Pendings`), with who made it and when, for what
 * a model or a reader of an export is shown. The AI's changes still waiting
 * are read as everywhere else, as if they weren't there.
 */
export function theirChangesReading(doc: Y.Doc): ReviewReading {
  return {
    skips: (id) => !id.startsWith(WORD_CHANGE_ID),
    applies: () => false,
    made: (request) => madeBy(proposalRequestOf(doc, request)),
  };
}

/**
 * When a request's changes were made, and by whom if not by IncarnaMind: someone's from a Word
 * file, or an outside agent, by its name (#352).
 */
export function madeBy(made: ProposalRequest | null): Omit<Pending, "id"> {
  if (made?.source === "word-change") return { at: made.date, by: made.author ?? "" };
  if (made?.source === "outside-agent") return { at: made.createdAt, by: made.agent };
  return { at: made?.createdAt ?? null };
}

const ADD_ONLY = addOnlyTargets();

/** The change a mark's or an attribute's value is part of, read for review; none if it is out of date. */
export function pendingOf(value: unknown, review: ReviewReading | undefined): Pending | undefined {
  const ref = review ? readProposalRef(value) : null;
  if (!review || !ref || review.skips(ref.id)) return undefined;
  const keepsTyped = keepsTypedWords(ref, ADD_ONLY, () => false);
  return { id: ref.id, ...review.made(ref.request), ...(keepsTyped && { keepsTyped }) };
}

/** Whether two things have the same changes still waiting. */
export const samePendings = (a: Pendings, b: Pendings): boolean =>
  a.inserted?.id === b.inserted?.id && a.deleted?.id === b.deleted?.id;

/** Whether a change is someone's, from the Word file the Mind was imported from (#108). */
export const isWordChange = (pending: Pending | undefined): pending is Pending =>
  pending?.id.startsWith(WORD_CHANGE_ID) === true;

const pendingIn = (value: unknown, options: ReadOptions) => pendingOf(value, options.review);

/** How a change reads for review: still waiting, applied at once as asked, or not the Mind's. */
type ChangeReading = "waiting" | "applied" | "gone";

/** How a change a mark or an attribute names reads; null when the value names no change. */
function changeReading(value: unknown, review: ReviewReading | undefined): ChangeReading | null {
  const ref = review ? readProposalRef(value) : null;
  if (!review || !ref) return null;
  if (review.skips(ref.id)) return "gone";
  return review.applies(ref.request) ? "applied" : "waiting";
}

/**
 * What a change does to an element: null for one it adds that isn't read, or
 * one it removes that is read as applied.
 */
function changeOf(element: Y.XmlElement, options: ReadOptions): Pendings | null {
  const attribute = readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE));
  if (!attribute) return {};
  const reading = changeReading(attribute, options.review);
  const pending = reading === "waiting" ? pendingIn(attribute, options) : undefined;
  if (attribute.kind === "insert") {
    if (reading === "applied") return {};
    return pending ? { inserted: pending } : null;
  }
  if (reading === "applied") return null;
  return pending ? { deleted: pending } : {};
}

const withChange = <T extends object>(items: T[], change: Pendings): T[] =>
  change.inserted || change.deleted ? items.map((item) => ({ ...item, ...change })) : items;

/** A stretch of text with one set of marks, as `Y.XmlText.toDelta()` gives it. */
interface Run {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

/**
 * The Blocks in a Mind (or inside any element of it, such as an Answer), in
 * order. Answers are unwrapped into their Blocks.
 */
export function readBlocks(parent: Y.XmlFragment | Y.XmlElement, options: ReadOptions): Block[] {
  const resolved = withWordLook(parent, options);
  return readChildren(parent.toArray(), resolved, resolved.blockIds === true);
}

/**
 * One Block (a Note, a Question, an Answer…) as the Blocks it reads as: an
 * Answer as its Blocks, and none for a Question that `includeQuestions` leaves out.
 */
export function readBlock(element: Y.XmlElement, options: ReadOptions): Block[] {
  const change = changeOf(element, options);
  if (hasDistinctRowProposal(element)) return readBlockElement(element, options, change);
  return change ? withChange(readBlockElement(element, options), change) : [];
}

export interface PlainTextOptions {
  /** For an AI: without the Blocks the User left out of what it is given. */
  forAi?: true;
  /** Optional wall-gated text for a `CALCULATED_FIGURE_NODE` (#4059). */
  figureText?(element: Y.XmlElement): string;
  /** Wall-gated replacement for a `DOCUMENT_CHIP_NODE`'s name; null shows the name (#4936). */
  withheldDocumentChip?(element: Y.XmlElement): string | null;
  withheldWhole?(element: Y.XmlElement): boolean;
  withheldWholeLabel?: string;
}

const hasTextChild = (children: readonly unknown[]): boolean =>
  children.some(
    (child) =>
      child instanceof Y.XmlText ||
      (child instanceof Y.XmlElement && child.nodeName === CALCULATED_FIGURE_NODE),
  );

/** The first stretch of text in an element: a list's first item, not all its items run together. */
function firstText(element: Y.XmlElement, options?: PlainTextOptions): string {
  if (options?.withheldWhole?.(element)) return "";
  const children = element.toArray();
  if (hasTextChild(children)) return plainText(element, false, options);
  for (const child of children) {
    if (!(child instanceof Y.XmlElement) || (options?.forAi && leftOut(child))) continue;
    const text = firstText(child, options);
    if (text.trim() !== "") return text;
  }
  return "";
}

/**
 * What a Mind without a title is called: its first line of text, cut as a title, whether
 * the User wrote it or the assistant did. Never an instruction typed to the assistant,
 * which the Blocks it wrote remember as their origin (#1174).
 * An Answer's text, or a comparison table's, is not the User's, so it isn't read.
 */
export function firstLineOf(blocks: Y.XmlFragment, options?: PlainTextOptions): string {
  let withheld = false;
  const reading = options?.withheldWhole
    ? {
        ...options,
        withheldWhole: (element: Y.XmlElement) => {
          const omitted = options.withheldWhole?.(element) ?? false;
          withheld ||= omitted;
          return omitted;
        },
      }
    : options;
  for (const block of blocks.toArray()) {
    if (
      !(block instanceof Y.XmlElement) ||
      (options?.forAi && leftOut(block)) ||
      block.nodeName === ANSWER_BLOCK ||
      block.nodeName === COMPARISON_TABLE_NODE
    ) {
      continue;
    }
    const written = cutTitle(firstText(block, reading));
    if (written !== "" && !/^\/[^\s/]*$/u.test(written)) return written;
  }
  return withheld ? (options?.withheldWholeLabel ?? "") : "";
}

export { footnotesIn, type HeadingEntry, headingEntries } from "./mindBlockWalk";

/** How many Question Blocks the Mind has. */
export function countQuestions(blocks: Y.XmlFragment): number {
  return blocks
    .toArray()
    .filter((child) => child instanceof Y.XmlElement && child.nodeName === QUESTION_BLOCK).length;
}

/** What a Block left out reads as: a line for all in a row where the first is, none for an empty one or without words. */
function leftOutLine(
  children: readonly unknown[],
  index: number,
  textOf: (several: boolean) => string,
): Block[] | undefined {
  const holds = (at: number) => {
    const child = children[at];
    if (!(child instanceof Y.XmlElement) || !leftOut(child)) return undefined;
    return child.nodeName !== "paragraph" || child.length > 0;
  };
  if (holds(index) === undefined) return undefined;
  let before = index - 1;
  while (holds(before) === false) before -= 1;
  if (!holds(index) || holds(before)) return [];
  let after = index + 1;
  while (holds(after) === false) after += 1;
  const text = textOf(holds(after) === true);
  if (text === "") return [];
  return [{ kind: "paragraph", content: [{ kind: "text", text, marks: NO_MARKS }] }];
}

function readChildren(
  children: readonly (Y.XmlElement | Y.XmlText | Y.XmlHook)[],
  options: ReadOptions,
  withBlockIds = false,
): Block[] {
  const childOptions = withBlockIds ? { ...options, blockIds: false } : options;
  const blocks: Block[] = [];
  for (const [index, child] of children.entries()) {
    const said = options.leftOutText && leftOutLine(children, index, options.leftOutText);
    if (said !== undefined) blocks.push(...said);
    else if (child instanceof Y.XmlElement) {
      const read = readBlock(child, childOptions);
      const id = withBlockIds ? child.getAttribute(BLOCK_ID_ATTRIBUTE) : null;
      if (typeof id === "string" && id !== "") for (const each of read) each.blockId = id;
      blocks.push(...read);
    } else if (child instanceof Y.XmlText) {
      // Text straight in a Block container: keep it as a paragraph.
      const content = readInline([child], childOptions);
      if (content.length > 0) blocks.push({ kind: "paragraph", content });
    }
  }
  return blocks;
}

/** A Block or inline node a Proposal adds, which isn't the Mind's until it is accepted. */
const proposedOnly = (element: Y.XmlElement) =>
  readProposalAttribute(element.getAttribute(PROPOSAL_ATTRIBUTE))?.kind === "insert";

const INLINE_TYPES: ReadonlySet<string> = new Set([
  "inlineMath",
  "hardBreak",
  "image",
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  FOOTNOTE_NODE,
  PAGE_BREAK_NODE,
  WORD_ATOM_NODE,
  DOCUMENT_CHIP_NODE,
]);

const hasBlockChildren = (element: Y.XmlElement) =>
  element
    .toArray()
    .some((child) => child instanceof Y.XmlElement && !INLINE_TYPES.has(child.nodeName));

import { firstNumberOf, numberingOf, type OuterList, orderedListMarker } from "./mindListNumbering";

export { firstNumberOf };

function readBlockElement(
  element: Y.XmlElement,
  options: ReadOptions,
  tableChange?: Pendings | null,
): Block[] {
  switch (element.nodeName) {
    case "paragraph":
      return [
        {
          kind: "paragraph",
          content: readInline(element.toArray(), options),
          ...formatOf(element),
        },
      ];
    case "heading": {
      const level = Math.min(Math.max(Number(element.getAttribute("level")) || 1, 1), 6);
      return [
        {
          kind: "heading",
          level,
          content: readInline(element.toArray(), options),
          ...formatOf(element),
        },
      ];
    }
    case "codeBlock":
      return [
        { kind: "code", language: stringAttribute(element, "language"), code: plainText(element) },
      ];
    case "blockMath":
      return [{ kind: "math", latex: stringAttribute(element, "latex") }];
    case "bulletList":
    case "taskList":
    case "orderedList": {
      const ordered = element.nodeName === "orderedList";
      const numbering = ordered ? numberingOf(element, options.outerList) : null;
      let numbers = numbering?.numbers ?? [];
      const start = numbering ? (numbers[numbering.level] ?? 0) + 1 : 1;
      const markers: string[] = [];
      const items = element
        .toArray()
        .filter((item): item is Y.XmlElement => item instanceof Y.XmlElement)
        .flatMap((item) => {
          // An item a Proposal adds isn't the Mind's until it is accepted, read for review or not.
          const change = changeOf(item, options);
          if (!change) return [];
          let inside: ReadOptions = options.outerList
            ? { ...options, outerList: undefined }
            : options;
          if (numbering) {
            numbers = nextNumbers(numbers, numbering.level);
            markers.push(orderedListMarker(numbering, numbers));
            inside = {
              ...options,
              outerList: {
                scheme: numbering.scheme,
                level: numbering.level + 1,
                numbers,
                ...(numbering.custom && { custom: numbering.custom }),
              },
            };
          }
          const attributes: Record<string, unknown> = item.getAttributes();
          const checked = attributes.checked === true;
          const content = readChildren(item.toArray(), inside);
          return [{ content: withChange(content, change), checked }];
        });
      return [
        {
          kind: "list",
          ordered,
          start,
          items: items.map((item) => item.content),
          ...(element.nodeName === "taskList" && { checked: items.map((item) => item.checked) }),
          ...(numbering && {
            numbering: {
              scheme: numbering.scheme,
              level: numbering.level,
              markers,
              ...(numbering.custom && { custom: numbering.custom }),
            },
          }),
        },
      ];
    }
    case "blockquote":
      return [{ kind: "quote", content: readChildren(element.toArray(), options) }];
    case "horizontalRule":
      return [{ kind: "rule" }];
    case TABLE_OF_CONTENTS_NODE:
      return [{ kind: "toc" }];
    case NOTE_TAB_NODE:
      return [{ kind: "tab", title: stringAttribute(element, NOTE_TAB_TITLE_ATTRIBUTE).trim() }];
    case "table": {
      const withheld = options.withheldAnalysisTable?.(element) ?? null;
      if (withheld !== null) {
        return [
          { kind: "paragraph", content: [{ kind: "text", text: withheld, marks: NO_MARKS }] },
        ];
      }
      const state = tableColumnState(
        element,
        (ref) => !pendingOf(ref, options.review),
        (ref) => changeReading(ref, options.review) === "waiting",
      );
      const rows = readTableRows(
        element,
        state,
        {
          changeOf: (el) => changeOf(el, options),
          pendingOf: (value) => pendingOf(value, options.review),
          readChildren: (cell, omit) =>
            readChildren(cell.toArray(), omit ? { ...options, omitGenerated: true } : options),
          spreadRowCheck: (cells) => spreadRowCheck(cells.flatMap((c) => textOfBlocks(c.content))),
        },
        tableChange,
      );
      if (tableChange !== undefined && rows.length === 0) return [];
      return [
        tableBlock(element, rows, options.wordLook, (part) =>
          tablePartKept(part, state, (el) => changeOf(el, options), tableChange),
        ),
      ];
    }
    case COMPARISON_TABLE_NODE: {
      const { rows, widths } = readComparison(element, options);
      return [{ kind: "table", rows, ...(widths && { widths }) }];
    }
    case "image":
      return [{ kind: "image", image: readImage(element) }];
    case PICTURE_NODE:
      return [{ kind: "image", image: readImage(element) }];
    case CHART_NODE:
      return [readChartBlock(element, options)];
    case WORD_BLOCK_NODE: {
      // Kept as is from a Word file: its text, a paragraph a line.
      const text = wordAtomText(readWordAtom(element.getAttributes() as Record<string, unknown>));
      return text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => ({
          kind: "paragraph",
          content: [{ kind: "text", text: line, marks: NO_MARKS }],
        }));
    }
    case QUESTION_BLOCK:
      return options.includeQuestions
        ? [{ kind: "question", content: readInline(element.toArray(), options) }]
        : [];
    case ANSWER_BLOCK:
      return readChildren(
        element.toArray(),
        options.review &&
          (element.getAttributes() as Record<string, unknown>).generatedMarks !== true
          ? { ...options, wholeAnswerAi: true }
          : options,
      );
    default:
      // A node type this version doesn't know: its Blocks, or its text.
      if (hasBlockChildren(element)) return readChildren(element.toArray(), options);
      return [{ kind: "paragraph", content: readInline(element.toArray(), options) }];
  }
}

type TextInline = Extract<Inline, { kind: "text" }>;

function textOfBlocks(blocks: readonly Block[]): TextInline[] {
  return blocks.flatMap((block) =>
    block.kind === "paragraph" || block.kind === "heading"
      ? block.content.filter((inline): inline is TextInline => inline.kind === "text")
      : [],
  );
}

/** A row checked as one claim: its other cells' words carry its check too, as the row's text. */
function spreadRowCheck(row: TextInline[]): void {
  const check = row.find((each) => each.sentenceCheck?.row)?.sentenceCheck;
  if (!check) return;
  for (const each of row) each.sentenceCheck ??= check;
}

/** A comparison table's cell as read: its Answer, or what it says in the Answer's place. */
export type ComparisonCellReading = (
  | { kind: "answer"; content: Block[]; failure?: string }
  | { kind: "words"; text: string }
  | { kind: "empty" }
) & { edited?: boolean; signOffs?: SignOffNow[] };

/** A comparison table as read (#98): its Questions, then a row per Document, a cell per Question. */
export interface ComparisonReading {
  /** The columns read, in their order: an export leaves out the hidden ones. */
  questions: ComparisonQuestion[];
  rows: {
    documentId: string;
    /** The Document's name, or that its source was removed. */
    name: string;
    cells: ComparisonCellReading[];
  }[];
}

export function readComparisonTable(
  table: Y.XmlElement,
  options: ReadOptions,
  keepsRow: (documentId: string) => boolean = () => true,
): ComparisonReading {
  const say = options.comparisonText ?? ((key, params) => translate("en", key, params));
  const columns = comparisonQuestionsOf(table.getAttributes());
  const questions = options.leaveOutHiddenColumns ? visibleComparisonQuestions(columns) : columns;
  const tableId = stringAttribute(table, "id");
  const rows: ComparisonReading["rows"] = [];
  for (const row of table.toArray()) {
    if (!(row instanceof Y.XmlElement) || row.nodeName !== COMPARISON_ROW_NODE) continue;
    const name = stringAttribute(row, "documentName");
    const documentId = stringAttribute(row, "documentId");
    if (!keepsRow(documentId)) continue;
    const gatedName = options.comparisonRowName?.(documentId);
    if (gatedName !== undefined) {
      rows.push({
        documentId,
        name: gatedName,
        cells: questions.map((): ComparisonCellReading => ({ kind: "empty" })),
      });
      continue;
    }
    const removed = documentId !== "" && (options.documentRemoved?.(documentId) ?? false);
    const cells = new Map<string, Y.XmlElement>();
    for (const each of row.toArray()) {
      if (each instanceof Y.XmlElement) cells.set(stringAttribute(each, "questionId"), each);
    }
    rows.push({
      documentId,
      name: gatedName ?? (removed ? say("comparison.row.removed", { name }) : name),
      cells: questions.map((question): ComparisonCellReading => {
        const element = cells.get(question.id);
        if (!element) return { kind: "empty" };
        const state = comparisonCellOf(element.getAttributes());
        const signOffs =
          options.cellSignOffs?.(comparisonCellTarget(tableId, documentId, question.id), element) ??
          [];
        const marks = {
          ...(state.edited && { edited: true }),
          ...(signOffs.length > 0 && { signOffs }),
        };
        if (
          state.status === "done" ||
          (state.status === "failed" && plainText(element).trim() !== "")
        ) {
          const problem = state.problem ? cellProblemMessage(state.problem, state.message) : null;
          return {
            kind: "answer",
            content: readChildren(element.toArray(), options),
            ...marks,
            ...(state.status === "failed" &&
              problem && { failure: say(problem.key, problem.params) }),
          };
        }
        if (!state.problem) return { kind: "words", text: "…", ...marks };
        const { key, params } = cellProblemMessage(state.problem, state.message);
        return { kind: "words", text: say(key, params), ...marks };
      }),
    });
  }
  return { questions, rows };
}

/** How wide a comparison table's Document column and its default columns weigh in a file. */
const COMPARISON_DOCUMENT_WEIGHT = 150;
const COMPARISON_COLUMN_WEIGHT = 240;

/**
 * A comparison table as a table: a heading row ("Document", then its
 * Questions), then a row per Document, its name first, each cell its Answer,
 * or what it says in the Answer's place, and the widths it shows on the page.
 */
function readComparison(
  table: Y.XmlElement,
  options: ReadOptions,
): { rows: TableCell[][]; widths: number[] | undefined } {
  const say = options.comparisonText ?? ((key, params) => translate("en", key, params));
  const cell = (content: Block[], header = false): TableCell => ({
    header,
    colspan: 1,
    rowspan: 1,
    align: null,
    content,
  });
  const words = (text: string): Block[] => [
    { kind: "paragraph", content: [{ kind: "text", text, marks: NO_MARKS }] },
  ];
  const { questions, rows } = readComparisonTable(table, options);
  const widths = questions.some((question) => question.width !== undefined)
    ? [
        COMPARISON_DOCUMENT_WEIGHT,
        ...questions.map((question) => question.width ?? COMPARISON_COLUMN_WEIGHT),
      ]
    : undefined;
  return {
    widths,
    rows: [
      [
        cell(words(say("comparison.document")), true),
        ...questions.map((question) => cell(words(comparisonNameOf(question)), true)),
      ],
      ...rows.map((row) => [
        cell(words(row.name)),
        ...row.cells.map((each) =>
          cell(
            each.kind === "answer"
              ? [...each.content, ...(each.failure ? words(each.failure) : [])]
              : each.kind === "words"
                ? words(each.text)
                : [],
          ),
        ),
      ]),
    ],
  };
}

/**
 * A table's rows laid out (see `TableSlot`), and how many columns it has. A
 * cell that spans rows takes its place again in each row it reaches down to,
 * at its column; a row with too few cells to reach that column gets empty
 * places before it. Rows are as wide as their cells and continued cells make
 * them: a writer pads the rest out to `columns`.
 */
export function tableLayout(rows: readonly (readonly TableCell[])[]): {
  rows: TableSlot[][];
  columns: number;
} {
  /** The cells from rows above that still reach down, by the column they start at. */
  let reaching = new Map<number, { cell: TableCell; rows: number }>();
  const laidOut: TableSlot[][] = [];
  let columns = 1;
  for (const row of rows) {
    const slots: TableSlot[] = [];
    const next = new Map<number, { cell: TableCell; rows: number }>();
    let column = 0;
    /** Puts in the cells from above that reach down at `column`, or before `until`. */
    const continueFromAbove = (until: number) => {
      for (;;) {
        const above = reaching.get(column);
        const later = [...reaching.keys()].filter((at) => at >= column && at < until);
        if (!above && later.length === 0) return;
        if (!above) {
          slots.push({ cell: null, continued: false });
          column++;
          continue;
        }
        slots.push({ cell: above.cell, continued: true });
        if (above.rows > 1) next.set(column, { cell: above.cell, rows: above.rows - 1 });
        column += above.cell.colspan;
      }
    };
    for (const cell of row) {
      continueFromAbove(column + 1);
      slots.push({ cell, continued: false });
      if (cell.rowspan > 1) next.set(column, { cell, rows: cell.rowspan - 1 });
      column += cell.colspan;
    }
    continueFromAbove(Number.POSITIVE_INFINITY);
    reaching = next;
    laidOut.push(slots);
    columns = Math.max(columns, column);
  }
  return { rows: laidOut, columns };
}

export function readChartBlock(element: Y.XmlElement, options: ReadOptions): Block {
  const chart = readChart(element.getAttributes() as Record<string, unknown>);
  const drawn = chosenSeries(chart);
  const cell = (text: string, header: boolean, align: TableAlign): TableCell => ({
    header,
    colspan: 1,
    rowspan: 1,
    align,
    content: [
      { kind: "paragraph", content: text ? [{ kind: "text", text, marks: NO_MARKS }] : [] },
    ],
  });
  const table: TableCell[][] = chart.data.rows.length
    ? [
        [
          cell(chart.data.labelHeading, true, null),
          ...drawn.map((series) => cell(chart.data.series[series] ?? "", true, "right")),
        ],
        ...chart.data.rows.map((row) => [
          cell(row.label, false, null),
          ...drawn.map((series) => cell(row.values[series]?.shown ?? "", false, "right")),
        ]),
      ]
    : [];
  const counted = chartSources(chart);
  const { uncited, calculated } = counted;
  const sources: Inline[] = everyPlace(counted).map(({ citation }) => {
    const attributes = citation as unknown as Record<string, unknown>;
    return {
      kind: "citation",
      footnote: options.footnote(attributes),
      work: options.citedWork ? options.citedWork(attributes) : citedWork(attributes),
    };
  });
  const read = { kind: "chart", chart, table, sources, uncited, calculated } as const;
  return tableInMind(element, chart.source) ? { ...read, ofTable: true } : read;
}

export function tableInMind(element: Y.XmlElement, source: ChartAttributes["source"]): boolean {
  if (source.kind !== "table" || source.blockId === null) return false;
  let top: Y.XmlElement = element;
  while (top.parent instanceof Y.XmlElement) top = top.parent;
  const { parent } = top;
  if (!(parent instanceof Y.XmlFragment)) return false;
  const found = parent.createTreeWalker(
    (each) =>
      each instanceof Y.XmlElement &&
      each.nodeName === "table" &&
      each.getAttribute(BLOCK_ID_ATTRIBUTE) === source.blockId,
  );
  return !found.next().done;
}

export function readImage(element: Y.XmlElement): Image {
  const size = (name: string) => {
    const value: unknown = element.getAttribute(name);
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const width = size("width");
  const height = size("height");
  return {
    src: stringAttribute(element, "src"),
    alt: stringAttribute(element, "alt"),
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
  };
}

export const NO_MARKS: Marks = {
  bold: false,
  italic: false,
  strike: false,
  underline: false,
  highlight: false,
  code: false,
  link: null,
};

function formatOf(element: Y.XmlElement): { format?: ParagraphFormat } {
  const format = readParagraphFormat(element.getAttribute(PARAGRAPH_FORMAT_ATTRIBUTE));
  return Object.keys(format).length > 0 ? { format } : {};
}

const attributeOf = (mark: unknown, name: string): unknown =>
  isRecord(mark) ? mark[name] : undefined;

function marksOf(attributes: Record<string, unknown> = {}, leavesApp = false): Marks {
  const link = attributes.link as { href?: unknown } | undefined;
  const href = typeof link?.href === "string" ? link.href : "";
  const color = readTextColor(attributeOf(attributes[TEXT_COLOR_MARK], "color"));
  const font = readTextFont(attributeOf(attributes[TEXT_FONT_MARK], "family"));
  const size = readTextSize(attributeOf(attributes[TEXT_SIZE_MARK], "size"));
  const comments = countingMarksOf(COMMENT_MARK, attributes)
    .map((each) => attributeOf(each.attrs, "id"))
    .filter((id): id is string => typeof id === "string");
  const vertical = Object.hasOwn(attributes, SUPERSCRIPT_MARK)
    ? "superscript"
    : Object.hasOwn(attributes, SUBSCRIPT_MARK)
      ? "subscript"
      : null;
  return {
    bold: Object.hasOwn(attributes, "bold"),
    italic: Object.hasOwn(attributes, "italic"),
    strike: Object.hasOwn(attributes, "strike"),
    underline: Object.hasOwn(attributes, "underline"),
    highlight: Object.hasOwn(attributes, "highlight"),
    code: Object.hasOwn(attributes, "code"),
    link: href !== "" && !(leavesApp && isAppLink(href)) ? href : null,
    ...(comments.length > 0 && { comments }),
    ...(color && { color }),
    ...(font && { font }),
    ...(size && { size }),
    ...(vertical && { vertical }),
  };
}

/** Inline nodes as a paragraph's content reads: what a Word export writes new into an imported paragraph (#105). */
export const readInlineNodes = (
  children: readonly (Y.XmlElement | Y.XmlText)[],
  options: ReadOptions,
): Inline[] => readInline(children, options);

/**
 * Adds a run of text, joined to the one before when it reads the same: a change left out of this
 * reading still splits the Note's runs, and a writer would write one code span as two (#2362).
 */
function addText(content: Inline[], text: TextInline): void {
  const last = content.at(-1);
  const alike = (item: TextInline) => JSON.stringify({ ...item, text: "" });
  if (last?.kind === "text" && alike(last) === alike(text)) {
    content[content.length - 1] = { ...last, text: last.text + text.text };
  } else content.push(text);
}

function readInline(
  children: readonly (Y.XmlElement | Y.XmlText | Y.XmlHook)[],
  options: ReadOptions,
  inFootnote = false,
): Inline[] {
  const content: Inline[] = [];
  for (const child of children) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as Run[]) {
        const attributes = run.attributes ?? {};
        const insertion = markValueOf(PROPOSAL_INSERT_MARK, attributes);
        const removal = markValueOf(PROPOSAL_DELETE_MARK, attributes);
        const added = changeReading(insertion, options.review);
        if (insertion !== undefined && added !== "waiting" && added !== "applied") {
          continue;
        }
        if (options.omitGenerated && (GENERATED_MARK in attributes || KEPT_USER_MARK in attributes))
          continue;
        if (typeof run.insert === "string" && run.insert !== "") {
          const removed = changeReading(removal, options.review);
          if (removed === "applied") continue;
          const ai =
            options.review !== undefined &&
            (options.wholeAnswerAi === true || GENERATED_MARK in attributes);
          const check = readClaimCheck(countingCheckOf(attributes)?.attrs);
          const checkId = inFootnote && !madeForFootnote(check) ? undefined : check?.id;
          const sentenceCheck =
            checkId === undefined ? undefined : options.sentenceChecks?.get(checkId);
          addText(content, {
            kind: "text",
            text: options.leavesApp ? withoutInertBrackets(run.insert) : run.insert,
            marks: marksOf(run.attributes, options.leavesApp),
            ...(ai && { ai: true }),
            ...(sentenceCheck && { sentenceCheck }),
            ...(added === "waiting" && {
              inserted: pendingIn(insertion, options),
            }),
            ...(removed === "waiting" &&
              added !== "waiting" && {
                deleted: pendingIn(removal, options),
              }),
          });
        }
      }
    } else if (child instanceof Y.XmlElement) {
      if (options.omitGenerated) continue;
      const change = changeOf(child, options);
      if (change) readInlineElement(child, options, inFootnote, content, change);
    }
  }
  return content;
}

/** An inline node, read into `content`, with what a change still waiting does to it. */
function readInlineElement(
  child: Y.XmlElement,
  options: ReadOptions,
  inFootnote: boolean,
  content: Inline[],
  change: Pendings,
): void {
  const add = (inline: Inline) => content.push({ ...inline, ...change });
  switch (child.nodeName) {
    case CALCULATED_FIGURE_NODE: {
      const attributes = readCalculatedFigureAttributes(child.getAttributes());
      if (attributes) add(readFigure(attributes, child.doc, options));
      break;
    }
    case ANALYSIS_TABLE_NODE: {
      const doc = child.doc;
      if (inFootnote || !doc || !options.tableNote) break;
      const binding = readTableBinding(child.getAttribute(ANALYSIS_TABLE_ATTRIBUTE));
      const node = { type: ANALYSIS_TABLE_NODE, attrs: { [ANALYSIS_TABLE_ATTRIBUTE]: binding } };
      // A run the Note lost leaves its table with no note to say where it came from (#2378).
      const run = binding ? figureRunsFor(doc, [node])[0] : undefined;
      // The note speaks for its caption's table, found by its binding wherever the caption is:
      // none once that table is gone.
      const table = binding ? boundTableOf(child, binding) : null;
      const note = run && table ? options.tableNote(run, table) : null;
      if (!run || note === null) break;
      if (options.trimBeforeFootnote ?? options.trimBeforeCitation) trimTrailingSpace(content);
      add({
        kind: "footnote",
        content: [{ kind: "text", text: note, marks: NO_MARKS }],
        cites: run.inputs.flatMap((input) =>
          input.kind === "range" ? [options.footnote({ ...input.citation })] : [],
        ),
      });
      break;
    }
    case MISSING_NUMBER_NODE:
      if (options.missingNumber)
        add({ kind: "text", text: options.missingNumber, marks: NO_MARKS });
      break;
    case "inlineMath":
      add({ kind: "math", latex: stringAttribute(child, "latex") });
      break;
    case "hardBreak":
      add({ kind: "break" });
      break;
    case PAGE_BREAK_NODE:
      if (!inFootnote) add({ kind: "pageBreak" });
      break;
    case "image":
      add({ kind: "image", image: readImage(child) });
      break;
    case WORD_ATOM_NODE: {
      const atom = readWordAtom(child.getAttributes() as Record<string, unknown>);
      // A Word file's footnote reads as a footnote, as one the User wrote does.
      if ((atom.kind === "footnote" || atom.kind === "endnote") && !inFootnote && atom.text) {
        if (options.trimBeforeFootnote ?? options.trimBeforeCitation) trimTrailingSpace(content);
        add({
          kind: "footnote",
          content: [{ kind: "text", text: atom.text, marks: NO_MARKS }],
          ...(atom.kind === "endnote" && { endnote: endnoteNumbering(child) }),
        });
        break;
      }
      const text = wordAtomText(atom);
      if (text) add({ kind: "text", text, marks: NO_MARKS });
      break;
    }
    case CITATION_NODE: {
      if (options.trimBeforeCitation && !inFootnote) trimTrailingSpace(content);
      const attributes = child.getAttributes() as Record<string, unknown>;
      const work = options.citedWork ? options.citedWork(attributes) : citedWork(attributes);
      add({
        kind: "citation",
        footnote: options.footnote(attributes),
        work,
        ...(work.documentId !== null && { citation: attributes as unknown as CitationAttributes }),
      });
      break;
    }
    case FOOTNOTE_NODE: {
      const withheld = options.withheldFootnote?.(child) ?? null;
      // A footnote in a footnote, which the editor never makes, is read as its text.
      if (inFootnote) {
        const text = withheld ?? plainText(child, true);
        if (text) add({ kind: "text", text, marks: NO_MARKS });
        break;
      }
      if (options.trimBeforeFootnote ?? options.trimBeforeCitation) trimTrailingSpace(content);
      const endnote = (child.getAttributes() as Record<string, unknown>).endnote === true;
      add({
        kind: "footnote",
        content:
          withheld !== null
            ? [{ kind: "text", text: withheld, marks: NO_MARKS }]
            : readInline(child.toArray(), options, true),
        ...(endnote && { endnote: endnoteNumbering(child) }),
      });
      break;
    }
    case DOCUMENT_CHIP_NODE: {
      // A Document the User named: its name, as text, or withheld label when walled (#4915).
      const name = options.withheldDocumentChip?.(child) ?? stringAttribute(child, "name");
      if (name) add({ kind: "text", text: name, marks: NO_MARKS });
      break;
    }
    default: {
      // Inline content this version doesn't know: its text.
      const text = plainText(child);
      if (text) add({ kind: "text", text, marks: NO_MARKS });
    }
  }
}

function readFigure(
  attributes: CalculatedFigureAttributes,
  doc: Y.Doc | null,
  options: ReadOptions,
): Inline {
  const { figure } = attributes;
  const sources = calculatedSources(attributes, doc);
  // A figure that names an Analysis whose record the Note no longer keeps reads as its value, and
  // an export says its saved inputs aren't available, as the editor does (#2378).
  if (figure.analysis && !sources.analysis)
    return { kind: "figure", figure, sources: null, analysis: null };
  return {
    kind: "figure",
    figure,
    sources: labelledCitations(sources).map(({ label, citation }) => {
      const raw = { ...citation } as Record<string, unknown>;
      return {
        label,
        citation,
        work: options.citedWork ? options.citedWork(raw) : citedWork(raw),
      };
    }),
    analysis: sources.analysis?.title ?? null,
  };
}

/** What a citation style needs of a Citation: its Document, its Location and the version quoted. */
export function citedWork(attributes: Record<string, unknown>): CitedWork {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
  return {
    documentId: text(attributes.documentId),
    documentName: text(attributes.documentName),
    location: citationLocation(attributes),
    contentHash: text(attributes.contentHash),
  };
}

/** Drops the space the editor keeps before a Citation (see `ReadOptions.trimBeforeCitation`). */
export function trimTrailingSpace(content: Inline[]): void {
  const last = content.at(-1);
  if (last?.kind !== "text") return;
  const text = last.text.replace(/[ \t ]+$/, "");
  if (text) content[content.length - 1] = { ...last, text };
  else content.pop();
}

function stringAttribute(element: Y.XmlElement, name: string): string {
  const value = element.getAttribute(name);
  return typeof value === "string" ? value : "";
}

/**
 * A Block's words, as search reads them: each paragraph, heading, list item or
 * cell on a line of its own, so words of two lines never run together, and a
 * footnote's text on the line after the one its marker is in. What a Proposal
 * adds is left out, as everywhere; `isGiven`, what the User left out of what an AI is given too.
 */
export function blockText(element: Y.XmlElement, isGiven = false): string {
  const lines: string[] = [];
  const visit = (node: Y.XmlElement) => {
    if (proposedOnly(node) || (isGiven && leftOut(node))) return;
    const children = node.toArray();
    if (!hasTextChild(children)) {
      for (const child of children) if (child instanceof Y.XmlElement) visit(child);
      return;
    }
    lines.push(plainText(node));
    for (const child of children) {
      if (child instanceof Y.XmlElement && child.nodeName === FOOTNOTE_NODE && !proposedOnly(child))
        lines.push(plainText(child, true));
    }
  };
  visit(element);
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join("\n");
}

/** An object's keys but those `drop` names, in one order, its values the same way, for one text of it. */
function sortedWithout(value: unknown, drop: (key: string) => boolean = () => false): unknown {
  if (Array.isArray(value)) return value.map((each) => sortedWithout(each));
  if (!isRecord(value)) return value;
  return Object.keys(value)
    .filter((key) => !drop(key))
    .sort()
    .map((key) => [key, sortedWithout(value[key])]);
}

function nodeWithoutChecks(node: unknown): unknown {
  if (node instanceof Y.XmlText) {
    const runs: { insert: unknown; marks: string }[] = [];
    for (const run of node.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      const marks = JSON.stringify(sortedWithout(run.attributes ?? {}, isCheckKey));
      const insert = run.insert instanceof Y.AbstractType ? run.insert.toJSON() : run.insert;
      const last = runs.at(-1);
      // A check's mark splits a run where it starts and ends: without it, the run is one again.
      if (
        last &&
        last.marks === marks &&
        typeof last.insert === "string" &&
        typeof insert === "string"
      )
        last.insert += insert;
      else runs.push({ insert, marks });
    }
    return runs;
  }
  if (!(node instanceof Y.XmlElement)) return null;
  return [
    node.nodeName,
    sortedWithout(node.getAttributes(), isCheckKey),
    node.toArray().map(nodeWithoutChecks),
  ];
}

/**
 * A Note's whole content as one text (#3751): every Block with its attributes, every run with its
 * marks, an empty table cell as one. Only a check's results are left out, so a Note that was only
 * checked reads the same.
 */
export function contentWithoutChecks(blocks: Y.XmlFragment): string {
  return JSON.stringify(blocks.toArray().map(nodeWithoutChecks));
}

/** The start of a Mind's text, Block by Block, at least `length` characters of it when it has them. */
export function textStart(blocks: Y.XmlFragment, length: number): string {
  let text = "";
  for (const block of blocks.toArray()) {
    if (text.length >= length) break;
    if (block instanceof Y.XmlElement) text += `${blockText(block)}\n`;
  }
  return text;
}

/** The language a Mind is written in, told from its start as a Document's is. */
export const mindTextLanguage = (blocks: Y.XmlFragment): TextLanguage | null =>
  detectOwnLanguage(textStart(blocks, LANGUAGE_SAMPLE).slice(0, LANGUAGE_SAMPLE));

/**
 * All the text in an element, without marks or structure. A footnote's text
 * isn't part of the line its marker is in, so it is left out, unless `footnotes`.
 */
export function plainText(
  element: Y.XmlElement | Y.XmlText,
  footnotes = false,
  options?: PlainTextOptions,
): string {
  if (element instanceof Y.XmlText) {
    return (element.toDelta() as Run[])
      .map((run) =>
        typeof run.insert === "string" && !hasMarkIn(PROPOSAL_INSERT_MARK, run.attributes)
          ? run.insert
          : "",
      )
      .join("");
  }
  if (!footnotes && element.nodeName === FOOTNOTE_NODE) return "";
  if (element.nodeName === CALCULATED_FIGURE_NODE) {
    return options?.figureText
      ? options.figureText(element)
      : figureShownText(element.getAttributes());
  }
  if (element.nodeName === WORD_ATOM_NODE || element.nodeName === WORD_BLOCK_NODE) {
    return wordAtomText(readWordAtom(element.getAttributes() as Record<string, unknown>));
  }
  // A Document chip is the User's words for a Document: its name is part of the line.
  if (element.nodeName === DOCUMENT_CHIP_NODE)
    return options?.withheldDocumentChip?.(element) ?? stringAttribute(element, "name");
  return element
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText || (child instanceof Y.XmlElement && !proposedOnly(child))
        ? plainText(child, footnotes, options)
        : "",
    )
    .join("");
}
