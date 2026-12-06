/**
 * What the processing worker does with each job. A processing job turns a
 * Document's file into Passages, and reads its creation date and title. A metadata job
 * reads only those: no text is extracted and nothing is
 * embedded. Each reads the file where the User keeps it, once, and hashes
 * what it read, so what it gives is always of the version recorded with it,
 * even if the file changes meanwhile. It never touches the database; the
 * core writes the result.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pageScale } from "../../shared/figures";
import type { TextUnit } from "../../shared/units";
import type { LogFields, PagePicture, PictureRead, RecognizedLine } from "../adapters";
import {
  WHOLE_TABLE_FILE_BYTES,
  WHOLE_TABLE_LIMITS,
  type WholeTableRead,
  workbookToWholeTable,
} from "../analysis/wholeFile";
import type {
  ContentKind,
  DocumentFailureReason,
  DocumentKind,
  FileProperties,
  UnreadParts,
} from "../api";
import {
  type FileMetadata,
  type FileReference,
  readReference,
  webPageReference,
  xmpProperties,
} from "../referenceRecords/read";
import { BOILERPLATE_PARAMETERS, stripBoilerplate } from "./boilerplate";
import { creationDate, ownDate, pdfDate, sheetYearText, w3cDate } from "./creationDate";
import { isBinary } from "./decode";
import { addDepositionAnchors, hasPrintedLines } from "./deposition";
import { ExtractionError, extractText, type PageReading, pdfMetadata } from "./extract";
import { readableText } from "./fileProperties";
import { officeProperties } from "./formats/coreProperties";
import { extractCsv } from "./formats/csv";
import { htmlTitleOf } from "./formats/html";
import { readWebPage, SAVED_PICTURE } from "./formats/web";
import { readWorkbook, workbookSheets } from "./formats/xlsx";
import { isPackageKind, packageSizeError } from "./formats/zip";
import { keywordText } from "./keywords";
import { joinCjkLineWraps } from "./lineWrap";
import { type BuiltPassage, buildPassages, buildPassagesWithOwn, ownTextAfter } from "./passages";
import type { FileAnnotation } from "./pdfAnnotations";
import { documentTitle } from "./title";
import { unreadMessage } from "./unreadMessage";
import type { PictureProblem } from "./web/pictures";

/**
 * The version of this pipeline: text extraction, Passage building, text
 * normalisation and keyword indexing. Bump it whenever any of them changes the
 * Passages or the index: Documents processed by an older version are
 * processed again at startup, going through the usual statuses.
 * 1: #25 (400/200 Passages, trigram index). 2: ADR-0009 (500/200 Passages,
 * normalised text, segmented keyword index, embeddings). 3: #30 (running
 * headers, footers and page numbers removed; page text stored for the
 * Citation check). 4: #31 (Passages built from whole lines, as the retrieval
 * prototype built them). 5: ADR-0011 (text stored as Units: Markdown by
 * section, plain text by blocks of lines; Word, PowerPoint, Excel and CSV
 * read). 6: ADR-0009's amendment (the keyword index reads traditional
 * Chinese characters as simplified ones; see `HAN_CURRENT_SINCE`). 7: #76
 * (a Word file's comments are read into the section their mark is in). 8:
 * #435 (a workbook's rows Units keep the number of each cell whose shown
 * text isn't that number written plainly). 9: #397 (a PDF's scanned pages
 * are read from their pictures; see `SCAN_CURRENT_SINCE`). 10: #756 (a saved
 * web page's pictures are read, their text in its section; see
 * `PICTURES_CURRENT_SINCE`). 11: #901 (a PDF's pages keep the name they
 * print, from its page labels or its headers and footers). 12: #1819 (a
 * scanned page's quarter-turn is normalized before it is read). 13: #740 (a
 * workbook records the hidden sheets and rows past the limit it left out).
 * 14: #1818 (PDF form fields are included in the pages' text). 15:
 * #2042 (a Document's name is in a keyword index of its own, not in each
 * Passage's row; see `NAME_INDEX_CURRENT_SINCE`). 16: #2110 (a PDF line break
 * beside CJK text or full-width punctuation is joined). 17: #2219 (a line the
 * page ended itself, such as a heading, keeps its break). 18: #1709 (explicit
 * deposition layouts keep their printed page and line anchors). 19: #1001 (a
 * PDF's page keeps the scale its running header wrote). 20: #2347 (a
 * workbook's rows Units keep each cell's formula beside its saved value, and
 * its first Unit its defined names and what of it wasn't read). 21: #2365 (a
 * Word section's headers and footers, and more forms of a scale, are read for
 * it). 22: #762 (pictures are read as scanned pages are; RTF and HTML files
 * are read). 23: #448 (the tables of a PDF's pages, a Word file's sections and a
 * deck's slides are kept with their Units as rows and columns; a Word table's
 * merged cells keep their columns; raised digits stay raised). 24: #1979 (a
 * workbook's rows Units name the rows the file strikes through or hides). 25:
 * #2620 (a Word file's, a deck's and a workbook's parts are read where its
 * package's relationships say they are, not only at their usual names). 26:
 * #2474 (a PDF page's raised footnote digit after an amount stays apart from
 * the amount, written as Unicode's superscript digit). 27: #2365 (a scale
 * marker reads a bracket's currency with its tail's scale and a Chinese
 * bracket's currency and scale, and a heading that only looks like a scale
 * states none). 28: #2426 (a web page's merged cells fill every column they
 * span, and a sheet's rows keep their blank cells at the end up to its last
 * column, so a table's rows line up with its heading row). 29: #3289 (a PDF
 * page larger than A4 with its own text is no longer read from its picture).
 * 30: #3412 (a workbook's formula that saved no result keeps its cell's number
 * format). 31: #3657 (a Markdown, RTF or HTML file with no headings numbers its
 * paragraphs, so a quote's Location names them). 32: #3288 (a PDF line beside
 * CJK text that stops well short of where its block's lines end, such as a
 * title or a heading with no full stop, keeps its break; one that reaches it
 * is joined, whatever the line under it). 33: #3962 (a CSV past the row or
 * cell limit records its cut rows in `unread_parts`, as workbooks do). 34:
 * #4032 (a text file's encoding is told from its bytes' evidence, and one whose
 * characters may be wrong records that in `unread_parts`; a file that is plainly
 * another kind than its name says is refused as misnamed). 35: #3989 (each
 * Passage's non-overlapping words are also indexed in `passages_own_fts`, see
 * `OWN_INDEX_CURRENT_SINCE`; Passages and Units themselves are unchanged).
 */
export const PROCESSING_VERSION = 35;

/**
 * Per kind, the oldest version whose Passages and Units are still what this
 * version would build: a Document processed by an older one is processed
 * again at startup. Version 5 changed nothing for PDFs, whose Passages
 * (and embeddings) stay as they are; version 6 changed no Passage or Unit;
 * version 7 changed only Word files', which gain their comments; version 8
 * only Excel workbooks', whose rows Units gain their cells' numbers; version 9
 * only PDFs' scanned pages, which `SCAN_CURRENT_SINCE` reads again; version
 * 10 only web pages with saved pictures, which `PICTURES_CURRENT_SINCE` reads;
 * version 11 only PDFs', whose pages gain their printed names and whose
 * Passages come out as they were; version 12 only PDFs' scanned pages, whose
 * orientation `SCAN_CURRENT_SINCE` reads again; version 13 only workbooks',
 * which record the hidden sheets and rows past the limit they left out, their
 * Units as they were; version 14 only PDFs', whose pages include form fields.
 * Version 15 changed no Passage or Unit, only the keyword index (see
 * `NAME_INDEX_CURRENT_SINCE`). Version 16 only PDFs', whose wrapped CJK lines
 * are joined while other text and embeddings stay as they are. Version 17 only
 * PDFs', whose breaks the page ended itself (a heading's, say) stay. Version 18
 * only PDFs' too: a deposition's explicit "Page N" layout over numbered lines
 * gains printed page and line anchors and keeps its "Page N" lines, which
 * cleanup took for running headers; other PDFs' pages come out as they were.
 * Version 19 only PDFs' as well: a page keeps the scale its running header
 * wrote ("(£'000)", "All figures in thousands") for a calculated figure (#1001).
 * Version 20 only workbooks', whose Units gain their formulas; their text,
 * Passages and embeddings come out as they were. Version 21 Word files' and
 * PDFs': a Word section keeps the scale its header or footer writes, and a
 * PDF's running header the forms the reader now knows ("(000 omitted)",
 * "金额（万）"), each as the Unit's scale marker; their text, Passages and
 * embeddings come out as they were (#2365). Version 22 adds the kinds of
 * Document from #762: a picture's one page read from it, and RTF and HTML
 * files read as text with their headings. No other kind's Passage or Unit
 * changes. Version 23 PDFs', Word files' and decks': their Units keep their
 * tables' rows and columns, and a PDF's text comes out as it was. A Word
 * table's row keeps a tab for each of its grid's columns, also the empty ones
 * a merged cell leaves, a merged cell's text repeats down the rows it
 * continues, and digits a Word file or a deck sets raised or lowered are
 * superscript or subscript digits, not plain ones (#448). Version 24 only
 * workbooks', whose rows Units name the rows the file strikes through or
 * hides; their text, Passages and embeddings come out as they were (#1979).
 * Version 25 Word files', decks' and workbooks': one whose main part, styles,
 * comments or notes have names other than the usual ones is read, where it
 * failed or lost its headings before; one with the usual names comes out as
 * it was, its Passages and embeddings too (#2620). Version 26 only PDFs': a
 * page's raised footnote digit after an amount keeps apart from it, so its
 * Passages come out as they are now (#2474). Version 27 PDFs', Word files',
 * decks' and workbooks': their scale markers read the forms #2365 adds; their
 * text, Passages and embeddings come out as they were. Version 28 only web
 * pages', workbooks' and CSVs', whose table rows keep their blank and merged
 * cells; a Word file's come out as they were, its reader having kept them
 * since version 23 (#2426). Version 29 only PDFs' pages larger than A4 that
 * were read from their pictures although they had their own text, which
 * `SCAN_CURRENT_SINCE` reads again (#3289). Version 30 only workbooks', whose
 * formulas that saved no result keep their cells' number formats; a workbook
 * read before keeps showing them plainly until it is next read, so none is
 * read again for it (#3412). Version 31 Markdown, RTF and HTML files': one
 * with no headings numbers its paragraphs in its Units' anchors, so a new
 * Citation of it names its paragraph; its text and Passages come out as they
 * were, and a Citation made before keeps the whole file as its Location (#3657).
 * Version 32 only PDFs', whose breaks beside CJK text are judged by where each
 * line ends against its block's lines: a title or a heading keeps its break,
 * and a wrapped line cut before is joined (#3288). Version 34 text, Markdown, CSV
 * and HTML files': one in Big5, Shift-JIS, EUC-JP, EUC-KR, Windows-1252 or UTF-16
 * without its mark reads as written, a PDF or Office file under such a name is
 * refused, and one whose characters may be wrong says so; a UTF-8, GBK or marked
 * UTF-16 file's text and Passages come out as they were, so it keeps its
 * embeddings (#4032).
 */
export const CURRENT_SINCE: Readonly<Record<DocumentKind, number>> = {
  pdf: 32,
  text: 34,
  markdown: 34,
  docx: 27,
  pptx: 27,
  xlsx: 28,
  csv: 34,
  image: 22,
  rtf: 31,
  html: 34,
  web: 28,
  transcript: 7,
};

/**
 * The oldest version that tells a file plainly of another kind than its name says, and reads a
 * text in any of the encodings it tells (#4032): a file that failed as unreadable before it is
 * read once more, to say which it is.
 */
export const MISNAMED_CURRENT_SINCE = 34;

/**
 * For a PDF, the oldest version whose Passages are still what this version
 * builds: version 23 changes only the labels of a PDF's Units (their tables),
 * not the text its Passages are built from, so a PDF kept at 21 or 22 keeps
 * its Passage windows rather than being embedded again (#448). A page whose
 * text changes, as when a raised footnote digit is read apart from its amount
 * (#2474), is told by `pageTextChange` and its Passages are built again. Bump
 * this when the Passages built from the same page text change.
 */
export const PDF_PASSAGES_CURRENT_SINCE = 21;

/**
 * For a Document with Han characters in its text or name (Chinese, or
 * Japanese kanji), the oldest version whose keyword index is still what this
 * version would build: since version 6, the index reads traditional
 * characters as simplified ones (see ./keywords). Such a Document processed
 * by an older version, and current for its kind, is processed again at
 * startup. One without Han characters has nothing to fold and is never
 * queued by this rule: its version stays where its last read put it (see
 * `record` in ./index), and each start looks through its name and text once
 * to find out.
 */
export const HAN_CURRENT_SINCE = 6;

/**
 * The oldest version whose keyword index holds a Document's name as this
 * version does: since version 15, a Passage's row holds its own words alone,
 * and the name is indexed once for the Document, in an index whose document
 * frequency counts Documents (#2042). Before, the name was text in every
 * Passage's row, so a long Document whose name held a word of a search
 * counted as if all its Passages said it: the word's document frequency grew
 * with the Document's length, and its IDF, and every match on it, fell. The
 * name's row also gives a query that names a Document its Passages, as a
 * score added to theirs (see `keywordSearch` in ./search). The Passages and
 * their vectors are unchanged, so a Document processed by an older version
 * is processed again at startup and keeps both (see `record` in ./index).
 */
export const NAME_INDEX_CURRENT_SINCE = 15;

/**
 * The oldest version whose keyword upgrade also populated `passages_own_fts` with each Passage's
 * non-overlapping text (#3989). Documents below this version keep working through `passages_fts`
 * until `upgradeKeywordIndex` fills `passages_own_fts` in the background; no file is re-read.
 */
export const OWN_INDEX_CURRENT_SINCE = 35;

/**
 * For a PDF with a page that has little or no text (a scan, maybe), or a
 * page read from its picture, the oldest version that reads such pages as
 * this one would: since version 9 they are read from their pictures (#397),
 * since version 12 a quarter-turned page is normalized first (#1819), and
 * since version 29 a page larger than A4 with its own text keeps that text
 * (#3289): the pages still read from pictures are kept as they were read.
 * Such a PDF processed by an older version is processed again at startup;
 * its pages of text come out as they were. When how pages are read changes
 * (`TextRecognitionModelDefinition.reader`), bump this with the processing
 * version: the pages read before are read again, except those a Citation
 * quotes, which are kept as they were read (see `ScanJob.keep`).
 */
export const SCAN_CURRENT_SINCE = 29;

/**
 * For a web page saved with its pictures, the oldest version that reads
 * them: one processed by an older version is processed again at startup,
 * when there is a model to read them.
 */
export const PICTURES_CURRENT_SINCE = 10;

/**
 * The version of the metadata read: what a Document's creation date is
 * worked out from (see ./creationDate). A Document whose metadata was read
 * by an older version, or not at all (`metadata_version` 0, as every
 * Document from before migration 24 is), has it read again by a metadata
 * job, in the background, without being processed or embedded again. When
 * only the metadata read changes, bump this, not `PROCESSING_VERSION`.
 * 1: #53 (creation dates). 2: #213 (titles). 3: #286 (reference records).
 * 4: #706 (reference records from a PDF's first page). 5: #2458 (the file's
 * own dates and author, which a check of a sentence about the file cites).
 */
export const METADATA_VERSION = 5;

/** How many of a PDF's first pages a DOI or an arXiv id is looked for in (#286). */
const REFERENCE_PAGES = 2;

/** Extracts a Document's text into Passages and Units, and reads its creation date. */
export interface ProcessingJob {
  task: "process";
  documentId: string;
  kind: DocumentKind;
  /** The Document's file, where the User keeps it. */
  file: string;
  /** How a PDF's scanned pages are read; none when they can't be (no model to read them with). */
  scan?: ScanJob | null;
  /** A workbook's hidden and very hidden sheets are read too, as the User asked (#740). */
  readHiddenSheets?: true;
}

/** Reading a PDF's scanned pages from their pictures (#397). */
export interface ScanJob {
  /** What reads them now (`UnitScan.reader`). */
  reader: string;
  /**
   * Scanned pages of a version read already, used as they are when the file
   * is still that version: those read by this reader (a retry reads only the
   * pages that couldn't be read), those a Citation quotes (so it stays
   * found), and those read before the job was stopped.
   */
  keep: { contentHash: string; units: TextUnit[] } | null;
  /**
   * How many of the first pages, and of their first Passages, to say as soon as they are read
   * (`DocumentHead`), before the pages after them (#2308).
   */
  head?: { pages: number; passages: number };
}

/**
 * The start of a version whose scanned pages are still being read: its first pages and first
 * Passages, built as the whole read builds them, so the Library classifies it once from what
 * it would read of the finished Document (#2308). `passages` is empty when the first pages
 * don't hold all of them yet (blank or near-blank pages), and the Document waits to be read.
 */
export interface DocumentHead {
  contentHash: string;
  pageCount: number;
  passages: string[];
  units: { page: number; kind: TextUnit["kind"]; label: TextUnit["label"]; text: string }[];
}

/** Reads only a Document's metadata (its creation date): nothing is extracted or embedded. */
export interface MetadataJob {
  task: "metadata";
  documentId: string;
  kind: DocumentKind;
  /** The Document's file, where the User keeps it. */
  file: string;
  /** The version indexed: the metadata is read only if the file still is that version. */
  contentHash: string;
  /** That version's first Unit, as stored: where a year is looked for if the metadata has no date. */
  firstUnit: string | null;
}

/**
 * A job that rebuilds the keyword rows of a Document's stored Passages, with no
 * file read: an upgrade from the version before this one repairs the index, and
 * the words are segmented here rather than on the core's thread (#2042).
 */
export interface KeywordsJob {
  task: "keywords";
  documentId: string;
  /** The version indexed: nothing is written if the Document has another by then. */
  contentHash: string;
  /** The live Passages, in reading order, with the text the words are made from. */
  passages: { seq: number; text: string }[];
}

/**
 * A job that reads a file's text as processing reads a Document's, and keeps nothing: the file a
 * Note was imported from, kept with it, compared when the original isn't in the Library (#2216).
 */
export interface TextJob {
  task: "text";
  file: string;
  kind: DocumentKind;
}

/**
 * Reads a spreadsheet or CSV file whole (up to `WHOLE_TABLE_LIMITS`) off the main thread for
 * `run_analysis`, verifying that the file on disk still matches `contentHash` (#3962).
 */
export interface TableJob {
  task: "table";
  file: string;
  kind: "xlsx" | "csv";
  contentHash: string;
  readHiddenSheets: boolean;
  /** Recorded `documents.text_encoding` for CSV files so whole-table reads match Passages (#4032). */
  textEncoding?: string | null;
  documentId?: string;
}

export type WorkerJob = ProcessingJob | MetadataJob | KeywordsJob | TextJob | TableJob;

/** A Passage as the worker hands it over. */
export interface ProcessedPassage extends BuiltPassage {
  /**
   * The Passage's words for the keyword index (see ./keywords), worked out here
   * so the core's thread doesn't have to. The Document's name isn't included:
   * the core indexes it once for the Document, so a rename redoes only that.
   */
  keywords: string;
  /** Words of the Passage past what it repeats of the one before (`passages_own_fts`, #3989). */
  ownKeywords: string;
}

/** What became of the file's text. */
type Processed =
  | {
      outcome: "ready";
      pageCount: number | null;
      passages: ProcessedPassage[];
      /**
       * The text of each Unit (page, slide, section, block of rows or lines),
       * as the Passages were built from it (see ./boilerplate), with its label and anchors.
       */
      pages: TextUnit[];
      /** PDF pages with unread content, and why; null when all could be read. `picture`: a picture's page. */
      unread: { pages: number[]; message: string; forms?: true; picture?: true } | null;
      /** What of it wasn't read when the rest was (#740); null when all was. */
      parts: UnreadParts | null;
      /** Text, Markdown, CSV, HTML and Transcript files: the encoding label used (#4032). */
      textEncoding?: string | null;
      /** PDFs: the highlights and notes the file itself holds (#327). */
      fileAnnotations?: FileAnnotation[];
    }
  | { outcome: "no-text"; pageCount: number | null; parts: UnreadParts | null }
  | {
      outcome: "failed";
      reason: DocumentFailureReason;
      message: string;
      /** "misnamed": what the file really is (#4032). */
      contentKind?: ContentKind;
      /** "misnamed": its bytes are binary data, which an older version may have read as text. */
      binary?: true;
    };

/** The file couldn't be read: it is gone (`gone`), or can't be read now. */
interface FileUnreadable {
  outcome: "file-unreadable";
  gone: boolean;
  message: string;
}

/** The worker stopped mid-job (a crash, or out of memory). */
interface Crashed {
  outcome: "crashed";
  message: string;
}

/** The core stopped the job (its Linked folder was paused): nothing was processed. */
interface Stopped {
  outcome: "stopped";
}

/** What a version's metadata says of it. */
export interface VersionMetadata {
  /** The version's creation date (see ./creationDate), or null if nothing gives one. */
  creationDate: string | null;
  /** The version's title (see ./title), or null. */
  title: string | null;
  /** The version's reference record, as far as the file gives it (see ../referenceRecords/read). */
  reference: FileReference;
  /**
   * What the version's file records about itself (#2458); null when that can't be read, and for
   * a web page, whose file is IncarnaMind's snapshot of it.
   */
  properties: FileProperties | null;
}

export type ProcessingResult =
  | (Processed &
      VersionMetadata & {
        /** The version processed: the SHA-256 of the bytes read, hex. */
        contentHash: string;
        /** How many bytes were read. */
        size: number;
      })
  /** Nothing was processed. */
  | FileUnreadable
  | Crashed
  | Stopped;

export type MetadataResult =
  | ({ outcome: "read" } & VersionMetadata)
  /** The file is no longer the version indexed: nothing was read. */
  | { outcome: "changed" }
  | FileUnreadable
  | Crashed;

/** Each of a Document's Passages, and the words its keyword rows hold (#2042, #3989). */
export interface KeywordsResult {
  outcome: "keywords";
  documentId: string;
  passages: { seq: number; keywords: string; ownKeywords: string }[];
}

/** A text job's Units, or that the file couldn't be read. */
export type TextResult = { outcome: "text"; pages: TextUnit[] } | { outcome: "unread" };

/** A whole-file table job's sheets, or why the file couldn't be read (#3962). */
export interface TableResult {
  outcome: "table";
  read: WholeTableRead;
}

export type WorkerResult =
  | ProcessingResult
  | MetadataResult
  | KeywordsResult
  | TextResult
  | TableResult;

/**
 * How a job reads scanned pages: the text recognition model, which the core
 * runs, asked page by page; where the job is; and its stop signal.
 */
export interface ReadingChannel {
  /** The lines on a page's picture. Rejects with `ReadingUnavailable` when no page can be read now. */
  read(page: number, picture: PagePicture): Promise<RecognizedLine[]>;
  /**
   * The lines on a picture file, read where the model runs (`TextRecognizer.readFile`), or why
   * it was refused (a HEIC decoded to an oversized PNG, for one).
   */
  readFile(page: number, file: Uint8Array): Promise<PictureRead | { refused: PictureProblem }>;
  log(event: string, fields: LogFields): void;
  /** `read` of `of` scanned pages of version `contentHash` are read; `unit` is the one just read. */
  progress(contentHash: string, read: number, of: number, unit: TextUnit | null): void;
  /** The version's first pages are read (`ScanJob.head`). */
  head(head: DocumentHead): void;
  signal: AbortSignal;
}

/**
 * Messages from the core to the worker. `id` pairs everything with its job:
 * a job; the order to stop it; the lines read for a page it asked about
 * (`request` pairs them with the asking), or why they couldn't be.
 */
export type WorkerRequest =
  | { id: number; job: WorkerJob; password?: string }
  | { id: number; stop: true }
  | { close: true }
  | {
      id: number;
      request: number;
      lines?: RecognizedLine[];
      read?: PictureRead;
      refused?: PictureProblem;
      error?: { message: string; unavailable: boolean };
    };

/**
 * Messages from the worker to the core: a job's result; how far it is in
 * reading scanned pages, with the page just read; and a page's picture to read.
 */
export type WorkerResponse =
  | { id: number; result: WorkerResult }
  | {
      id: number;
      progress: { contentHash: string; read: number; of: number; unit: TextUnit | null };
    }
  | { id: number; head: DocumentHead }
  | { id: number; request: number; page: number; picture: PagePicture }
  | { id: number; request: number; page: number; file: Uint8Array }
  | { id: number; log: { event: string; fields: LogFields } };

/** Runs a job of any kind. Never throws. */
/** `password`: what opens the job's PDF when it is locked (#763), never kept with the job. */
export function runJob(
  job: WorkerJob,
  channel: ReadingChannel | null = null,
  password?: string,
): Promise<WorkerResult> {
  if (job.task === "keywords") {
    return Promise.resolve({
      outcome: "keywords",
      documentId: job.documentId,
      passages: job.passages.map(({ seq, text }, index) => {
        const keywords = keywordText(text);
        const own = ownTextAfter(job.passages[index - 1]?.text, text);
        return {
          seq,
          keywords,
          ownKeywords: own === text ? keywords : keywordText(own),
        };
      }),
    } satisfies KeywordsResult);
  }
  if (job.task === "text") return readText(job);
  if (job.task === "table") return readTable(job);
  return job.task === "process" ? processFile(job, channel, password) : readMetadata(job, password);
}

async function readTable(job: TableJob): Promise<TableResult> {
  try {
    const info = await stat(job.file);
    if (info.size > WHOLE_TABLE_FILE_BYTES) {
      return {
        outcome: "table",
        read: {
          ok: false,
          reason: "too-large",
          message: `the file is larger than the ${Math.round(WHOLE_TABLE_FILE_BYTES / (1024 * 1024))} MB whole-file analysis limit`,
        },
      };
    }
    const bytes = await readFile(job.file);
    if (sha256(bytes) !== job.contentHash) {
      return {
        outcome: "table",
        read: {
          ok: false,
          reason: "changed",
          message: "the file changed on disk since it was last read",
        },
      };
    }
    const workbook =
      job.kind === "csv"
        ? extractCsv(bytes, WHOLE_TABLE_LIMITS, job.textEncoding, job.documentId).workbook
        : await readWorkbook(bytes, WHOLE_TABLE_LIMITS, undefined, job.readHiddenSheets);
    return {
      outcome: "table",
      read: { ok: true, file: workbookToWholeTable(workbook, job.kind === "xlsx") },
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const missing = code === "ENOENT" || code === "ENOTDIR";
    return {
      outcome: "table",
      read: {
        ok: false,
        reason: missing ? "missing" : "unreadable",
        message: missing ? "the file is no longer on disk" : messageOf(error),
      },
    };
  }
}

async function readText(job: TextJob): Promise<TextResult> {
  const read = await processFile({
    task: "process",
    documentId: job.file,
    kind: job.kind,
    file: job.file,
  });
  return read.outcome === "ready" ? { outcome: "text", pages: read.pages } : { outcome: "unread" };
}

/** Why the file couldn't be read: it is gone, or can't be read now. */
function unreadable(error: unknown): FileUnreadable {
  const code = (error as NodeJS.ErrnoException).code;
  return {
    outcome: "file-unreadable",
    gone: code === "ENOENT" || code === "ENOTDIR",
    message: messageOf(error),
  };
}

/** The file's bytes, or why they couldn't be read. */
async function readBytes(file: string): Promise<Uint8Array | FileUnreadable> {
  try {
    return await readFile(file);
  } catch (error) {
    return unreadable(error);
  }
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * A Word, PowerPoint or Excel file too large to open (see
 * `packageSizeError`), refused before it is read: its bytes are only hashed
 * as they stream past, for the version it is. Null for a file that isn't.
 */
async function refuseTooLarge(file: string, kind: DocumentKind): Promise<ProcessingResult | null> {
  try {
    const { size } = await stat(file);
    const refused = packageSizeError(size);
    if (!refused) return null;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return {
      outcome: "failed",
      reason: refused.reason,
      message: refused.message,
      contentHash: hash.digest("hex"),
      size,
      creationDate: null,
      title: null,
      reference: readReference({ kind, firstPages: [] }),
      properties: null,
    };
  } catch (error) {
    return unreadable(error);
  }
}

/** Never throws: every problem becomes a "failed" result. */
export async function processFile(
  job: ProcessingJob,
  channel: ReadingChannel | null = null,
  password?: string,
): Promise<ProcessingResult> {
  const refused = isPackageKind(job.kind) ? await refuseTooLarge(job.file, job.kind) : null;
  if (refused) return refused;
  const bytes = await readBytes(job.file);
  if (!(bytes instanceof Uint8Array)) return bytes;
  const version = { contentHash: sha256(bytes), size: bytes.byteLength };
  const head = job.scan?.head;
  const reading: PageReading | null =
    job.scan && channel
      ? {
          read: channel.read,
          readFile: channel.readFile,
          log: channel.log,
          signal: channel.signal,
          progress: (read, of, unit) => channel.progress(version.contentHash, read, of, unit),
          reader: job.scan.reader,
          keep: new Map(
            job.scan.keep?.contentHash === version.contentHash
              ? job.scan.keep.units.map((unit) => [unit.page, unit])
              : [],
          ),
          ...(head &&
            job.kind === "pdf" && {
              head: {
                pages: head.pages,
                read: (units, keptBreaks, pageCount) =>
                  channel.head(
                    headOf(version.contentHash, units, keptBreaks, head.passages, pageCount),
                  ),
              },
            }),
        }
      : null;
  const readPicture =
    job.kind === "web"
      ? async (src: string) => {
          if (!SAVED_PICTURE.test(src)) throw new Error("Not a picture saved with the page.");
          return readFile(join(dirname(job.file), src));
        }
      : null;
  const { processed, firstPages, unreadable } = await processBytes(
    job.kind,
    bytes,
    reading,
    password,
    readPicture,
    job.readHiddenSheets === true,
  );
  if (unreadable.length > 0)
    channel?.log("documents.partsNotRead", { parts: unreadable.join(", ") });
  if (reading?.signal.aborted) return { outcome: "stopped" };
  const firstUnit = processed.outcome === "ready" ? (processed.pages[0]?.text ?? null) : null;
  return {
    ...processed,
    ...version,
    ...(await readMetadataOf(job.kind, bytes, firstUnit, firstPages, password)),
  };
}

/** A metadata job: the creation date of the version indexed, read from the file. Never throws. */
export async function readMetadata(job: MetadataJob, password?: string): Promise<MetadataResult> {
  // Text, Markdown and CSV files have no metadata: only the stored first Unit is read.
  if (!hasMetadata(job.kind)) {
    const firstPages = job.firstUnit === null ? [] : [job.firstUnit];
    return {
      outcome: "read",
      creationDate: creationDate([], yearTextOf(job.kind, job.firstUnit), thisYear()),
      title: documentTitle(null, job.firstUnit),
      reference: readReference({ kind: job.kind, firstPages }),
      properties: recordsNone(job.kind) ? NO_PROPERTIES : null,
    };
  }
  const bytes = await readBytes(job.file);
  if (!(bytes instanceof Uint8Array)) return bytes;
  if (sha256(bytes) !== job.contentHash) return { outcome: "changed" };
  // A PDF's first pages are read again as extracted: the stored first Unit has lost its running
  // headers and footers, where a DOI often is.
  const firstPages = job.kind === "pdf" ? null : job.firstUnit === null ? [] : [job.firstUnit];
  return {
    outcome: "read",
    ...(await readMetadataOf(job.kind, bytes, job.firstUnit, firstPages, password)),
  };
}

const hasMetadata = (kind: DocumentKind) =>
  kind === "pdf" || kind === "docx" || kind === "pptx" || kind === "xlsx" || kind === "web";

/** The local calendar year now: no later creation date is plausible. */
const thisYear = () => new Date().getFullYear();

/** A sheet's first Unit without its number-only cells, as the creation date reads it (#2462). */
const yearTextOf = (kind: DocumentKind, firstUnit: string | null) =>
  firstUnit !== null && (kind === "xlsx" || kind === "csv") ? sheetYearText(firstUnit) : firstUnit;

const NO_PROPERTIES: FileProperties = { created: null, modified: null, author: null, sheets: null };

/**
 * What a file of a kind with no place for properties records about itself: nothing. Any other
 * kind's are read from the file, and are unknown (null) when they can't be (#2458).
 */
const recordsNone = (kind: DocumentKind) =>
  kind === "text" || kind === "markdown" || kind === "csv" || kind === "transcript";

/**
 * A version's creation date (see ./creationDate): the metadata's (a PDF's
 * Info dictionary, then its XMP; an Office file's core properties), or else
 * the latest year written in its first Unit. Its title, and its reference
 * record (see ../referenceRecords/read), from the same metadata and from
 * `firstPages`, its first pages' text as extracted (null: a PDF's are read
 * here). Never throws: metadata that can't be read is no metadata, and
 * never fails the Document.
 */
async function readMetadataOf(
  kind: DocumentKind,
  bytes: Uint8Array,
  firstUnit: string | null,
  firstPages: string[] | null,
  password: string | undefined,
): Promise<VersionMetadata> {
  let fromMetadata: (string | null)[] = [];
  let property: string | null = null;
  let properties: FileProperties | null = recordsNone(kind) ? NO_PROPERTIES : null;
  const parts: FileMetadata = { kind, firstPages: firstPages ?? [] };
  try {
    if (kind === "web") {
      // When it was published, if it says; a year in its text is no date of the page's.
      const { meta } = readWebPage(new TextDecoder().decode(bytes));
      const title = documentTitle(meta.title, firstUnit);
      return {
        creationDate: creationDate(
          [meta.published === null ? null : w3cDate(meta.published)],
          null,
          thisYear(),
        ),
        title,
        reference: webPageReference(
          {
            address: meta.address ?? "",
            siteName: meta.siteName ?? "",
            author: meta.author,
            published: meta.published,
          },
          title,
        ),
        properties: null,
      };
    }
    if (kind === "pdf") {
      const pdf = await pdfMetadata(bytes, firstPages === null ? REFERENCE_PAGES : 0, password);
      fromMetadata = [
        pdf.info === null ? null : pdfDate(pdf.info),
        pdf.xmp === null ? null : w3cDate(pdf.xmp),
      ];
      const xmp = pdf.xmpPacket === null ? null : xmpProperties(pdf.xmpPacket);
      const xmpDate = (name: string) => {
        const written = xmp?.get(name)?.[0];
        return written === undefined ? null : w3cDate(written);
      };
      properties = {
        created: ownDate(fromMetadata, new Date()),
        modified: ownDate(
          [pdf.modified === null ? null : pdfDate(pdf.modified), xmpDate("xmp:ModifyDate")],
          new Date(),
        ),
        author: readableText(pdf.author, xmp?.get("dc:creator")?.join("; ")),
        sheets: null,
      };
      property = pdf.title;
      parts.info = { title: pdf.title, author: pdf.author };
      parts.xmp = pdf.xmpPacket;
      parts.firstPageLines = pdf.firstPageLines;
      if (firstPages === null) parts.firstPages = pdf.firstPages;
    } else if (kind === "html") {
      // The page's own title, as its head says it; its text names it otherwise.
      property = htmlTitleOf(bytes);
    } else if (hasMetadata(kind)) {
      const office = await officeProperties(bytes);
      fromMetadata = [office.created === null ? null : w3cDate(office.created)];
      properties = {
        created: ownDate(fromMetadata, new Date()),
        modified: ownDate([office.modified === null ? null : w3cDate(office.modified)], new Date()),
        author: readableText(office.creator),
        sheets: kind === "xlsx" ? await workbookSheets(bytes) : null,
      };
      property = office.title;
      parts.office = office;
    }
  } catch {
    // Unusual or malformed: the year comes from the first Unit.
  }
  return {
    creationDate: creationDate(fromMetadata, yearTextOf(kind, firstUnit), thisYear()),
    title: documentTitle(property, firstUnit),
    reference: readReference(parts),
    properties,
  };
}

/** The file's text, processed, and its first pages as extracted (see `readMetadataOf`). */
async function processBytes(
  kind: DocumentKind,
  bytes: Uint8Array,
  reading: PageReading | null,
  password: string | undefined,
  readPicture: ((src: string) => Promise<Uint8Array>) | null,
  readHiddenSheets: boolean,
): Promise<{ processed: Processed; firstPages: string[]; unreadable: readonly string[] }> {
  try {
    const extracted = await extractText(
      kind,
      bytes,
      reading,
      password,
      readPicture,
      readHiddenSheets,
    );
    const firstPages = extracted.units.slice(0, REFERENCE_PAGES).map((unit) => unit.text);
    const pages = laidOutPages(kind, extracted.units, extracted.keptBreaks);
    const { pageCount, unread, parts, unreadable = [] } = extracted;
    const passages = buildPassagesWithOwn(pages).map(({ ownText, ...passage }) => {
      const keywords = keywordText(passage.text);
      return {
        ...passage,
        keywords,
        ownKeywords: ownText === passage.text ? keywords : keywordText(ownText),
      };
    });
    if (passages.length === 0) {
      // A scan none of whose pages could be read: it has text to find, once they can be.
      const processed: Processed = unread
        ? {
            outcome: "failed",
            reason: unread.forms ? "forms-unread" : "pages-unread",
            message: unreadMessage(unread),
          }
        : { outcome: "no-text", pageCount, parts };
      return { processed, firstPages, unreadable };
    }
    return {
      processed: {
        outcome: "ready",
        pageCount,
        passages,
        pages,
        unread,
        parts,
        ...(extracted.textEncoding !== undefined && { textEncoding: extracted.textEncoding }),
        ...(extracted.fileAnnotations && { fileAnnotations: extracted.fileAnnotations }),
      },
      firstPages,
      unreadable,
    };
  } catch (error) {
    const processed: Processed =
      error instanceof ExtractionError
        ? {
            outcome: "failed",
            reason: error.reason,
            message: error.message,
            ...(error.contentKind && { contentKind: error.contentKind }),
            ...(error.reason === "misnamed" && isBinary(bytes) && { binary: true as const }),
          }
        : { outcome: "failed", reason: "processing-error", message: messageOf(error) };
    return { processed, firstPages: [], unreadable: [] };
  }
}

/** The extracted Units as Passages are built from them, and as they are stored. */
function laidOutPages(
  kind: DocumentKind,
  units: readonly TextUnit[],
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>> | undefined,
) {
  // The running headers go while a page's lines are the ones extraction joined as they
  // always were; the wider join comes after, where it reaches the model.
  const starts: number[] = [];
  const stripped =
    kind === "pdf"
      ? stripBoilerplate(addDepositionAnchors(units), BOILERPLATE_PARAMETERS, starts)
      : units;
  // Only a page pdf.js read has lines that break a sentence; a scanned page's rows are its
  // layout, as a transcript's numbered lines are, and joining two of them would merge a
  // table's rows or a deposition's lines (and move their anchors).
  const laid =
    kind === "pdf"
      ? stripped.map((unit, index) => {
          if (unit.label?.scan || hasPrintedLines(unit)) return unit;
          const kept = unit.page === null ? undefined : keptBreaks?.get(unit.page);
          return { ...unit, text: joinCjkLineWraps(unit.text, moved(kept, starts[index] ?? 0)) };
        })
      : stripped;
  // The running header a page had before it was stripped, or a Word section's header or footer,
  // kept as its scale marker: a page that wrote "(£'000)" there scaled its amounts, which the
  // stored text doesn't show (#1001, #2365).
  const markerOf = (written: string) => pageScale(written) ?? "";
  return laid.map(({ runningText, ...unit }, index) => {
    const scaleMarker = markerOf(runningText ?? "") || markerOf(units[index]?.text ?? "");
    return { ...unit, scaleMarker };
  });
}

/**
 * A PDF's first pages as the Library reads them (`DocumentHead`). Its first `passages` Passages
 * are given only once a further one shows they are whole, or the first pages are all of it.
 */
function headOf(
  contentHash: string,
  units: readonly TextUnit[],
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>>,
  passages: number,
  pageCount: number,
): DocumentHead {
  const pages = laidOutPages("pdf", units, keptBreaks);
  const built = buildPassages(pages);
  const whole = built.length > passages || pages.length >= pageCount;
  return {
    contentHash,
    pageCount,
    passages: whole ? built.slice(0, passages).map((passage) => passage.text) : [],
    units: pages.map(({ page, kind, label, text }) => ({ page, kind, label, text })),
  };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The page's kept newlines after the text before them was cut off: the ones cut away are gone. */
function moved(
  kept: ReadonlySet<number> | undefined,
  cut: number,
): ReadonlySet<number> | undefined {
  if (kept === undefined || cut === 0) return kept;
  return new Set([...kept].map((at) => at - cut).filter((at) => at >= 0));
}
