/**
 * What a file's first bytes say it is, where that differs plainly from its name (#4032): a PDF
 * named `.md`, a Word 97–2003 file named `.docx`. Such a file is read as neither kind: its
 * name's kind would index its raw bytes, and reading it as its own kind would make a Document
 * whose name says otherwise. Pure.
 */
import type { ContentKind, DocumentKind } from "../../api";
import { ExtractionError } from "./errors";
import { contains, isCompoundFile, isEncryptedPackage, streamName, ZipArchive } from "./zip";

const startsWith = (bytes: Uint8Array, text: string): boolean =>
  [...text].every((char, index) => bytes[index] === char.charCodeAt(0));

/**
 * The stream each older Office file keeps its content in. Excel 5's "Book" comes last: a deck's
 * own text, kept in UTF-16 as stream names are, may hold the word.
 */
const OLDER_STREAMS: readonly [Uint8Array, ContentKind][] = [
  [streamName("WordDocument"), "doc"],
  [streamName("PowerPoint Document"), "ppt"],
  [streamName("Workbook"), "xls"],
  [streamName("Book"), "xls"],
];

/** The folder of an Office package each kind keeps its parts in. */
const PACKAGE_FOLDERS: readonly [string, ContentKind][] = [
  ["word/", "docx"],
  ["xl/", "xlsx"],
  ["ppt/", "pptx"],
];

/**
 * What the bytes are, where they are one of the kinds a name can hide: a PDF, an Office Open XML
 * package, a Word, Excel or PowerPoint 97–2003 file, or RTF. Null for anything else, and for a
 * file locked with a password, which an Office package is kept in a compound file for.
 */
export function contentKindOf(bytes: Uint8Array): ContentKind | null {
  if (startsWith(bytes, "%PDF-")) return "pdf";
  if (startsWith(bytes, "{\\rtf")) return "rtf";
  if (isCompoundFile(bytes)) {
    if (isEncryptedPackage(bytes)) return null;
    return OLDER_STREAMS.find(([name]) => contains(bytes, name))?.[1] ?? null;
  }
  if (startsWith(bytes, "PK\u0003\u0004")) {
    let names: string[];
    try {
      names = new ZipArchive(bytes).names();
    } catch {
      // A zip that doesn't open isn't plainly another kind: its name's reader says what is wrong.
      return null;
    }
    if (!names.includes("[Content_Types].xml")) return null;
    return (
      PACKAGE_FOLDERS.find(([folder]) => names.some((name) => name.startsWith(folder)))?.[1] ?? null
    );
  }
  return null;
}

/** The kinds each Document kind may be read from: its own, and none of the others. */
const READ_AS: Partial<Record<DocumentKind, readonly ContentKind[]>> = {
  pdf: ["pdf"],
  docx: ["docx"],
  xlsx: ["xlsx"],
  pptx: ["pptx"],
  rtf: ["rtf"],
  text: [],
  markdown: [],
  csv: [],
  html: [],
  image: [],
};

/**
 * Throws a "misnamed" `ExtractionError` when a Document of `kind` is plainly another kind of
 * file. A Document IncarnaMind made itself, a web page or a Transcript, is never checked.
 */
export function refuseMisnamed(kind: DocumentKind, bytes: Uint8Array): void {
  const allowed = READ_AS[kind];
  if (!allowed) return;
  const content = contentKindOf(bytes);
  if (content === null || allowed.includes(content)) return;
  throw new ExtractionError("misnamed", `The file's content is ${content}, not ${kind}.`, content);
}
