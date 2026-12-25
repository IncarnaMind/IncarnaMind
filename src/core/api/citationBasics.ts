import type { TagColour } from "../../shared/tagColours";
import type { DocumentGroupAssignment } from "../library/types";

/** How many days deleted things wait in Recently deleted before they are deleted permanently. */
export const RECENTLY_DELETED_DAYS = 30;

/**
 * What deleting puts in Recently deleted. A conversation is the assistant's (ADR-0017); a Folder is
 * an in-app one; a Canvas is a page an outside agent published (#3406).
 */
export const DELETED_KINDS = [
  "mind",
  "conversation",
  "document",
  "folder",
  "tag",
  "canvas",
] as const;

export type DeletedKind = (typeof DELETED_KINDS)[number];

export interface DeletedRef {
  kind: DeletedKind;
  id: string;
}

/** A Note whose Meeting's audio was deleted, its day over, while the Note waited in Recently deleted. */
export interface ExpiredAudio {
  mindId: string;
  /** A voice memo, recorded rather than a call. */
  memo: boolean;
  /** Its Transcript came back with it. */
  transcript: boolean;
}

/** What a restore couldn't bring back as it was. */
export interface RestoreResult {
  /**
   * The Notes whose Meeting came back without the audio it had kept: it was no longer on this
   * computer, deleted by an earlier version with the Note, or by something outside IncarnaMind.
   */
  audioLost: string[];
  /**
   * The Notes whose Meeting came back without its audio because its day ended while the Note
   * waited in Recently deleted, and it was deleted then, as any Meeting's audio is (#1253).
   */
  audioExpired: ExpiredAudio[];
  /** Folders that came back to the top level because the Folder they were in is still deleted. */
  toTopLevel?: string[];
}

/** What Undo of a Restore puts back in Recently deleted: an item, at the time it was deleted before it came back. */
export interface DeletedAgainRef extends DeletedRef {
  /** ISO 8601, UTC. */
  deletedAt: string;
}

/**
 * What a deleted Folder held: its Documents, as they were filed, its Minds and its
 * conversations. Restoring it puts back each one still in no Folder.
 */
export interface FolderDeletion {
  assignments: DocumentGroupAssignment[];
  mindIds: string[];
  conversationIds: string[];
}

/** A Tag's name, description and colour: what the User sees of it. */
export interface TagAsShown {
  name: string;
  description: string;
  colour: TagColour;
}

/**
 * Whether a Tag was the User's before an edit or a merge made it so, to put back with its Undo:
 * only while the Tag still shows what the change left.
 */
export interface TagSourceRevert {
  madeByUser: boolean;
  /** What the Tag showed when the change finished; a Tag changed since keeps its source. */
  expected: TagAsShown;
}

/**
 * Where a Citation's check stands. The check compares the model's quote with
 * the text of the cited Units (its Location: one or two pages, slides,
 * sections, blocks of rows or of lines; see src/shared/units.ts), once, when
 * the Answer finishes. "found" means the quote is there, not that it supports
 * the sentence.
 * - "checking": the Answer is still being written, or, once it ends, its sentence is judged.
 * - "found", "not-found": see `checkReason` for why it wasn't found.
 * - "cant-check": there is no text to look in (see `checkReason`).
 * - "not-checked": an Answer's sentence whose judgement couldn't run (no model the chat flow may
 *   use now, no verdict, an error) or was stopped (#2311): its Citation shows neither found nor a
 *   problem until Check again judges it.
 * - "unsupported", "contradicted": the verdict of checking the claim itself against
 *   the Documents, not only its quote (`verdict` says what the evidence says). An Answer in the
 *   assistant has each cited sentence judged so after it ends, on the chat flow, its tables' rows
 *   too (#2311): "found" then also means supported. A sentence showing a Calculated figure is
 *   judged by the figure's Calculation check instead, so its "found" means the quote is there.
 */
export type CitationCheck =
  | "checking"
  | "found"
  | "not-found"
  | "cant-check"
  | "not-checked"
  | "unsupported"
  | "contradicted";

export type CitationCheckReason =
  | "screen-deleted"
  /** Not found: the quote isn't in the text of the cited Units (pages, slides…). */
  | "quote-not-on-pages"
  /** Not found: the words the Answer put in quotation marks aren't in the text of the cited Units (#483). */
  | "quoted-words-not-on-pages"
  /** Not found: the cited Units aren't all among the Units of the cited Passage. */
  | "pages-outside-passage"
  /** Not found: a Citation covers one Unit, or two consecutive ones of one sheet, at most. */
  | "too-many-pages"
  /**
   * Not found: words selected in a Document are in several places, and the words around them
   * don't tell which (`citeSelection`, #101).
   */
  | "in-several-places"
  /** Can't check: the cited Units have no text, e.g. scanned pages. */
  | "no-text"
  /**
   * Can't check: the area the User selected on a page holds no text, so the Citation points at a
   * picture (#118).
   */
  | "picture"
  /** Can't check: the quote covers a word the text recognition may have misread (#535). */
  | "unsure-word"
  /** Can't check: the cited sheet is hidden in the workbook, and its hidden sheets aren't read (#2338). */
  | "hidden-sheet"
  /** Can't check: the Word file hides the cited words, and hidden text isn't read (#5198). */
  | "hidden-text"
  /** Can't check from this Note: the Document stays inside a walled Folder. */
  | "kept-inside"
  /** Can't check: the Document was deleted. */
  | "document-removed"
  /** Not checked: judging the Answer's sentences reached its own limit before this one's (#2311). */
  | "answer-limit"
  /** Not checked: judging the Answer's sentences reached the monthly cap before this one's (#2311). */
  | "monthly-limit"
  /**
   * Not checked: the Answer's own limit kept this sentence's batch below the room the model needed
   * to finish it, and its reply was cut short (#2962).
   */
  | "answer-limit-unfinished"
  /** Not checked: the monthly cap kept this sentence's batch below that room, as above (#2962). */
  | "monthly-limit-unfinished"
  /**
   * Not checked: the model that wrote the Answer runs on this computer and is too small to judge
   * its sentences, so their check never ran (#2375).
   */
  | "small-model"
  /**
   * Not checked: a help button's press reads no other call (#3005), so a Citation of another
   * call's Transcript its reply keeps is never checked, whatever its quote's check gave.
   */
  | "other-call";

/** Every check reason, for reading one the app didn't write: a value outside these is no reason. */
export const CITATION_CHECK_REASONS = [
  "screen-deleted",
  "quote-not-on-pages",
  "quoted-words-not-on-pages",
  "pages-outside-passage",
  "too-many-pages",
  "in-several-places",
  "no-text",
  "picture",
  "unsure-word",
  "hidden-sheet",
  "hidden-text",
  "kept-inside",
  "document-removed",
  "answer-limit",
  "monthly-limit",
  "answer-limit-unfinished",
  "monthly-limit-unfinished",
  "small-model",
  "other-call",
] as const satisfies readonly CitationCheckReason[];

/** Where a Question is asked: its Note, else its conversation; null for none. */
export interface TurnPlace {
  mindId: string | null;
  conversationId: string | null;
}

/**
 * A Citation looked for again for a Note or conversation outside the walled Folder that keeps its
 * Document (#1934): nothing was read, so nothing is known of the new version, and the result it
 * was made with stands.
 */
export interface CitationKeptInside {
  /** The walled Folder's name. */
  keptInside: string;
}

/** Words the User selected in a Document's viewer, on one of its Units (`citeSelection`). */
export interface SelectedPart {
  /** The Unit they are on, from 1: a PDF's page. Null where the viewer doesn't know it. */
  unit: number | null;
  /** As the viewer shows them, a line break between lines. */
  text: string;
  /**
   * How many of the Unit's lines with text come before and after them: a
   * running header or footer sits at a page's edge.
   */
  linesBefore?: number;
  linesAfter?: number;
  /**
   * The Document's words right before the first part, and after the last, as
   * the viewer shows them: they tell one place of the same words from another.
   */
  before?: string;
  after?: string;
}

/** A colour a highlight is drawn in, in the order the colours are offered. */
export type AnnotationColour = "yellow" | "green" | "blue" | "pink" | "purple";

export const ANNOTATION_COLOURS: readonly AnnotationColour[] = ["yellow", "pink", "purple"];

/** Where an annotation came from: the User, in the viewer, or the PDF file itself. */
export type AnnotationSource = "user" | "file";

/** What changes on an annotation: its note and its colour, each left out when unchanged. */
export interface AnnotationEdit {
  note?: string | null;
  colour?: AnnotationColour;
}

/** Which annotations to collect: a Document's, a Folder's (with its sub-Folders'), or one colour's. */
export interface AnnotationsIn {
  documentId?: string;
  folderId?: string;
  colour?: AnnotationColour;
}

export interface CitePassageInput {
  passageId: string;
  /** The User's text: the Passage's sentence holding most of its words becomes the quote. */
  text: string;
}

/** At most this many `AskedQuote`s go with a Question: each brings the Passages of its pages. */
export const MOST_ASKED_QUOTES = 10;

/** A sheet range's cells as its chip and its table show them: its header row first, when the sheet has one. */
export interface AskedTable {
  header: string[] | null;
  rows: string[][];
  /** The rows' names from the sheet's first column, for the chip's preview; not the cells it adds or copies. */
  rowLabels?: string[];
}

/** A picture the User picked on a page (`AskedQuote.picture`), kept as a `data:` URL, and its size in pixels. */
export interface AskedPictureData {
  src: string;
  width: number;
  height: number;
}

/** What the User picked in a viewer to ask about (#118), with words being the usual one (#101). */
export type AskedPick = "rows" | "slide" | "area";

/**
 * Text kept of a Document that left the index with its Linked folder: the
 * Units of one version that Citations pointed to when the folder was
 * unlinked. Kept so the Citations that quote it can still be checked (see
 * `citationState` in src/shared/citations.ts), until no Citation quotes it.
 */
export interface KeptCitationText {
  documentId: string;
  /** The version it is of. */
  contentHash: string;
  /** The numbers of the Units kept (pages, slides…), from 1, in order. */
  units: number[];
}

/** At most this many consecutive Units (pages, slides…) per Citation (the Location rule). */
export const MAX_CITED_PAGES = 2;

/**
 * Where in a Document a Citation points, as its short label shows it
 * (ADR-0011), stored with it so the label still reads after the Document is
 * gone. Language-neutral: the label is worded when shown ("p. 4", "slide 4",
 * "Revenue, rows 12–14", "§ 2.1 Sensitivity", "§ 2 Costs, comment by
 * Reviewer", "lines 120–134").
 * - "page", "slide": the cited pages or slides. A PDF's `printed` names the
 *   first and last page as they call themselves ("xii", "68") when that
 *   isn't their number in the PDF; `from` and `to` stay the PDF's, which
 *   open the viewer (#901).
 * - "rows": the rows the quote covers in a sheet (a CSV's has no name), or
 *   the cited block's when it wasn't found.
 * - "section": the heading of the section the quote sits under; null before
 *   the first heading. `start`: the quote is before the first heading of a
 *   Document that has headings, the only null heading that names a place.
 *   `notes`: a Word file's footnotes and endnotes.
 *   `comment`: the quote is in a Word comment anchored in that section, by
 *   its author (null when the file names none) (#76). `paragraphs`: in a
 *   web page, the paragraphs of the section the quote covers, from 1 (#261);
 *   in a Word file with no headings, its paragraphs, from the start of the file.
 * - "lines": the lines the quote covers, or the cited block's.
 * - "time": in a Transcript, from the start of the cue the quote starts in to
 *   the end of the one it ends in, in ms from the Transcript's start (#136);
 *   `speaker`: who said the cue it starts in, where the Transcript says (#941).
 */
/**
 * A region of a cited Unit: a rectangle by its top left corner, as fractions
 * of the Unit's width and height, so it holds at any zoom or window size
 * (#118).
 */
export interface CitedArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What an annotation was made from, kept so a new version of its Document finds its words again. */
export interface AnnotationAnchor {
  parts: SelectedPart[];
  /** The region of a Unit a highlight marks, not only its words (#118). */
  area?: CitedArea;
  /** The Unit the region is on, from 1. */
  unit?: number | null;
  /** The words just before and after a region of a picture, where the view names no Unit. */
  around?: { before?: string; after?: string };
}

/** A highlight the User makes, or a note under it, from words they selected (`createAnnotation`). */
export interface CreateAnnotationInput {
  documentId: string;
  parts: SelectedPart[];
  colour: AnnotationColour;
  /** The note to write with it, when "Add a note…" made it. */
  note?: string | null;
  /** The region of a Unit the User marked (#118): a highlight may mark an area, not only words. */
  area?: CitedArea;
  /** The Unit the region is on, from 1. */
  unit?: number | null;
  /** The words just before and after a region of a picture, where the view names no Unit. */
  around?: { before?: string; after?: string };
}

/** A Location that may hold the region the User selected on its Unit (#118). */
export interface MaybeArea {
  /** The area the User picked, when the Citation cites a figure rather than words. */
  area?: CitedArea;
}

/**
 * Where a check's Library facts come from, in the scope chip's words (#2525): the whole Library,
 * every Document but the walled Folders a Note outside them leaves out, or a Search scope by the
 * name its first Folder, Tag or Document has and how many more it names.
 */
export type LibrarySource =
  | { kind: "library" }
  | { kind: "left-out"; folders: number }
  | { kind: "scope"; name: string; more: number };

/** A stretch of words, and whether the Document has it where the Answer's quoted words were looked for. */
export interface QuotedPiece {
  text: string;
  found: boolean;
}

/**
 * Words an Answer put in quotation marks that aren't in the text its Citation
 * points to (#483), for the card to set beside the Document's own: each in
 * pieces, so the card washes what matches and what doesn't.
 */
export interface QuotedWords {
  /** The Answer's words, whole; the pieces the Document doesn't have are `found: false`. */
  answer: QuotedPiece[];
  /** The Document's words nearest them, the matching stretch `found: true`; null when none is near. */
  closest: QuotedPiece[] | null;
  /**
   * The Answer's quote in the Document's own marks, where the two differ only in the kind of
   * their quotation marks (#2605): what Use the Document's wording puts in the sentence. The
   * quote's other characters are its own, so only its marks change. Absent for any other
   * difference, which the card offers nothing for.
   */
  documentWording?: string;
}

/** Words in quotation marks that are a cited Document's name, or a part of it: a name, not a quote (#2504). */
export interface QuotedName {
  name: string;
}
