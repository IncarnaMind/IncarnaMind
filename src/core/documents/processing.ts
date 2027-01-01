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
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { messageOf } from "../../shared/errorMessage";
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
import { creationDate, ownDate, pdfDate, sheetYearText, w3cDate } from "./creationDate";
import { isBinary } from "./decode";
import { ExtractionError, extractText, type PageReading, pdfMetadata } from "./extract";
import { readableText } from "./fileProperties";
import { officeProperties } from "./formats/coreProperties";
import { extractCsv } from "./formats/csv";
import { htmlHeadOf } from "./formats/html";
import { readWebPage, SAVED_PICTURE } from "./formats/web";
import { mayHideText } from "./formats/wordHidden";
import { readWorkbook, workbookSheets } from "./formats/xlsx";
import { ownText, processedOf } from "./laidOut";
import { type KeywordJobPassage, keywordRows } from "./ownText";
import type { BuiltPassage, PageText } from "./passages";
import type { FileAnnotation } from "./pdfAnnotations";
import { withReadDigest } from "./readDigest";
import { finishReadStamp, refuseTooLarge, startReadStamp } from "./readFreshness";
import { pagesReadBefore } from "./scan/pagesReadBefore";
import { documentTitle } from "./title";
import type { PictureProblem } from "./web/pictures";

export { CURRENT_SINCE, PROCESSING_VERSION } from "./processingVersions";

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

export { KEYWORDS_INDEX_VERSION, OWN_INDEX_CURRENT_SINCE } from "./ownIndexVersion";

/**
 * For a PDF with a page that has little or no text (a scan, maybe), or a
 * page read from its picture, the oldest version that reads such pages as
 * this one would: since version 9 they are read from their pictures (#397),
 * since version 12 a quarter-turned page is normalized first (#1819), and
 * since version 29 a page larger than A4 with its own text keeps that text
 * (#3289): the pages still read from pictures are kept as they were read, and
 * since version 41 the lines under a red or blue stamp are read, on pictures too, and a
 * page whose fonts don't say what they draw is read from its picture (#5038).
 * Such a PDF processed by an older version is processed again at startup;
 * its pages of text come out as they were. When how pages are read changes
 * (`TextRecognitionModelDefinition.reader`), bump this with the processing
 * version: the pages read before are read again, except those a Citation
 * quotes, which are kept as they were read (see `ScanJob.keep`).
 */
export const SCAN_CURRENT_SINCE = 41;

/**
 * For a web page saved with its pictures, the oldest version that reads
 * them: one processed by an older version is processed again at startup,
 * when there is a model to read them.
 */
export const PICTURES_CURRENT_SINCE = 10;

/** How many of a PDF's first pages a DOI or an arXiv id is looked for in (#286). */
export const REFERENCE_PAGES = 2;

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
  /** Runs ahead of queued Documents and while the queue is held: a live call's Transcript (#462). */
  priority?: true;
  /** Read again of the app's own accord, so never from a file that would first be downloaded. */
  unasked?: true;
  /** Read after every other, beside none: the app stopped while it was read before (#5195). */
  alone?: true;
}

/** Reading a PDF's scanned pages from their pictures (#397). */
export interface ScanJob {
  /** What reads them now (`UnitScan.reader`). */
  reader: string;
  /**
   * Scanned pages of a version read already, used as they are when the file
   * is still that version: those read by this reader (a retry reads only the
   * pages that couldn't be read), those a Citation quotes (so it stays
   * found), and those read before the job was stopped. `older`: the others, read by an older
   * reader, which stand until they are read again.
   */
  keep: { contentHash: string; units: TextUnit[]; older?: TextUnit[] } | null;
  /**
   * How many of the first pages to read before giving way to a scan whose first pages are unread
   * (`processor.ts`, #2308).
   */
  head?: { pages: number };
  /** A version already stored while its scanned pages are read: not stored early again (#3289). */
  earlyStored?: string;
}

/** A scan's first pages (`ScanJob.head`): a long scan takes turns with the others past them. */
export const SCAN_HEAD = { pages: 12 } as const;

/** Reads only a Document's metadata (its creation date): nothing is extracted or embedded. */
export interface MetadataJob extends Pick<ProcessingJob, "documentId" | "kind" | "file" | "alone"> {
  task: "metadata";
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
  /** The live Passages, in reading order, with the text the words are made from and optional extra searchable words (e.g. Transcript speaker names). */
  passages: KeywordJobPassage[];
  /** For a workbook with worked-out formula values, its rows Units so `workedValuesIn` fills them. */
  units?: PageText[];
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
export type Processed =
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
      /** Everything read of it as one value (see ./readDigest); null where that can't be told. */
      readDigest?: string | null;
      /** Precomputed text-copy shingles built in the processing worker (#231). */
      shingles?: Uint32Array;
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

/**
 * The file couldn't be read: it is gone (`gone`), or can't be read now. `onlineOnly`: nothing was
 * asked of it, as it is a cloud placeholder and what was read of it before stands.
 */
interface FileUnreadable {
  outcome: "file-unreadable";
  onlineOnly?: true;
  gone: boolean;
  message: string;
}

/** The worker stopped mid-job (a crash, or out of memory). */
type Crashed = { outcome: "crashed"; message: string };

/** The core stopped the job (its Linked folder was paused): nothing was processed. */
type Stopped = { outcome: "stopped" };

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
  savedFrom?: string | null;
}

export type ProcessingResult =
  | (Processed &
      VersionMetadata & {
        /** The version processed: the SHA-256 of the bytes read, hex. */
        contentHash: string;
        /** How many bytes were read. */
        size: number;
        /** True when `stat()` changed while the file was being read/extracted (#462). */
        changedWhileReading?: true;
      })
  /** Nothing was processed. */
  | FileUnreadable
  | Crashed
  | Stopped;

export type MetadataResult =
  | ({ outcome: "read"; mayHideText?: boolean } & VersionMetadata)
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
  head(): void;
  /** The version as it can be used while its scanned pages are read (`PageReading.early`). */
  early?(result: ProcessingResult): void;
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
  | { id: number; head: true }
  | { id: number; early: ProcessingResult }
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
      passages: keywordRows(job.passages, job.units),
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

/** Never throws: every problem becomes a "failed" result. */
export async function processFile(
  job: ProcessingJob,
  channel: ReadingChannel | null = null,
  password?: string,
): Promise<ProcessingResult> {
  const refused = await refuseTooLarge(job.file, job.kind, unreadable);
  if (refused) return refused;
  const beforeStamp = await startReadStamp(job.file);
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
          ...pagesReadBefore(job.scan.keep, version.contentHash),
          ...(job.kind === "pdf" &&
            job.scan.earlyStored !== version.contentHash && {
              early: async (extracted) => {
                const { processed, firstPages } = processedOf(job.kind, extracted);
                // A scan with no text of its own waits to be read, as it always has.
                if (processed.outcome !== "ready" || !processed.pages.some(ownText)) return;
                const firstUnit = processed.pages[0]?.text ?? null;
                const metadata = await readMetadataOf(
                  job.kind,
                  bytes,
                  firstUnit,
                  firstPages,
                  password,
                );
                channel.early?.({ ...processed, ...version, ...metadata });
              },
            }),
          ...(head &&
            job.kind === "pdf" && {
              head: {
                pages: head.pages,
                read: () => channel.head(),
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
  const {
    processed,
    firstPages,
    unreadable: unreadableParts,
  } = await processBytes(job, bytes, reading, password, readPicture);
  if (unreadableParts.length > 0)
    channel?.log("documents.partsNotRead", { parts: unreadableParts.join(", ") });
  if (reading?.signal.aborted) return { outcome: "stopped" };
  const firstUnit = processed.outcome === "ready" ? (processed.pages[0]?.text ?? null) : null;
  // Use `version.size`, not `bytes.byteLength`: image OCR transfers `bytes.buffer` to the core,
  // detaching it in the worker so `bytes.byteLength` becomes 0.
  const freshness = await finishReadStamp(job.file, beforeStamp, version.size);
  return {
    ...processed,
    ...version,
    ...freshness,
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
    ...(job.kind === "docx" && { mayHideText: await mayHideText(bytes) }),
  };
}

const WITH_METADATA: readonly DocumentKind[] = ["pdf", "docx", "pptx", "xlsx", "web", "html"];
const hasMetadata = (kind: DocumentKind) => WITH_METADATA.includes(kind);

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
  let savedFrom: string | null = null;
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
      ({ title: property, savedFrom } = htmlHeadOf(bytes));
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
    savedFrom,
  };
}

/** The file's text, processed, and its first pages as extracted (see `readMetadataOf`). */
async function processBytes(
  job: ProcessingJob,
  bytes: Uint8Array,
  reading: PageReading | null,
  password: string | undefined,
  readPicture: ((src: string) => Promise<Uint8Array>) | null,
): Promise<{ processed: Processed; firstPages: string[]; unreadable: readonly string[] }> {
  try {
    const extracted = await extractText(
      job.kind,
      bytes,
      reading,
      password,
      readPicture,
      job.readHiddenSheets === true,
      basename(job.file),
    );
    return await withReadDigest(job.kind, bytes, processedOf(job.kind, extracted));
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
