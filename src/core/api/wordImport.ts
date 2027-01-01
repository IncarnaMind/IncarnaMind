import type { SavedExport, SavedFile, UnnamedSources } from "./exports";

/** What saving a comparison table as an Excel workbook did (`CoreApi.saveComparisonExport`). */
export type SavedComparisonExport =
  /** Saved, with how many of the workbook's Citations aren't "Quote found", which the result line says. */
  | {
      status: "saved";
      file: SavedFile;
      unverifiedCitations: number;
      /** The columns the file leaves out, for the app to say so. */
      hiddenColumns: number;
      unnamedSources?: UnnamedSources;
    }
  | Exclude<SavedExport, { status: "saved" }>;

/**
 * What a Mind imported from a Word file (#104) keeps as it is: content the
 * editor can't represent, shown in place, never edited inside, which export
 * writes back as the original XML (#105). `WORD_ATOM_NODE` sits inside a
 * paragraph's text (a field, a content control, a text box, a bookmark…),
 * `WORD_BLOCK_NODE` is a Block of its own (a block content control, a nested
 * table, a header or footer). Both hold `WordAtomAttributes`.
 */
export const WORD_ATOM_NODE = "wordAtom";

export const WORD_BLOCK_NODE = "wordBlock";

/** A picture in a paragraph's text, as Tiptap names it: a .docx's inline pictures (#104). */
export const IMAGE_NODE = "image";

/**
 * A picture the User pasted or dropped into a Note (#1937): a Block of its
 * own, kept as a `data:` URL of the Note's data (the app's
 * Content-Security-Policy allows no other kind), resized to fit, with the alt
 * text the User writes for it. Unlike an `IMAGE_NODE` it sits between Blocks,
 * never inside a paragraph's text.
 */
export const PICTURE_NODE = "picture";

/**
 * What a kept-as-is atom is. Bookmarks, other ranges (a comment's, an
 * editing permission's, a move's) and column breaks are invisible; a section
 * break is a line across the text; the rest show their text, or a mark of
 * their own. "pageBreak", "footnote" and "endnote" are what a Note imported
 * before #746 holds until it is converted (`PAGE_BREAK_NODE`, `FOOTNOTE_NODE`),
 * and a note the Note's footnote can't hold (a table, someone's tracked
 * change) stays one. "hidden" is a run of hidden text in the check of a Word
 * file, whose words no check reads (#5198); a Note reads them as text.
 */
export type WordAtomKind =
  | "field"
  | "control"
  | "textBox"
  | "shape"
  | "smartArt"
  | "chart"
  | "picture"
  | "object"
  | "equation"
  | "symbol"
  | "footnote"
  | "endnote"
  | "comment"
  | "insertion"
  | "deletion"
  | "hidden"
  | "bookmark"
  | "range"
  | "sectionBreak"
  | "pageBreak"
  | "columnBreak"
  | "table"
  | "header"
  | "footer"
  | "other";

export interface WordAtomInfo {
  author?: string;
  /** As the file has it, ISO 8601. */
  date?: string;
  /** A field's type, the first word of its instruction: "DATE", "REF", "TOC". */
  field?: string;
  /** Shown on a line of its own: a display equation, a drawing in a paragraph by itself. */
  display?: boolean;
  /** A content control nobody filled in, or a change that holds one: its text is the prompt. */
  prompt?: boolean;
  /** A drop-down: its words are one of its own choices (#5137). */
  choice?: boolean;
  /** In the check of a file, the hidden words in it, which `label` leaves out (#5198). */
  hidden?: string;
  /** A bookmark's name. */
  name?: string;
  /**
   * For a Block kept as is that the file draws as paragraphs (a table of
   * contents, a field over several paragraphs): each line's paragraph look,
   * by its key in the Mind's Word look, so the look draws it at the file's height.
   */
  looks?: string[];
}

/**
 * The attributes of a kept-as-is atom (`WORD_ATOM_NODE`, `WORD_BLOCK_NODE`).
 *
 * `source` says where its XML is in the Mind's stored Word package
 * (`WordFileInfo.part` unless it names a part): an element by its qualified
 * name and its place among the elements of that name in the part, from 0, in
 * document order, nested ones and those in `mc:Fallback` counted ("w:sdt#3"),
 * or a run of elements from one to another ("w:r#40..w:r#44", a field), or a
 * whole part ("word/header1.xml").
 */
export interface WordAtomAttributes {
  kind: WordAtomKind;
  /** What it shows: a field's result, a control's text, a footnote's number. */
  label: string;
  /** Its text, read for Questions and search: a text box's, a comment's, a footnote's. */
  text: string;
  source: string | null;
  /**
   * What the file has at its place, as the import found it (#746): a hash of
   * its XML there, which no later import reads otherwise, so export tells the
   * file's own atom from a copy. Null for one imported before it was recorded.
   */
  hash: string | null;
  /** More about it: a change's or a comment's author and date, a field's type. */
  info: WordAtomInfo | null;
}

/**
 * Why a Word file isn't imported, said before any Mind is made:
 * - "legacy": a Word 97–2003 file (.doc);
 * - "macros": a macro-enabled file (.docm): IncarnaMind never runs macros;
 * - "encrypted": protected with a password;
 * - "strict": saved as Strict Open XML;
 * - "damaged": not a Word document that can be read (a broken package or XML);
 * - "too-large": over the size limits for Office files (ADR-0011, #77);
 * - "unreadable": the file couldn't be read (moved, or not allowed).
 */
export type WordRefusalReason =
  | "legacy"
  | "macros"
  | "encrypted"
  | "strict"
  | "damaged"
  | "too-large"
  | "unreadable";

/** Whose document an imported Word file is: someone else's makes its Blocks third-party text (#78). */
export type WordOrigin = "own" | "someone-else";

/** What the import screen needs to know about a Word file before it is imported (`checkWordFile`). */
export interface WordFileCheck {
  /** The file's name, as the User sees it ("Lease, draft 4.docx"). */
  fileName: string;
  /** Why it can't be imported; null when it can. */
  refusal: WordRefusalReason | null;
  /**
   * Whether the LibreOffice on this computer could convert it to .docx (#104),
   * found by IncarnaMind, never bundled or downloaded. False for a file that
   * isn't one it converts.
   */
  canConvert: boolean;
  /**
   * What the import screen starts on: someone else's when the file carries tracked changes or
   * comments other than a check's, unless the User's own Note has it.
   */
  origin: WordOrigin;
  /** Who wrote its tracked changes and comments, a check's comments left out, in the order they first appear. */
  authors: string[];
  /** Its tracked changes, of every kind (paragraph marks, formatting and moves too). */
  changes: number;
  comments: number;
  /**
   * An earlier file of the same name imported into the same Folder whose original is a
   * Document (#720), which this one can become a new version of; null for none.
   */
  earlierDraft: { documentId: string; name: string } | null;
}

/** Why an old Office, WPS or Word 97–2003 file couldn't be converted (#762). */
export type OfficeConversionProblem =
  /** No LibreOffice was found on this computer: never bundled or downloaded by IncarnaMind. */
  | "unavailable"
  /** IncarnaMind doesn't convert a file of this kind. */
  | "unsupported"
  /** LibreOffice failed, or took too long: the original is unchanged. */
  | "failed";

/** A .doc converted to a .docx copy the import screen can read (#104). */
export type WordConversionResult =
  | { outcome: "converted"; path: string; name: string }
  | { outcome: "problem"; problem: OfficeConversionProblem };

export interface ImportWordFileInput {
  /** The .docx's absolute path. */
  path: string;
  origin: WordOrigin;
  /** The Folder to make the Mind in; none, or null: Not in a Folder. */
  folderId?: string | null;
  /**
   * Also adds the original file to the Library as a Document, in the Mind's Folder, so
   * Answers can cite it (#720). Absent: false, the Mind alone.
   */
  addOriginal?: boolean;
  /**
   * With `addOriginal`, makes the file a new version of this Document (the check's
   * `earlierDraft`) instead of a Document of its own; one that can't take it is added as new.
   */
  newVersionOf?: string | null;
}

/**
 * How a Word file numbers its footnotes and endnotes (#746), from its
 * settings: Word's number format ("decimal", "lowerRoman", "chicago"…) and
 * the number the first one takes.
 */
export interface WordNoteNumbering {
  footnote: { format: string; start: number };
  endnote: { format: string; start: number };
}

/**
 * A kind of tracked change a Word import keeps as is (#108): a change to a
 * run's or a paragraph's formatting, a paragraph mark added or removed
 * without its paragraph's text, a move, a table row's or cell's change, or
 * an insertion or deletion holding more than text (a field, a picture, a
 * note's mark).
 */
export type KeptChangeKind = "format" | "paragraphMark" | "move" | "row" | "cell" | "content";

/**
 * What a Word import did with the file, by count, so nothing is dropped
 * without a word: what became editable, and what is kept as is, by kind.
 */
export interface WordImportReport {
  paragraphs: number;
  headings: number;
  listItems: number;
  tables: number;
  images: number;
  links: number;
  kept: Partial<Record<WordAtomKind, number>>;
  /** Tracked changes, of every kind, and comments, whoever made them. */
  changes: number;
  comments: number;
  sections: number;
  /**
   * Someone's tracked changes that can't be accepted or rejected here, by
   * kind: they stay in the file as they are, for Word to resolve (#108).
   * Absent on reports from before #108.
   */
  keptChanges?: Partial<Record<KeptChangeKind, number>>;
  /** Footnotes, endnotes and page breaks made the Note's own (#746); absent on reports from before. */
  footnotes?: number;
  endnotes?: number;
  pageBreaks?: number;
  /** Citations restored from a Word file IncarnaMind saved (#109); absent when the file held none. */
  citations?: {
    restored: number;
    changed: number;
    unknown: number;
    /** Marks naming a Document the Note may not read. */
    outOfReach: number;
    tracked: number;
    /** Citations the file was saved with whose footnotes are no longer in it; absent when none is known (#4949). */
    missing?: number;
  };
}

/**
 * The name of the Y.Map, beside the Blocks of a Mind imported from a Word
 * file, that says what it was imported from (see src/shared/wordFiles.ts):
 * the file (`WordFileInfo`), how far the import has got
 * (`WordImportProgress`), and what it did (`WordImportReport`).
 */
export const MIND_WORD_FIELD = "word";

/**
 * The name of the Y.Map that says which paragraph or table of the stored Word
 * package each of the Mind's nodes was imported from, by node id
 * (`WordSource`), for export to write into the original (#105).
 */
export const MIND_WORD_SOURCES_FIELD = "wordSources";

/** The Word file a Mind was imported from. Its package is kept in the data folder by `sha256`. */
export interface WordFileInfo {
  /** As the User named it, with its extension. */
  name: string;
  sha256: string;
  size: number;
  /** The package's main document part: "word/document.xml". */
  part: string;
  /** The Document the original was also added as (#720); null or absent: none. */
  documentId?: string | null;
}

/** How far an import has got, in top-level Blocks. While `done` is under `total`, the Mind can't be edited. */
export interface WordImportProgress {
  done: number;
  total: number;
  /** It has stopped, and waits for the User to try again or remove it (#5195). */
  stopped?: true;
}

/**
 * A Y.Map beside the Blocks of a Mind imported from Word, holding the file's
 * styles (`WordLook`) once each; Blocks and text name them by key.
 */
export const MIND_WORD_LOOK_FIELD = "wordLook";

/** On paragraphs, headings, tables and cells: a key in the Mind's `WordLook`. */
export const WORD_LOOK_ATTRIBUTE = "wordLook";

/** A mark on text whose attribute `k` is a key in `WordLook.runs`. */
export const WORD_RUN_MARK = "wordRun";

/** A mark on each tab character of a Word file's text, so each is drawn to its tab stop. */
export const WORD_TAB_MARK = "wordTab";

/**
 * On paragraphs and headings: how the User formatted the paragraph
 * (`ParagraphFormat`), over its Word look and the Mind's style. A Word file's
 * direct paragraph formatting is read into it too, so export writes it back
 * as the file's own `w:pPr`.
 */
export const PARAGRAPH_FORMAT_ATTRIBUTE = "paragraphFormat";

/** Text in a colour (`color`, hex "RRGGBB"); without it, text is in the automatic colour. */
export const TEXT_COLOR_MARK = "textColor";

/** Text in a font (`family`, as the system names it); without it, in its paragraph's. */
export const TEXT_FONT_MARK = "textFont";

/** Text in a size (`size`, in points); without it, in its paragraph's. */
export const TEXT_SIZE_MARK = "textSize";

export const SUPERSCRIPT_MARK = "superscript";

export const SUBSCRIPT_MARK = "subscript";

export interface WordBorder {
  /** As Word names it: "single", "double"… */
  style: string;
  width: number;
  /** Null for automatic. */
  color: string | null;
  space: number;
}

export interface WordRunLook {
  font?: string;
  eastAsia?: string;
  size?: number;
  color?: string;
  /** As Word names it: "yellow"… */
  highlight?: string;
  shade?: string;
  bold?: true;
  italic?: true;
  /** As Word names it: "single", "dotted"… */
  underline?: string;
  strike?: true;
  doubleStrike?: true;
  caps?: true;
  smallCaps?: true;
  vertical?: "superscript" | "subscript";
  letterSpacing?: number;
  widthPercent?: number;
  hidden?: true;
}

export interface WordTabStop {
  at: number;
  align: "left" | "center" | "right" | "decimal" | "bar";
  leader: "none" | "dot" | "hyphen" | "underscore" | "heavy" | "middleDot";
}

export type WordBorders<Side extends string> = Partial<Record<Side, WordBorder>>;

export interface WordParagraphLook {
  /**
   * The run look of the paragraph's text that has no `WORD_RUN_MARK`: the
   * most common one, or the paragraph mark's when there is no text. Marking
   * only the text that differs keeps long files quick to open. Never one
   * that is underlined, struck, highlighted, shaded or raised: drawn on the
   * paragraph, those would cover text that doesn't have them.
   */
  run?: string;
  /** The paragraph look Enter gives the paragraph after, when the style names another (`w:next`). */
  next?: string;
  /**
   * The size, in points, a character indent of the paragraph's own
   * (`ParagraphFormat.firstLineChars`) is measured in: its style's, as Word
   * draws it. Without it, the paragraph's text size.
   */
  characterSize?: number;
  align?: "left" | "center" | "right" | "justify" | "distribute";
  left?: number;
  right?: number;
  /** Negative for a hanging indent. */
  firstLine?: number;
  before?: number;
  after?: number;
  /** "auto": a multiple of the font's line height; "exact" and "atLeast": a height. */
  line?: { rule: "auto" | "exact" | "atLeast"; value: number };
  /** No space between paragraphs of the same style. */
  contextual?: true;
  tabs?: WordTabStop[];
  shade?: string;
  borders?: WordBorders<"top" | "bottom" | "left" | "right" | "between">;
  keepNext?: true;
  keepLines?: true;
  pageBreakBefore?: true;
  widowControl?: boolean;
  /** Off: the paragraph's lines keep their own height on a document grid (`w:snapToGrid`). */
  snapToGrid?: false;
}

/**
 * Lengths are in points, which a Mind draws in proportion to its text size
 * (its body text is 11 pt, as Word export writes it; a Word file's, its own).
 * What is left out is as the paragraph's look or the Mind's style has it.
 */
export interface ParagraphFormat {
  align?: "left" | "center" | "right" | "justify" | "distribute";
  left?: number;
  right?: number;
  /** Negative for a hanging indent. */
  firstLine?: number;
  /**
   * The first line's indent in characters of the paragraph's text, as Word
   * keeps it (`w:firstLineChars`, in hundredths); negative for a hanging
   * indent. It wins over `firstLine`.
   */
  firstLineChars?: number;
  before?: number;
  after?: number;
  line?: WordParagraphLook["line"];
}

export interface WordWidth {
  value: number;
  unit: "pt" | "percent";
}

export interface WordTableLook {
  width?: WordWidth;
  align?: "left" | "center" | "right";
  indent?: number;
  borders?: WordBorders<"top" | "bottom" | "left" | "right" | "insideH" | "insideV">;
  /** Cell padding, unless a cell has its own. */
  margins?: Partial<Record<"top" | "bottom" | "left" | "right", number>>;
  /** Column widths as given, whatever the text in them. */
  fixed?: true;
  columns?: number[];
}

export interface WordCellLook {
  width?: WordWidth;
  shade?: string;
  borders?: WordBorders<"top" | "bottom" | "left" | "right">;
  vertical?: "top" | "center" | "bottom";
  margins?: Partial<Record<"top" | "bottom" | "left" | "right", number>>;
  noWrap?: true;
}
