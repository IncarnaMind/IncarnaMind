/**
 * Extracts a Document's text as Units (ADR-0011): a PDF's pages with pdf.js,
 * every other kind with our own readers (./formats). Runs in the processing
 * worker: parsing a large PDF takes seconds. A PDF's scanned pages are read
 * from their pictures (#397), when reading is given.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { PDFPageProxy, TextItem } from "pdfjs-dist/types/src/display/api";
import { readPdfPageText } from "../../shared/pdfFormText";
import { CJK } from "../../shared/text";
import type { Anchor, TextUnit, UnitTable } from "../../shared/units";
import type { LogFields, PagePicture, PictureRead, RecognizedLine } from "../adapters";
import type { DocumentKind, UnreadParts } from "../api";
import { isRecord } from "../errors";
import { strictTextEncoding } from "./decode";
import { ExtractionError, readUnits } from "./formats";
import { extractCsv } from "./formats/csv";
import { extractDocx } from "./formats/docx";
import { extractPptx } from "./formats/pptx";
import { refuseMisnamed } from "./formats/sniff";
import { type FigureReading, readWebPage, webUnits } from "./formats/web";
import { extractXlsx, unreadPartsOf } from "./formats/xlsx";
import {
  joinCjkLineWraps,
  joinPrintedLines,
  type PrintedLine,
  type PrintedText,
  pageMeasures,
} from "./lineWrap";
import { type FileAnnotation, readFileAnnotations } from "./pdfAnnotations";
import { passwordProblem } from "./pdfPasswords";
import { printedPageNames } from "./printedPages";
import { scannedUnit } from "./scan/layout";
import {
  type CanvasFactory,
  invisibleText,
  isScanned,
  MIN_PICTURE_SHARE,
  pagePicture,
  pictureShare,
} from "./scan/pages";
import { anchorsBack, readWithQuarterTurn } from "./scan/rotation";
import { shiftedDigits } from "./tableCells";
import {
  continuedTables,
  findTables,
  type PageTables,
  pageTables,
  scannedRows,
  type TableGrid,
  textItemOf,
  textLayerRows,
} from "./tables";
import { unreadMessage } from "./unreadMessage";
import {
  PICTURE_LIMITS,
  type PictureProblem,
  pictureProblem,
  pictureSize,
  pictureType,
} from "./web/pictures";

export { ExtractionError };

/** Reading a PDF's scanned pages (#397), as the processing worker is given it. */
export interface PageReading {
  /** What reads them now (`UnitScan.reader`). */
  reader: string;
  /** Pages of this version read already, used as they are, by page number. */
  keep: ReadonlyMap<number, TextUnit>;
  /** The lines on a page's picture. Rejects with `ReadingUnavailable` when no page can be read now. */
  read(page: number, picture: PagePicture): Promise<RecognizedLine[]>;
  /** As `read`, for a picture file, decoded where the model runs; a refusal when it must not be read. */
  readFile(page: number, file: Uint8Array): Promise<PictureRead | { refused: PictureProblem }>;
  /** Logs in the core, with the Document's id: the worker's own console reaches no log. */
  log(event: string, fields: LogFields): void;
  /** `read` of `of` scanned pages are read; `unit` is the one just read. */
  progress(read: number, of: number, unit: TextUnit | null): void;
  /** Aborted when the job is stopped: no further page is read. */
  signal: AbortSignal;
  /**
   * The first `pages` pages, said as soon as they are all read, before any scanned page after
   * them is: what the Library classifies a Document from while the rest is read (#2308).
   */
  head?: {
    pages: number;
    read(
      units: readonly TextUnit[],
      keptBreaks: ReadonlyMap<number, ReadonlySet<number>>,
      pageCount: number,
    ): void;
  };
}

/** No scanned page can be read now: the text recognition model can't be downloaded or started. */
export class ReadingUnavailable extends Error {
  override name = "ReadingUnavailable";
}

export interface ExtractedText {
  /** PDFs only. */
  pageCount: number | null;
  units: TextUnit[];
  /** PDF pages with unread content, and why; null when all could be read. `picture`: a picture Document's one page. */
  unread: { pages: number[]; message: string; forms?: true; picture?: true } | null;
  /**
   * What of the file wasn't read when the rest was: a workbook's hidden sheets and rows (#740), a
   * text's characters that may be wrong, a PDF's attached files, a Word file's embedded ones
   * (#4032); null when all was.
   */
  parts: UnreadParts | null;
  /**
   * PDFs: by page number, the offsets in the page's text of the newlines the
   * page ended itself (see `joinPrintedLines`), which the wider join keeps.
   */
  keptBreaks?: ReadonlyMap<number, ReadonlySet<number>>;
  /** PDFs: the highlights and notes the file itself holds (#327). */
  fileAnnotations?: FileAnnotation[];
  /** Word files, decks and workbooks: relationships parts that couldn't be read; the rest was. */
  unreadable?: readonly string[];
  /** Text, Markdown, CSV, HTML and Transcript files: the encoding label used to decode them (#4032). */
  textEncoding?: string | null;
}

/**
 * `password`: what opens a locked PDF, from ./pdfPasswords (#763).
 * `readPicture`: a saved web page's picture, by its path in the snapshot,
 * whose text is read when `reading` is given.
 * `readHiddenSheets`: a workbook's hidden and very hidden sheets are read too,
 * when the User asked for them (#740).
 */
/**
 * Whether `bytes` has no non-ASCII bytes outside the ISO 32000 4-byte binary header comment
 * (`%PDF-d.d\n%<4+ high bytes>`), which can coincide with two valid GB18030 byte pairs.
 */
function hasOnlyPdfBinaryHeader(bytes: Uint8Array): boolean {
  let at = 0;
  while (at < bytes.length) {
    const b = bytes[at] as number;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) at++;
    else break;
  }
  // %PDF-d.d
  if (
    at + 8 >= bytes.length ||
    bytes[at] !== 0x25 ||
    bytes[at + 1] !== 0x50 ||
    bytes[at + 2] !== 0x44 ||
    bytes[at + 3] !== 0x46 ||
    bytes[at + 4] !== 0x2d
  ) {
    return false;
  }
  at += 5;
  const isDigit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
  if (!isDigit(bytes[at]) || bytes[at + 1] !== 0x2e || !isDigit(bytes[at + 2])) return false;
  at += 3;
  if (bytes[at] === 0x0d) at++;
  if (bytes[at] !== 0x0a) return false;
  at++;
  if (bytes[at] !== 0x25) return false;
  at++;
  let highInHeader = 0;
  while (at < bytes.length && bytes[at] !== 0x0a && bytes[at] !== 0x0d) {
    if ((bytes[at] as number) >= 0x80) highInHeader++;
    at++;
  }
  if (highInHeader < 4) return false;
  for (let i = at; i < bytes.length; i++) {
    if ((bytes[i] as number) >= 0x80) return false;
  }
  return true;
}

function isTextKind(kind: DocumentKind): boolean {
  return kind === "text" || kind === "markdown" || kind === "csv" || kind === "html";
}

function textReadingIssue(
  unsure: boolean,
  damaged: boolean,
  encoding: string | null,
): Pick<UnreadParts, "characters" | "encoding"> {
  if (!unsure) return {};
  if (damaged) return { characters: true };
  return encoding ? { encoding } : { characters: true };
}

export async function extractText(
  kind: DocumentKind,
  bytes: Uint8Array,
  reading: PageReading | null = null,
  password?: string,
  readPicture: ((src: string) => Promise<Uint8Array>) | null = null,
  readHiddenSheets = false,
): Promise<ExtractedText> {
  const strict = isTextKind(kind) ? strictTextEncoding(bytes) : null;
  const skipSniff =
    strict === "utf-16le" ||
    strict === "utf-16be" ||
    strict === "utf-8" ||
    (strict === "gb18030" && !hasOnlyPdfBinaryHeader(bytes));
  if (!skipSniff) refuseMisnamed(kind, bytes);
  if (kind === "pdf") return extractPdf(bytes, reading, password);
  if (kind === "image") return extractImage(bytes, reading);
  if (kind === "web" && reading && readPicture) {
    return {
      pageCount: null,
      units: await extractWeb(bytes, reading, readPicture),
      unread: null,
      parts: null,
    };
  }
  if (kind === "xlsx") {
    const { units, workbook } = await extractXlsx(bytes, readHiddenSheets);
    const { unreadable } = workbook;
    return { pageCount: null, units, unread: null, parts: unreadPartsOf(workbook), unreadable };
  }
  if (kind === "csv") {
    const { units, workbook, unsure, damaged, encoding } = extractCsv(bytes);
    const parts = partsWith(unreadPartsOf(workbook), textReadingIssue(unsure, damaged, encoding));
    return { pageCount: null, units, unread: null, parts, textEncoding: encoding };
  }
  if (kind === "docx") {
    const { units, unreadable, embedded } = await extractDocx(bytes);
    return {
      pageCount: null,
      units,
      unread: null,
      parts: partsWith(null, { embedded }),
      unreadable,
    };
  }
  if (kind === "pptx") {
    const { units, unreadable } = await extractPptx(bytes);
    return { pageCount: null, units, unread: null, parts: null, unreadable };
  }
  const { units, unsure, damaged, encoding } = await readUnits(kind, bytes);
  return {
    pageCount: null,
    units,
    unread: null,
    parts: partsWith(null, textReadingIssue(unsure, damaged, encoding)),
    textEncoding: encoding,
  };
}

/**
 * `parts` and what else of the file wasn't read (#4032), or null when all of it was. A file's
 * text has no sheets, so its parts name none.
 */
function partsWith(
  parts: UnreadParts | null,
  more: Pick<UnreadParts, "characters" | "encoding" | "attachments" | "embedded">,
): UnreadParts | null {
  const { characters, encoding, attachments = [], embedded = [] } = more;
  if (!characters && !encoding && attachments.length === 0 && embedded.length === 0) return parts;
  return {
    ...(parts ?? { hiddenSheets: [], rowsCut: [], sheetsNotRead: [] }),
    ...(characters && { characters }),
    ...(encoding && { encoding }),
    ...(attachments.length > 0 && { attachments }),
    ...(embedded.length > 0 && { embedded }),
  };
}

/**
 * A picture Document (#762) as a scanned page is: its one page is its picture,
 * read on this computer. Without a reader, or while the model can't be had,
 * the page is left unread so Retry reads it; a file that isn't a picture is
 * unreadable.
 */
async function extractImage(
  bytes: Uint8Array,
  reading: PageReading | null,
): Promise<ExtractedText> {
  const unread = (message: string): ExtractedText => ({
    pageCount: 1,
    units: [],
    unread: { pages: [1], message, picture: true },
    parts: null,
  });
  if (!reading) return unread("The picture can't be read here.");
  // The same pixel cap a saved page's pictures get: a small file can claim a size
  // whose decoding takes a gigabyte, before the OCR engine ever sees it (#762).
  const problem = pictureProblem(bytes);
  if (problem !== null) {
    throw new ExtractionError(
      problem.kind === "too-large" ? "too-large" : "picture-unreadable",
      problem.message,
    );
  }
  reading.progress(0, 1, null);
  try {
    const picture = await reading.readFile(1, bytes);
    if ("refused" in picture) {
      throw new ExtractionError(
        picture.refused.kind === "too-large" ? "too-large" : "picture-unreadable",
        picture.refused.message,
      );
    }
    const unit = scannedUnit(1, picture.lines, picture, reading.reader, 0, true);
    reading.progress(1, 1, unit);
    return { pageCount: 1, units: [unit], unread: null, parts: null };
  } catch (error) {
    reading.signal.throwIfAborted();
    if (error instanceof ReadingUnavailable) {
      return unread(error.message);
    }
    // A refusal already says its reason; only a reader's own failure is wrapped.
    if (error instanceof ExtractionError) throw error;
    throw new ExtractionError(
      "unreadable",
      `The picture couldn't be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * A web page's Units with its saved pictures' text read. A picture that
 * isn't one to read, or that fails to decode or read, keeps its description
 * alone; once the model can't be had, the pictures left are marked unread.
 */
async function extractWeb(
  bytes: Uint8Array,
  reading: PageReading,
  readPicture: (src: string) => Promise<Uint8Array>,
): Promise<TextUnit[]> {
  const source = new TextDecoder().decode(bytes);
  const readings = new Map<number, FigureReading>();
  const figures = readWebPage(source).blocks.flatMap((block) =>
    block.figure === undefined
      ? []
      : [{ number: block.figure, src: block.element.attrs.src ?? "" }],
  );
  const unread: FigureReading = { reader: reading.reader, text: "", lines: [], unread: true };
  let unavailable = false;
  if (figures.length > 0) reading.progress(0, figures.length, null);
  for (const [index, figure] of figures.entries()) {
    reading.signal.throwIfAborted();
    if (unavailable) {
      readings.set(figure.number, unread);
      continue;
    }
    try {
      const read = await readFigure(figure.number, figure.src, reading, readPicture);
      if (read) readings.set(figure.number, read);
    } catch (error) {
      reading.signal.throwIfAborted();
      if (error instanceof ReadingUnavailable) {
        unavailable = true;
        readings.set(figure.number, unread);
      } else {
        // Marked unread, it would be read again at every start, and fail again.
        reading.log("documents.pictureNotRead", {
          picture: figure.src,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    reading.progress(index + 1, figures.length, null);
  }
  return webUnits(source, readings);
}

async function readFigure(
  number: number,
  src: string,
  reading: PageReading,
  readPicture: (src: string) => Promise<Uint8Array>,
): Promise<FigureReading | null> {
  const file = await readPicture(src);
  const type = pictureType(file);
  const size = type && pictureSize(file, type);
  if (!size || size.width * size.height > PICTURE_LIMITS.maxPixels) {
    reading.log("documents.pictureNotRead", {
      picture: src,
      message: size ? `${size.width} × ${size.height} pixels` : "not a picture",
    });
    return null;
  }
  const picture = await reading.readFile(number, file);
  if ("refused" in picture) {
    reading.log("documents.pictureNotRead", { picture: src, message: picture.refused.message });
    return null;
  }
  const read = scannedUnit(number, picture.lines, picture, reading.reader);
  const unsure = read.label?.scan?.unsure;
  return {
    reader: reading.reader,
    text: read.text,
    lines: (read.anchors ?? []).map(({ start, end, quad }) => ({ start, end, quad: quad ?? [] })),
    ...(unsure && { unsure }),
  };
}

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjs: Promise<PdfJs> | undefined;

/** pdf.js's Node-compatible ("legacy") build, loaded on first use. */
const loadPdfJs = () => {
  pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs;
};

/**
 * pdf.js reads character maps (for CJK fonts), standard font data, and the
 * decoders a scan's pictures may need (JPEG 2000, JBIG2) from its package folder.
 */
function pdfjsDataUrls() {
  const packageDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  return {
    cMapUrl: `${join(packageDir, "cmaps")}/`,
    standardFontDataUrl: `${join(packageDir, "standard_fonts")}/`,
    wasmUrl: `${join(packageDir, "wasm")}/`,
  };
}

/** A scan's picture larger than this many pixels isn't drawn: reading it would take too much memory. */
const MAX_PICTURE_PIXELS = 50_000_000;

/** A footnote's mark is set clearly smaller than its line, and raised above its baseline (#2474). */
const MARK_SIZE = 0.8;
const MARK_RAISE = 0.25;
const MARK_AFTER_NUMBER = /[\p{Nd})）%]$/u;
const ALL_DIGITS = /^\d+$/;

function printedLines(items: readonly object[]): PrintedLine[] {
  const lines: PrintedLine[] = [];
  let text = "";
  let right = 0;
  let size = 0;
  let baseline: number | null = null;
  let left = Number.POSITIVE_INFINITY;
  let levelBaseline: number | null = null;
  const end = () => {
    lines.push({
      text,
      size,
      right,
      ...(levelBaseline !== null && { left, baseline: levelBaseline }),
    });
    text = "";
    right = 0;
    size = 0;
    baseline = null;
    left = Number.POSITIVE_INFINITY;
    levelBaseline = null;
  };
  for (const item of items) {
    // Marked-content boundaries carry no text.
    if (!("str" in item) || typeof item.str !== "string") continue;
    const read = item.str.replaceAll("\u0000", "").replace(/\r\n?/g, "\n");
    const placed = textItemOf(item);
    // Read as plain digits, a raised mark after an amount would make it 1,240.501 (#2474), the
    // way a table row's mark is a footnote's and not a digit (#448).
    const mark =
      placed !== null &&
      baseline !== null &&
      size > 0 &&
      ALL_DIGITS.test(placed.str.trim()) &&
      placed.fontSize <= size * MARK_SIZE &&
      placed.baseline - baseline >= placed.size * MARK_RAISE &&
      MARK_AFTER_NUMBER.test(text);
    text += mark ? shiftedDigits(read, true) : read;
    // A line set at an angle has no edges to compare, but its size still tells a heading from the
    // text under it, so only the edges are left out.
    if (placed && placed.str.trim() !== "") {
      size = Math.max(size, placed.fontSize);
      baseline ??= placed.baseline;
      if (placed.level) {
        right = Math.max(right, placed.x + placed.width);
        left = Math.min(left, placed.x);
        levelBaseline ??= placed.baseline;
      }
    }
    if ("hasEOL" in item && item.hasEOL === true) end();
  }
  end();
  return lines;
}

function readPageText(items: readonly object[]): PrintedText {
  return joinPrintedLines(printedLines(items));
}

// Lines inside a paragraph of CJK text: a PDF breaks them anywhere, and the break isn't a space.
const CJK_LINE_WRAP = new RegExp(`([${CJK}])[^\\S\\n]*\\n[^\\S\\n]*(?=[${CJK}])`, "gu");

/**
 * The readers that still read a page directly predate the stored text's heading rule (#2219),
 * so every CJK line wrapped beside CJK text is joined here, whatever line it is on.
 */
function pageText(items: readonly object[]): string {
  let text = "";
  for (const item of items) {
    // Marked-content boundaries carry no text.
    if (!("str" in item) || typeof item.str !== "string") continue;
    text += item.str;
    if ("hasEOL" in item && item.hasEOL === true) text += "\n";
  }
  return text.replaceAll("\u0000", "").replace(/\r\n?/g, "\n").replace(CJK_LINE_WRAP, "$1").trim();
}

/** A line of a page as printed, with its largest font size in points. */
export interface PageLine {
  text: string;
  size: number;
  /** How far down the page its baseline is, from 0 at the top to 1 at the foot. */
  top: number;
}

/**
 * A page's lines across it, in the order pdf.js reads them. Text set at an angle (arXiv's stamp
 * up the margin) is left out: it is no line of the page's own.
 */
function pageLines(items: readonly object[], height: number): PageLine[] {
  const lines: PageLine[] = [];
  let text = "";
  let size = 0;
  let baseline: number | null = null;
  const end = () => {
    const tidy = text.replaceAll("\u0000", "").replace(/\s+/g, " ").trim();
    if (tidy !== "" && size > 0 && baseline !== null) {
      const top = height > 0 ? Math.min(1, Math.max(0, 1 - baseline / height)) : 0;
      lines.push({ text: tidy, size, top });
    }
    text = "";
    size = 0;
    baseline = null;
  };
  for (const item of items) {
    const placed = textItemOf(item);
    if (!placed) continue;
    if (placed.level) {
      text += placed.str;
      if (placed.str.trim() !== "") {
        size = Math.max(size, Math.round(placed.fontSize * 10) / 10);
        baseline ??= placed.baseline;
      }
    }
    if (placed.eol) end();
  }
  end();
  return lines;
}

/** XMP's creation date, written as an element or as an attribute of its description. */
const XMP_CREATE_DATE = /xmp:CreateDate\s*(?:=\s*(["'])([^"'<>]*)\1|>([^<]*)<)/i;

/** What a PDF says of itself, as `pdfMetadata` reads it. */
export interface PdfMetadata {
  /** Its Info dictionary's CreationDate, a PDF date string. */
  info: string | null;
  /** Its Info dictionary's ModDate, a PDF date string (#2458). */
  modified: string | null;
  /** Its XMP metadata's xmp:CreateDate, an ISO 8601 date. */
  xmp: string | null;
  /** Its Info dictionary's Title (#213). */
  title: string | null;
  /** Its Info dictionary's Author (#286). */
  author: string | null;
  /** Its XMP metadata packet, as written (#286). */
  xmpPacket: string | null;
  /** The text of its first `pages` pages, as extracted, running headers and all (#286). */
  firstPages: string[];
  /** Its first page's lines, where a title, its authors and a date are printed. */
  firstPageLines: PageLine[];
}

/**
 * A PDF's metadata as written: its document information dictionary's
 * CreationDate (#53), Title (#213), Author and ModDate (#2458), and its XMP
 * metadata, whose xmp:CreateDate is read here. Its first page's lines, and
 * with `pages`, the text of its first pages too (#286: a DOI or an arXiv id is
 * printed there). Throws if the PDF can't be opened.
 */
export async function pdfMetadata(
  bytes: Uint8Array,
  pages = 0,
  password?: string,
): Promise<PdfMetadata> {
  const { getDocument } = await loadPdfJs();
  // pdf.js may take ownership of the buffer, so give it a copy.
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    ...pdfjsDataUrls(),
    cMapPacked: true,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const { info, metadata } = await document.getMetadata();
    const raw = metadata ? String(metadata.getRaw()) : null;
    const xmp = raw ? XMP_CREATE_DATE.exec(raw) : null;
    const entry = (name: string) => {
      const value = isRecord(info) ? info[name] : undefined;
      return typeof value === "string" ? value : null;
    };
    const firstPages: string[] = [];
    let firstPageLines: PageLine[] = [];
    for (let number = 1; number <= Math.min(Math.max(pages, 1), document.numPages); number++) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      if (number <= pages) firstPages.push(pageText(items));
      if (number === 1) firstPageLines = pageLines(items, page.getViewport({ scale: 1 }).height);
      page.cleanup();
    }
    return {
      info: entry("CreationDate"),
      modified: entry("ModDate"),
      xmp: xmp ? (xmp[2] ?? xmp[3] ?? null) : null,
      title: entry("Title"),
      author: entry("Author"),
      xmpPacket: raw,
      firstPages,
      firstPageLines,
    };
  } finally {
    await task.destroy();
  }
}

/** A part of a page as Verify lays it out (#1368): its text, or a table. */
export type PagePart = { kind: "text"; text: string } | { kind: "table"; grid: TableGrid };

/** A page's text around its tables, in reading order; null when it has none. */
export function textLayerParts(items: readonly object[]): PagePart[] | null {
  const rows = textLayerRows(items);
  const tables = findTables(rows);
  if (tables.length === 0) return null;
  const tableOf = new Map<object, (typeof tables)[number]>();
  tables.forEach((table) => {
    for (const row of rows.slice(table.first, table.last + 1)) {
      for (const item of row.items) tableOf.set(item, table);
    }
  });
  const parts: PagePart[] = [];
  const shown = new Set<(typeof tables)[number]>();
  // Read as the page's stored text is, each line measured as the page sets it, so a heading the
  // page set apart stays apart (#3288).
  const measured = pageMeasures(printedLines(items));
  let line = 0;
  let text: { items: object[]; line: number }[] = [];
  const flush = () => {
    const lines = text.flatMap(({ items: on, line: at }) =>
      printedLines(on)
        .slice(0, 1)
        .map((printed) => ({ printed, measure: measured[at] })),
    );
    const read = joinPrintedLines(
      lines.map((each) => each.printed),
      lines.map((each) => each.measure),
    );
    const words = joinCjkLineWraps(read.text, read.kept);
    if (words !== "") parts.push({ kind: "text", text: words });
    text = [];
  };
  for (const item of items) {
    if (!("str" in item) || typeof item.str !== "string") continue;
    const on = line;
    if ("hasEOL" in item && item.hasEOL === true) line++;
    const table = tableOf.get(item);
    if (!table) {
      const last = text.at(-1);
      if (last?.line === on) last.items.push(item);
      else text.push({ items: [item], line: on });
      continue;
    }
    if (shown.has(table)) continue;
    flush();
    shown.add(table);
    parts.push({ kind: "table", grid: table.grid });
  }
  flush();
  return parts;
}

/** The pages of a PDF's text layer that hold a table, each as its parts. Throws if it can't be opened. */
export async function pdfTablePages(
  bytes: Uint8Array,
  password?: string,
): Promise<Map<number, PagePart[]>> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    ...pdfjsDataUrls(),
    cMapPacked: true,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    const pages = new Map<number, PagePart[]>();
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const parts = textLayerParts((await page.getTextContent()).items);
      page.cleanup();
      if (parts) pages.set(number, parts);
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * Whether `password` opens a PDF (#763); without one, whether it opens as it
 * is. False when it doesn't. Throws when the PDF can't be opened for another reason.
 */
export async function pdfOpensWith(bytes: Uint8Array, password?: string): Promise<boolean> {
  const { getDocument } = await loadPdfJs();
  // pdf.js may take ownership of the buffer, so give it a copy.
  const task = getDocument({
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    verbosity: 0,
  });
  try {
    await task.promise;
    return true;
  } catch (error) {
    if (passwordProblem(error)) return false;
    throw error;
  } finally {
    await task.destroy();
  }
}

/**
 * The names of the files a page's annotations attach (#4032): IncarnaMind reads none of them, as
 * it reads none of the files a PDF keeps in its own list of attachments.
 */
function attachedFiles(annotations: readonly unknown[]): string[] {
  return annotations.flatMap((annotation) =>
    isRecord(annotation) &&
    annotation.subtype === "FileAttachment" &&
    isRecord(annotation.file) &&
    typeof annotation.file.filename === "string"
      ? [annotation.file.filename]
      : [],
  );
}

/** Whether a PDF needs a password to open (#763). */
export const pdfIsLocked = async (bytes: Uint8Array): Promise<boolean> =>
  !(await pdfOpensWith(bytes));

async function extractPdf(
  bytes: Uint8Array,
  reading: PageReading | null,
  password: string | undefined,
): Promise<ExtractedText> {
  const { getDocument, OPS } = await loadPdfJs();
  const task = getDocument({
    // pdf.js may take ownership of the buffer, so give it a copy.
    data: new Uint8Array(bytes),
    ...(password !== undefined && { password }),
    ...pdfjsDataUrls(),
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: MAX_PICTURE_PIXELS,
    verbosity: 0, // errors only
  });
  try {
    const document = await task.promise;
    const pages: TextUnit[] = [];
    const keptBreaks = new Map<number, ReadonlySet<number>>();
    const fileAnnotations: FileAnnotation[] = [];
    const scanned: number[] = [];
    const scanFields = new Map<number, { text: string; anchors: Anchor[] }>();
    const unreadForms: number[] = [];
    const layouts = new Map<number, PageTables>();
    const metadata = await document.getMetadata();
    const xfa = isRecord(metadata.info) && metadata.info.IsXFAPresent === true;
    const signatures = await document.getSignatures();
    const attachments = new Set<string>();
    try {
      const listed = (await document.getAttachments()) ?? new Map();
      for (const each of listed.values()) attachments.add(each.filename);
    } catch (error) {
      // A broken list of attachments leaves them unnamed, not the text unread.
      console.error("PDF: its attached files couldn't be listed", error);
    }
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const {
        content,
        source,
        fields,
        unread: formUnread,
      } = await readPdfPageText(page, signatures);
      if (formUnread || xfa) unreadForms.push(number);
      const read = readPageText(content.items);
      if (read.kept.size > 0) keptBreaks.set(number, read.kept);
      pages.push({ page: number, kind: "page", label: null, text: read.text, anchors: null });
      try {
        // The file's own highlights and notes (#327): a damaged one is left out, not the page.
        const annotations = await page.getAnnotations();
        fileAnnotations.push(...readFileAnnotations(number, annotations, content.items));
        for (const name of attachedFiles(annotations)) attachments.add(name);
      } catch (error) {
        console.error(`PDF page ${number}: its annotations couldn't be read`, error);
      }
      const layout = pageTables(textLayerRows(content.items));
      // A recognizer's searchable layer is invisible text over the page's picture; visible text
      // over a background picture is the page's own, so its figures are still checked (#448).
      if (
        layout.tables.length > 0 &&
        (await pictureShare(page, OPS)) >= MIN_PICTURE_SHARE &&
        (await invisibleText(page, OPS))
      ) {
        layout.tables = layout.tables.map((table) => ({ ...table, overPicture: true }));
      }
      layouts.set(number, layout);
      if (reading && (await isScanned(page, pageText(source.items), OPS))) {
        scanned.push(number);
        if (fields.length > 0) scanFields.set(number, scannedFormFields(page, fields));
      }
      page.cleanup();
    }
    const unreadScans =
      reading && scanned.length > 0
        ? await readScannedPages(document, pages, scanned, reading, scanFields, keptBreaks)
        : null;
    const unread =
      unreadForms.length > 0
        ? {
            pages: [...new Set([...unreadForms, ...(unreadScans?.pages ?? [])])],
            message: [
              "Some PDF form fields could not be read. Print to PDF in the app that created it, then add that copy.",
              ...(unreadScans ? [unreadMessage(unreadScans)] : []),
            ].join(" "),
            forms: true as const,
          }
        : unreadScans;
    const names = printedPageNames(
      await document.getPageLabels(),
      pages.map((unit) => unit.text),
    );
    for (const unit of pages) {
      const scan = unit.label?.scan;
      if (!scan) continue;
      // An unread scan keeps its text layer but no anchors, so it has no rows to find a table in.
      layouts.set(unit.page, pageTables(scannedRows(unit.text, unit.anchors ?? [], scan.turn)));
    }
    const tables = continuedTables(layouts);
    const units = pages.map((unit, index) =>
      withTables(withPrintedName(unit, names[index] ?? null), tables.get(unit.page)),
    );
    return {
      pageCount: pages.length,
      units,
      unread,
      parts: partsWith(null, { attachments: [...attachments].filter(Boolean) }),
      keptBreaks,
      fileAnnotations,
    };
  } catch (error) {
    if (reading?.signal.aborted) throw reading.signal.reason;
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : String(error);
    if (name === "PasswordException") {
      throw new ExtractionError("password-protected", `The PDF needs a password: ${message}`);
    }
    throw new ExtractionError("unreadable", `The PDF couldn't be read: ${message}`);
  } finally {
    await task.destroy();
  }
}

/** `unit` with `tables`, in place of any a kept scanned page had from an earlier read. */
function withTables(unit: TextUnit, tables: UnitTable[] | undefined): TextUnit {
  const { tables: _earlier, ...label } = unit.label ?? {};
  const kept = tables && tables.length > 0 ? { ...label, tables } : label;
  return { ...unit, label: Object.keys(kept).length > 0 ? kept : null };
}

function withPrintedName(unit: TextUnit, name: string | null): TextUnit {
  // A scanned page kept from an earlier read has the name that read gave it.
  const { printed: _earlier, ...label } = unit.label ?? {};
  const named = name === null ? label : { ...label, printed: name };
  return { ...unit, label: Object.keys(named).length > 0 ? named : null };
}

/**
 * Reads the scanned pages of a PDF into `pages`, in order: each kept page as
 * it was, the others from their pictures. A page that can't be read keeps
 * its text layer, marked unread; once the model can't be had, neither can
 * the pages after. Throws the signal's reason when the job is stopped.
 */
async function readScannedPages(
  document: Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>,
  pages: TextUnit[],
  scanned: readonly number[],
  reading: PageReading,
  fields: ReadonlyMap<number, { text: string; anchors: Anchor[] }>,
  keptBreaks: ReadonlyMap<number, ReadonlySet<number>>,
): Promise<ExtractedText["unread"]> {
  const factory = document.canvasFactory as CanvasFactory;
  const unread: number[] = [];
  let message: string | null = null;
  let unavailable = false;
  // Said only when scanned pages follow them: otherwise the whole read is a moment away.
  const head = scanned.some((number) => number > (reading.head?.pages ?? Infinity))
    ? reading.head
    : undefined;
  const headScans = head ? scanned.filter((number) => number <= head.pages).length : -1;
  const sayHead = () => head?.read(pages.slice(0, head.pages), keptBreaks, pages.length);
  reading.progress(0, scanned.length, null);
  if (headScans === 0) sayHead();
  for (const [index, number] of scanned.entries()) {
    reading.signal.throwIfAborted();
    const at = number - 1;
    const layer = pages[at] as TextUnit;
    let unit = reading.keep.get(number) ?? null;
    if (!unit && !unavailable) {
      const page = await document.getPage(number);
      try {
        const picture = await pagePicture(page, factory);
        const oriented = await readWithQuarterTurn(picture, page.rotate, async (readingPicture) => {
          // The core answers no read for a job it has told to stop, so a read asked for now would wait for ever.
          reading.signal.throwIfAborted();
          return reading.read(number, readingPicture);
        });
        const scanned = scannedUnit(
          number,
          oriented.lines,
          oriented.picture,
          reading.reader,
          oriented.turn,
        );
        unit = {
          ...scanned,
          anchors: scanned.anchors ? anchorsBack(scanned.anchors, oriented.turn) : null,
        };
      } catch (error) {
        reading.signal.throwIfAborted();
        message ??= error instanceof Error ? error.message : String(error);
        if (error instanceof ReadingUnavailable) unavailable = true;
      } finally {
        page.cleanup();
      }
    }
    if (unit) unit = withFormFields(unit, fields.get(number));
    else {
      unread.push(number);
      unit = { ...layer, label: { scan: { reader: reading.reader, unread: true } } };
    }
    pages[at] = unit;
    reading.progress(index + 1, scanned.length, unit);
    if (index + 1 === headScans) sayHead();
  }
  return unread.length > 0 ? { pages: unread, message: message ?? "" } : null;
}

function withFormFields(unit: TextUnit, form: { text: string; anchors: Anchor[] } | undefined) {
  if (!form || unit.anchors?.some((anchor) => anchor.target.startsWith("form"))) return unit;
  const offset = unit.text.length + 1;
  return {
    ...unit,
    text: `${unit.text}\n${form.text}`,
    anchors: [
      ...(unit.anchors ?? []),
      ...form.anchors.map((anchor) => ({
        ...anchor,
        start: anchor.start + offset,
        end: anchor.end + offset,
      })),
    ],
  };
}

function scannedFormFields(page: PDFPageProxy, fields: readonly TextItem[]) {
  const viewport = page.getViewport({ scale: 1 });
  let text = "";
  const anchors: Anchor[] = [];
  for (const [index, field] of fields.entries()) {
    if (text) text += "\n";
    const start = text.length;
    text += pageText([field]);
    const left = Number(field.transform[4]);
    const bottom = Number(field.transform[5]) - field.height * 0.2;
    const quad = [
      [left, bottom + field.height],
      [left + field.width, bottom + field.height],
      [left + field.width, bottom],
      [left, bottom],
    ].flatMap(([x = 0, y = 0]) => {
      const [px = 0, py = 0] = viewport.convertToViewportPoint(x, y);
      return [px / viewport.width, py / viewport.height];
    });
    anchors.push({ start, end: text.length, target: `form${index + 1}`, quad });
  }
  return { text, anchors };
}
