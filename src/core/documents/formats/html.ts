/**
 * A saved .html file → text with its headings (#762). Our own small, tolerant
 * reader: pages in the wild leave tags unclosed, use a doctype, and put the
 * text inside anything; a browser still reads them, and so does this. Scripts,
 * styles and the page's `head` are left out, the body is read as Markdown
 * (headings as `#`s, a paragraph or list item its own block, a table's rows
 * one line each), and `markdownUnits` then cuts it into sections, as it does
 * a Markdown file. Pure: the worker indexes with it and the viewer shows what
 * it made.
 */
import type { UnitTable } from "../../../shared/units";
import { cellTable, shiftedDigits } from "../tableCells";
import { ExtractionError, tooLargeToOpen } from "./errors";
import { decodeHtml } from "./htmlEncoding";
import { decodeHtmlEntities } from "./htmlEntities";
import { RAW_TEXT, rawEnd } from "./htmlRaw";
import { htmlTitle } from "./htmlTitle";
import { type PageCell, pageRows, shownCells, spanned } from "./pageTable";
import { savedAddress } from "./savedAddress";
import type { TextTable } from "./unitTables";

/** The HTML of a page's article alone; null to read the whole page. */
export type ArticleOf = (source: string) => string | null;

/** The most of a page this reads: past it the file is refused, not walked, at every open. */
export const MAX_HTML_BYTES = 64 * 1024 * 1024;

/** Elements whose content is never read as the page's text. */
const SILENT = new Set(["script", "style", "noscript", "template", "svg", "head"]);

/** The elements that belong in a page's `head`: anything else closes it, as a browser does. */
const IN_HEAD = new Set([
  "title",
  "meta",
  "link",
  "base",
  "style",
  "script",
  "noscript",
  "template",
]);

/** Elements that start a block of their own. */
const BLOCKS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "caption",
  "dd",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "header",
  "hgroup",
  "html",
  "legend",
  "main",
  "nav",
  "p",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
  "ol",
]);

const HEADING = /^h([1-6])$/;

/** A block being read: its Markdown form, and the text gathered for it. */
interface Block {
  kind: "paragraph" | "heading" | "listItem" | "pre";
  level: number;
}

/** What a page says, and the tables among it. */
export interface HtmlText {
  markdown: string;
  tables: TextTable[];
}

/**
 * A saved .html file's text as Markdown, with its headings. Throws
 * `ExtractionError` when the bytes aren't text, or are too large to read here.
 * `textEncoding`: when given from a stored Document, decodes with that recorded reading (`null`
 * decodes as before #4032) so the viewer matches Passages. `articleOf`: as `savedPageReader` gives
 * it for a page a browser saved (#5152).
 */
export function htmlMarkdown(
  bytes: Uint8Array,
  textEncoding?: string | null,
  documentId?: string,
  articleOf?: ArticleOf,
): string {
  return readHtml(bytes, textEncoding, documentId, articleOf).markdown;
}

/** As `htmlMarkdown`, saying whether some of its characters may not have been read right (#4032). */
export function readHtml(
  bytes: Uint8Array,
  textEncoding?: string | null,
  documentId?: string,
  articleOf?: ArticleOf,
): HtmlText & { unsure: boolean; damaged: boolean; encoding: string } {
  if (bytes.byteLength > MAX_HTML_BYTES) {
    throw tooLargeToOpen(MAX_HTML_BYTES / (1024 * 1024));
  }
  const source = decodeHtml(bytes, textEncoding, documentId);
  if (source === null) {
    throw new ExtractionError("binary", "The file holds binary data, not text.");
  }
  return {
    ...readHtmlText(articleOf?.(source.text) ?? source.text),
    unsure: source.unsure,
    damaged: source.unsure && source.text.includes("\ufffd"),
    encoding: source.encoding,
  };
}

/**
 * The `>` that ends the tag starting at `lt`, skipping a quoted attribute's
 * own `>`; -1 at the end. A quote starts a value only after `=`, so the
 * apostrophe in `class=it's` is the value's, as a browser reads it.
 */
function tagEnd(source: string, lt: number): number {
  let quote = "";
  let equals = false;
  for (let at = lt + 1; at < source.length; at++) {
    const char = source[at] as string;
    if (quote !== "") {
      if (char === quote) quote = "";
      continue;
    }
    if (char === ">") return at;
    if (char === '"' || char === "'") {
      if (equals) {
        quote = char;
        equals = false;
      }
      continue;
    }
    if (char === "=") {
      equals = true;
      continue;
    }
    if (equals && !/\s/.test(char)) equals = false;
  }
  return -1;
}

/** As `htmlMarkdown`, from text already decoded. */
export const htmlTextToMarkdown = (source: string): string => readHtmlText(source).markdown;

interface OpenTable {
  rows: PageCell[][];
  places: number[];
  /** The rows its groups start at. */
  groups: Set<number>;
}

/** One with no value matches too, so a long word is never looked through again from its middle. */
const ATTRIBUTES = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;

/** An attribute's value in a start tag's source, as written. */
function attribute(tag: string, name: string): string | undefined {
  for (const [, written, double, single, bare] of tag.matchAll(ATTRIBUTES))
    if (written?.toLowerCase() === name) return double ?? single ?? bare;
  return undefined;
}

function readHtmlText(source: string): HtmlText {
  const out: string[] = [];
  const open: string[] = [];
  const counts = new Map<string, number>();
  let block: Block | null = null;
  let text = "";
  let silent = 0;
  let pre = "";
  let inPre = 0;
  let row: PageCell[] | null = null;
  let cell: PageCell | null = null;
  /** The tables open, and of each its rows and the blocks in `out` that wait for their words. */
  const inTables: OpenTable[] = [];
  const tables: { places: number[]; read: UnitTable | null }[] = [];
  let shift: "sup" | "sub" | null = null;

  const push = (name: string) => {
    open.push(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const pop = (): string | undefined => {
    const name = open.pop();
    if (name === undefined) return undefined;
    const left = (counts.get(name) ?? 0) - 1;
    if (left > 0) counts.set(name, left);
    else counts.delete(name);
    return name;
  };
  const isOpen = (name: string) => (counts.get(name) ?? 0) > 0;

  const flushBlock = () => {
    const value = text.replace(/[ \t\n]+/g, " ").trim();
    text = "";
    shift = null;
    const current = block;
    block = null;
    if (!current || value === "") return;
    if (current.kind === "heading") {
      out.push(`${"#".repeat(Math.min(6, Math.max(1, current.level)))}\t${value}`);
      return;
    }
    out.push(value);
  };

  const flushPre = () => {
    const value = pre
      .replace(/^\r?\n/, "")
      .replace(/\r\n?/g, "\n")
      .trimEnd();
    pre = "";
    if (value === "") return;
    out.push(value);
  };

  const endCell = () => {
    if (cell === null || row === null) return;
    row.push({ ...cell, text: cell.text.replace(/[ \t\n\r\f]+/g, " ").trim() });
    cell = null;
    shift = null;
  };
  const endRow = () => {
    endCell();
    if (row === null) return;
    if (inTables.length === 0) inTables.push({ rows: [], places: [], groups: new Set() });
    const table = inTables.at(-1);
    table?.rows.push(row);
    table?.places.push(out.push("") - 1);
    row = null;
  };
  const endTable = () => {
    endRow();
    const table = inTables.pop();
    if (!table) return;
    const rows = pageRows(table.rows, table.groups);
    const shown = rows.flatMap((each, at) =>
      each.cells.some(Boolean) ? [{ ...each, place: table.places[at] ?? 0 }] : [],
    );
    for (const each of shown) out[each.place] = shownCells(each).join(" | ");
    tables.push({
      places: shown.map(({ place }) => place),
      read: cellTable(
        shown.map(({ cells }) => cells),
        { covered: shown.map(({ covered }) => covered) },
      ),
    });
  };

  // Each element is pushed once and popped at most once, so a page of a
  // hundred thousand unclosed tags stays linear (#762).
  const closeUntil = (name: string) => {
    if (!isOpen(name)) return;
    while (open.length > 0) {
      const closed = pop();
      if (closed === undefined) return;
      if (SILENT.has(closed)) silent = Math.max(0, silent - 1);
      if (closed === "pre") {
        inPre = Math.max(0, inPre - 1);
        if (inPre === 0) {
          flushPre();
          block = null;
          text = "";
        }
      }
      if (closed === "tr") endRow();
      if (closed === "table") endTable();
      if (closed === "td" || closed === "th") endCell();
      if (closed === name) return;
    }
  };

  /** A block starts: whatever was being read ends first. */
  const startBlock = (kind: Block["kind"], level = 1) => {
    if (block) flushBlock();
    block = { kind, level };
  };

  let at = 0;
  while (at < source.length) {
    const lt = source.indexOf("<", at);
    if (lt < 0) {
      textAfter(source.slice(at));
      break;
    }
    if (lt > at) textAfter(source.slice(at, lt));
    // A `<` that starts no tag is the page's own character: "a < b" is text, as in a browser.
    if (!/[a-zA-Z/!?]/.test(source[lt + 1] ?? "")) {
      textAfter("<");
      at = lt + 1;
      continue;
    }
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      at = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const end = tagEnd(source, lt);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    const gt = tagEnd(source, lt);
    // A tag still open at the end of the file is left out, as a browser leaves it out.
    if (gt < 0) break;
    const tag = source.slice(lt + 1, gt);
    at = gt + 1;
    if (tag.startsWith("/")) {
      const name = tag.slice(1).trim().toLowerCase().split(/\s/)[0] ?? "";
      if (SILENT.has(name) && isOpen(name)) closeUntil(name);
      else closeTag(name);
      continue;
    }
    const name = /^[a-zA-Z][^\s/>]*/.exec(tag)?.[0].toLowerCase() ?? "";
    if (name === "") continue;
    const selfClosing = /\/\s*$/.test(tag);
    startTag(name, tag, selfClosing);
    // A script, style, textarea or title is raw text until its own end tag: a "<" in it
    // is not markup, and "a<b&&c>d" must not open or close elements (#762). Inside svg or
    // math only a title is not raw text, and an unclosed one must not swallow the page (#2439).
    if (
      !selfClosing &&
      RAW_TEXT.has(name) &&
      !(name === "title" && (isOpen("svg") || isOpen("math")))
    ) {
      const end = rawEnd(source, at, name);
      const raw = source.slice(at, end < 0 ? source.length : end);
      if (name === "textarea" || name === "title") textAfter(raw);
      at = end < 0 ? source.length : end;
    }
  }

  function textAfter(raw: string, decoded = false) {
    const value = decoded ? raw : decodeHtmlEntities(raw);
    // A `head` a page never closes is closed by the first words of its body, as a browser does.
    if (silent > 0) {
      // Only the head's own text closes it; a title's or a style's is the head's.
      if (open.at(-1) === "head" && value.trim() !== "") closeUntil("head");
      else return;
    }
    if (inPre > 0) {
      pre += value;
      return;
    }
    const said = shift ? shiftedDigits(value, shift === "sup") : value;
    if (cell !== null) cell.text += said;
    else if (block) text += said;
    else if (value.trim() !== "") {
      startBlock("paragraph");
      text += said;
    }
  }

  function startTag(name: string, tag: string, selfClosing: boolean) {
    // A `head` a page never closes is closed by the first element that isn't its own, as a browser does.
    if (silent > 0 && isOpen("head") && name !== "head" && !IN_HEAD.has(name)) {
      closeUntil("head");
    }
    if (name === "br") {
      if (silent > 0) return;
      if (inPre > 0) pre += "\n";
      else if (cell !== null) cell.text += "\n";
      else if (block) text += "\n";
      return;
    }
    if (!selfClosing) push(name);
    if (SILENT.has(name)) {
      if (!selfClosing) silent++;
      return;
    }
    if (silent > 0) return;
    if (name === "pre") {
      inPre++;
      if (inPre === 1) startBlock("pre");
      return;
    }
    if (name === "sup" || name === "sub") {
      if (!selfClosing) shift = name;
      return;
    }
    if (name === "table") {
      endRow();
      inTables.push({ rows: [], places: [], groups: new Set() });
    }
    if (name === "thead" || name === "tbody" || name === "tfoot") {
      endRow();
      inTables.at(-1)?.groups.add(inTables.at(-1)?.rows.length ?? 0);
    }
    const heading = HEADING.exec(name);
    if (cell !== null && (heading || name === "li" || BLOCKS.has(name))) cell.text += "\n";
    if (heading) {
      startBlock("heading", Number(heading[1]));
      return;
    }
    if (name === "tr") {
      flushBlock();
      endRow();
      row = [];
      return;
    }
    if (name === "td" || name === "th") {
      endCell();
      if (row === null) row = [];
      cell = {
        text: "",
        colspan: spanned(attribute(tag, "colspan"), "columns"),
        rowspan: spanned(attribute(tag, "rowspan"), "rows"),
      };
      return;
    }
    if (name === "li") {
      startBlock("listItem");
      return;
    }
    if (name === "dt" || name === "dd") {
      startBlock("paragraph");
      return;
    }
    if (BLOCKS.has(name)) {
      startBlock("paragraph");
      return;
    }
    if (name === "img") {
      const value = decodeHtmlEntities(attribute(tag, "alt") ?? "", { attribute: true }).trim();
      // Already read as an attribute: the text must not read its legacy names again.
      if (value !== "") textAfter(value, true);
    }
  }

  function closeTag(name: string) {
    // An end tag ends its block whether or not the element was opened (HTML leaves tags out);
    // closing up the stack also restores the silence a closed `head`, `style` or `script` had.
    if (HEADING.test(name) || name === "li" || BLOCKS.has(name)) {
      if (cell !== null) cell.text += "\n";
      flushBlock();
    }
    if (name === shift) shift = null;
    closeUntil(name);
  }

  flushBlock();
  if (inPre > 0) flushPre();
  endRow();
  while (inTables.length > 0) endTable();
  const lineOf: number[] = [];
  let line = 0;
  for (const each of out) {
    lineOf.push(line);
    if (each !== "") line += (each.match(/\n/g)?.length ?? 0) + 2;
  }
  const markdown = out
    .filter(Boolean)
    .join("\n\n")
    .replace(/[ \t]+$/gm, "");
  return {
    markdown: markdown === "" ? "" : `${markdown}\n`,
    tables: tables.map(({ places, read }) => ({
      lines: places.map((place) => lineOf[place] ?? 0),
      read,
    })),
  };
}

/** A saved .html file's title, from bytes decoded as the page says it is. */
export function htmlHeadOf(bytes: Uint8Array): { title: string | null; savedFrom: string | null } {
  const source = decodeHtml(bytes);
  return source === null
    ? { title: null, savedFrom: null }
    : { title: htmlTitle(source.text), savedFrom: savedAddress(source.text) };
}
