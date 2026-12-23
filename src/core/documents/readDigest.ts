/**
 * One value for everything read of a file, so a new version that reads the same is told from one
 * that doesn't (#5027): a footer's date, or the file only saved again, changes the bytes and no
 * result. It errs one way: a part of the file it doesn't know counts, so a difference is never
 * missed, and a kind whose pictures can't be compared (a PDF, a web page, a picture) has none.
 */
import { createHash } from "node:crypto";
import type { DocumentKind } from "../api";
import { isPackageKind, openPackage, type ZipArchive } from "./formats/zip";
import type { PageText } from "./passages";
import type { Processed } from "./processing";

const WHOLE_IN_TEXT: ReadonlySet<DocumentKind> = new Set(["text", "markdown", "csv", "transcript"]);

/** Parts that say nothing a check reads, and those whose words are in the Units already. */
const LEFT_OUT = [
  /^\[Content_Types\]\.xml$/,
  /^_rels\//,
  /^docProps\//,
  /^customXml\//,
  /\/theme\//,
  /\/printerSettings\//,
  /^word\/(_rels\/)?(header|footer|settings|fontTable)\d*\.xml(\.rels)?$/,
  /^word\/(styles|stylesWithEffects|webSettings|people|comments\w*)\.xml$/,
  /^ppt\/(slideMasters|slideLayouts|notesMasters|handoutMasters|changesInfos)\//,
  /^ppt\/(presProps|viewProps|tableStyles|revisionInfo)\.xml$/,
  /^xl\/(workbook|styles|sharedStrings|calcChain)\.xml$/,
];

const TO_LEFT_OUT =
  /\/(?:theme|printerSettings|customXml|header|footer|settings|webSettings|fontTable|styles|stylesWithEffects|people|comments\w*)"/;

const RELATIONSHIPS = /\.rels$/;
const WORD_TEXT = /^word\/(document\d*|footnotes|endnotes)\.xml$/;
const SLIDE = /^ppt\/(slides|notesSlides)\/[^/]+\.xml$/;
const SHEET = /^xl\/worksheets\/[^/]+\.xml$/;

/** What Word writes anew each time it saves, and the page's own setup. */
const wordText = (xml: string) =>
  xml
    .replace(/<w:sectPr\b(?:[^>]*\/>|[\s\S]*?<\/w:sectPr>)/g, "")
    .replace(/<w:(?:lastRenderedPageBreak|proofErr|bookmarkStart|bookmarkEnd)\b[^>]*>/g, "")
    .replace(/ (?:w:rsid\w*|w14:paraId|w14:textId|wp14:anchorId|wp14:editId)="[^"]*"/g, "");

/** A slide without its date, footer and number. */
const slideText = (xml: string) =>
  xml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, (shape) =>
    /<p:ph\b[^>]*\btype="(?:dt|ftr|sldNum)"/.test(shape) ? "" : shape,
  );

/** Each cell's place, formula and value; a shared string's number moves with others, and its words are in the Units. */
function sheetCells(xml: string): string {
  const cells: string[] = [];
  for (const [, attributes = "", content = ""] of xml.matchAll(
    /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g,
  )) {
    if (!content) continue;
    const at = /\br="([^"]*)"/.exec(attributes)?.[1] ?? "";
    const type = /\bt="([^"]*)"/.exec(attributes)?.[1] ?? "";
    const value = type === "s" ? content.replace(/<(?:\w+:)?v>[^<]*<\/(?:\w+:)?v>/g, "") : content;
    cells.push(`${at} ${type} ${value}`);
  }
  return cells.join("\n");
}

const relationships = (xml: string) =>
  [...xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)]
    .map(([each]) => each)
    .filter((each) => !TO_LEFT_OUT.test(each))
    .sort()
    .join("\n");

const readerOf = (name: string): ((xml: string) => string) | null =>
  RELATIONSHIPS.test(name)
    ? relationships
    : WORD_TEXT.test(name)
      ? wordText
      : SLIDE.test(name)
        ? slideText
        : SHEET.test(name)
          ? sheetCells
          : null;

async function packageParts(zip: ZipArchive): Promise<string[]> {
  const parts: string[] = [];
  for (const name of zip.names().sort()) {
    if (name.endsWith("/") || LEFT_OUT.some((each) => each.test(name))) continue;
    const read = readerOf(name);
    if (read) parts.push(name, read((await zip.readText(name)) ?? ""));
    else {
      const raw = zip.raw(name);
      parts.push(name, `${raw?.crc32} ${raw?.size}`);
    }
  }
  return parts;
}

/** `pages`: its Units as stored. Null where the file's versions can't be compared this way. */
async function readDigest(
  kind: DocumentKind,
  bytes: Uint8Array,
  pages: readonly PageText[],
): Promise<string | null> {
  if (!WHOLE_IN_TEXT.has(kind) && !isPackageKind(kind)) return null;
  const hash = createHash("sha256");
  const add = (text: string) => hash.update(`${text.length}\n`).update(text);
  add(JSON.stringify(pages));
  if (isPackageKind(kind)) for (const part of await packageParts(openPackage(bytes))) add(part);
  return hash.digest("hex");
}

/** A version with something unread has no digest: what was left out may differ. */
export async function withReadDigest<Read extends { processed: Processed }>(
  kind: DocumentKind,
  bytes: Uint8Array,
  read: Read,
): Promise<Read> {
  const { processed } = read;
  if (processed.outcome !== "ready" || processed.unread || processed.parts) return read;
  try {
    const digest = await readDigest(kind, bytes, processed.pages);
    return { ...read, processed: { ...processed, readDigest: digest } };
  } catch {
    // A part too large or damaged: the file was read without it, and is never taken for the same.
    return read;
  }
}
