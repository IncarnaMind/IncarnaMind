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
 * The stream each older Office file keeps its content in, at the top of its compound file: an
 * object embedded in it (a workbook's Word document, #4032) keeps its own streams further down.
 * Excel 5's "Book" comes last: when the directory doesn't read, the names are looked for
 * anywhere, and a deck's own text, kept in UTF-16 as stream names are, may hold the word.
 */
const OLDER_STREAMS: readonly [string, ContentKind][] = [
  ["WordDocument", "doc"],
  ["PowerPoint Document", "ppt"],
  ["Workbook", "xls"],
  ["Book", "xls"],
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
  if (isPdf(bytes)) return "pdf";
  if (startsWith(bytes, "{\\rtf")) return "rtf";
  if (isCompoundFile(bytes)) {
    if (isEncryptedPackage(bytes)) return null;
    const top = topStreams(bytes);
    const holds = (name: string) => (top ? top.has(name) : contains(bytes, streamName(name)));
    return OLDER_STREAMS.find(([name]) => holds(name))?.[1] ?? null;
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

/**
 * A PDF: optional UTF-8 BOM and leading whitespace, `%PDF-d.d` followed by a line break, and
 * concrete PDF cross-reference/trailer/object syntax (`startxref` + offset + `%%EOF`, a 20-byte
 * `xref` entry, a `trailer << ... >>` dictionary, or a `/Type /XRef` stream object). Prose notes
 * merely mentioning `xref`, `trailer`, `%%EOF` or `endobj` lines read as text (#4032).
 */
function isPdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 64 * 1024));
  const stripped = head.startsWith("\u00ef\u00bb\u00bf") ? head.slice(3) : head;
  const trimmed = stripped.trimStart();
  if (!/^%PDF-\d\.\d[\r\n]/.test(trimmed)) return false;
  const tail = new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  const hasXrefStream = /(?:^|[\r\n])\d+\s+\d+\s+obj[\r\n\s]*<<[\s\S]*?\/Type\s*\/XRef\b/.test(
    trimmed,
  );
  if (hasXrefStream) return true;
  const hasIndirectObj =
    /(?:^|[\r\n])\d+\s+\d+\s+obj[\r\n\s]*(?:<<|\[|\d|\(|\/)/.test(trimmed) &&
    /(?:^|[\r\n])endobj(?:[\r\n\s]|$)/.test(trimmed);
  if (!hasIndirectObj) return false;
  const hasStartXref = /(?:^|[\r\n])startxref[\r\n]+\d+[\r\n]+%%EOF(?:[\r\n\s]|$)/.test(tail);
  const hasXrefTable =
    /(?:^|[\r\n])xref[\r\n]+\d+\s+\d+[\r\n]+\d{10}\s+\d{5}\s+[fn]/.test(tail) ||
    /(?:^|[\r\n])xref[\r\n]+\d+\s+\d+[\r\n]+\d{10}\s+\d{5}\s+[fn]/.test(trimmed);
  const hasTrailerDict =
    /(?:^|[\r\n])trailer[\r\n\s]*<<[\s\S]*?\/(?:Size|Root)\b/.test(tail) ||
    /(?:^|[\r\n])trailer[\r\n\s]*<<[\s\S]*?\/(?:Size|Root)\b/.test(trimmed);
  return hasStartXref || hasXrefTable || hasTrailerDict;
}

/**
 * The names of the streams and storages at the top of a compound file, from its directory (MS-CFB
 * 2.6): the root entry's children, a tree by their left and right siblings. Null when the
 * directory doesn't read.
 */
function topStreams(bytes: Uint8Array): Set<string> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 512) return null;
  const sectorSize = 1 << view.getUint16(30, true);
  if (sectorSize !== 512 && sectorSize !== 4096) return null;
  const offset = (sector: number) => (sector + 1) * sectorSize;
  const fat: number[] = [];
  for (let at = 0; at < 109; at++) {
    const sector = view.getUint32(76 + at * 4, true);
    if (sector >= 0xfffffffa) break;
    for (
      let entry = 0;
      entry < sectorSize / 4 && offset(sector) + entry * 4 + 4 <= bytes.length;
      entry++
    ) {
      fat.push(view.getUint32(offset(sector) + entry * 4, true));
    }
  }
  const entries: number[] = [];
  const seen = new Set<number>();
  for (let sector = view.getUint32(48, true); sector < 0xfffffffa; sector = fat[sector] ?? END) {
    if (seen.has(sector) || offset(sector + 1) > bytes.length) return null;
    seen.add(sector);
    for (let at = 0; at < sectorSize; at += 128) entries.push(offset(sector) + at);
  }
  const root = entries[0];
  if (root === undefined) return null;
  const names = new Set<string>();
  const visited = new Set<number>();
  const next = [view.getUint32(root + 76, true)];
  for (let index = next.pop(); index !== undefined; index = next.pop()) {
    if (index === NO_ENTRY) continue;
    const at = entries[index];
    if (at === undefined || visited.has(index)) return null;
    visited.add(index);
    const length = view.getUint16(at + 64, true);
    if (length < 2 || length > 64) return null;
    names.add(new TextDecoder("utf-16le").decode(bytes.subarray(at, at + length - 2)));
    next.push(view.getUint32(at + 68, true), view.getUint32(at + 72, true));
  }
  return names;
}

const END = 0xfffffffe;
const NO_ENTRY = 0xffffffff;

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
