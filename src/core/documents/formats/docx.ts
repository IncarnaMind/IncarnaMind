/**
 * Word (.docx) → Units: one per heading section, labelled with the heading
 * path, in reading order (ADR-0011: Word is cited by section, not by page).
 * A section longer than `MAX_SECTION_CHARS` is split at paragraph ends into
 * parts. Footnotes and endnotes form one last Unit.
 *
 * Read: body paragraphs and tables, in order (a table row is one line, its
 * cells separated by tabs), runs, tabs, breaks, hyperlinks, insertions,
 * equations (./mathText), content controls and custom XML, one branch of `mc:AlternateContent`, and
 * a paragraph's text boxes, on lines of their own after it. The number Word
 * draws before a paragraph ("5.2", "第五条") is read before it, outside tables
 * (./docxNumbers, #5023). Left out: deleted text, the place text was
 * moved from, field instructions, hidden text (./wordHidden), the reading above a Chinese or
 * Japanese word, and bullets. Headings
 * are found from styles.xml, by name ("heading N") or outline level, so
 * localised style ids work. Ported from the office-formats spike.
 *
 * Headers and footers aren't in a Unit's text, which would repeat them in
 * every section; each Unit keeps those of the Word sections it is in as its
 * `runningText`, for the scale they may state ("£'000", #2365).
 *
 * Comments (#76) are read into the Unit their reference mark is in, where
 * the viewer shows them beside the pages (where their range starts, for one
 * with no mark), after that Unit's own text: each after a blank line,
 * anchored as "comment" and its id, and named with its author in the Unit's
 * label, so a quote of it is cited at its section, as a comment by its
 * author. Comments anchored only in headers or footers, which aren't in a
 * Unit's text, are left out.
 */

import { LIST_NUMBER_END, withListNumber } from "../../../shared/listNumbers";
import { type TextUnit, UnitBuilder } from "../../../shared/units";
import { cellTable, headingRowsOf, isFigure } from "../tableCells";
import { addComments, commentAnchors, commentsAt, type DocxComment } from "./docxCommentAnchors";
import { rowsOf } from "./docxControls";
import { hasSubstantiveHeaders } from "./docxHeaders";
import { drawnNumbers } from "./docxNumbers";
import { type RunMarks, runText } from "./docxRuns";
import { type DocxStyles, docxStyles } from "./docxStyles";
import { type WordPicture, wordPicturesIn } from "./drawnPicture";
import { chartText as readChartText } from "./officeChart";
import { mainRootOf, OfficePackage, partOfType, type Relationships } from "./officePackage";
import { type ReadTable, tablesIn } from "./unitTables";
import { type HidesRun, hidesRuns } from "./wordHidden";
import { readStyleTable } from "./wordStyleTable";
import { child, descendants, elements, local, parseXml, type XmlElement } from "./xml";
import { openPackage, type ZipArchive } from "./zip";

/** A section longer than this many characters is split into parts at paragraph ends. */
export const MAX_SECTION_CHARS = 6000;

interface Paragraph extends RunMarks {
  /** Empty only for a paragraph read for its comments or drawings, or for the section it ends. */
  text: string;
  /** The number Word draws before it; not kept in a cell, whose figures are read by their column. */
  number?: string;
  /** A table's row: the table, counted in the body from 0, and its cells, one for each column of its grid. */
  row?: { table: number; cells: string[]; covered?: boolean[] };
  /** 0 for a Title, 1–9 for headings, null for body text. */
  level: number | null;
  /** The properties of the Word section this paragraph ends, when it ends one. */
  sectionEnd?: XmlElement;
}

const holdsMarks = ({ references, starts, drawings = [], charts = [] }: RunMarks) =>
  references.length > 0 || starts.length > 0 || drawings.length > 0 || charts.length > 0;

/** The text of paragraphs read, without those read only for their comments, joined by `separator`. */
const textOf = (paragraphs: readonly Paragraph[], separator: string) =>
  paragraphs
    .filter((paragraph) => paragraph.text)
    .map((paragraph) => paragraph.text)
    .join(separator);

/** A cell's paragraphs on one line of its row, its tabs a space so the row's own tabs part its cells. */
const cellText = (paragraphs: readonly Paragraph[]) =>
  textOf(paragraphs, " ").replace(/\s+/g, " ").trim();

/** Word's most columns in a table: a count past it is a damaged file's, not a grid's. */
const MAX_GRID_COLUMNS = 63;

/** How many grid columns `element` (a gridSpan, gridBefore or gridAfter) counts; `none` without one. */
export function gridCount(element: XmlElement | undefined, none: number): number {
  const count = Number(element?.attrs["w:val"]);
  return Number.isInteger(count) && count >= 0 ? Math.min(count, MAX_GRID_COLUMNS) : none;
}

const spanOf = (cell: XmlElement) =>
  Math.max(1, gridCount(child(child(cell, "w:tcPr") ?? cell, "w:gridSpan"), 1));

/** What a file's text is read with, and the paragraphs met that hold hidden words, those shown. */
interface Reading extends DocxStyles {
  hides: HidesRun;
  hidden: string[];
}

/** A paragraph as it reads with its hidden words shown. */
const shownWhole = (paragraph: XmlElement, { raised }: Reading, number?: string): string => {
  const text = runText(paragraph, { references: [], starts: [] }, raised).trim();
  return number ? withListNumber(number, text) : text;
};

function readBlocks(
  container: XmlElement,
  styles: Reading,
  out: Paragraph[],
  tables = { count: 0 },
): void {
  for (const element of elements(container)) {
    if (element.name === "w:p") {
      const pPr = child(element, "w:pPr");
      const styleId = pPr && child(pPr, "w:pStyle")?.attrs["w:val"];
      const outline = pPr && child(pPr, "w:outlineLvl")?.attrs["w:val"];
      const boxes: XmlElement[] = [];
      const marks: RunMarks = { references: [], starts: [], drawings: [], charts: [] };
      const hides = (rPr: XmlElement | undefined) => styles.hides(rPr, styleId);
      const hidden: string[] = [];
      const text = runText(element, { ...marks, boxes, hides, hidden }, styles.raised).trim();
      const level =
        styleId !== undefined && styles.levels.has(styleId)
          ? (styles.levels.get(styleId) as number)
          : outline !== undefined && Number(outline) < 9
            ? Number(outline) + 1
            : null;
      const sectionEnd = pPr && child(pPr, "w:sectPr");
      const ends = sectionEnd ? { sectionEnd } : {};
      const number = styles.numbers?.get(element);
      if (hidden.length > 0) styles.hidden.push(shownWhole(element, styles, number));
      if (text) out.push({ text, level, ...marks, ...ends, ...(number && { number }) });
      else if (holdsMarks(marks) || sectionEnd) out.push({ text, level: null, ...marks, ...ends });
      for (const box of boxes) {
        const inner: Paragraph[] = [];
        readBlocks(box, styles, inner, tables);
        out.push(...inner.map((each) => ({ ...each, level: null })));
      }
    } else if (element.name === "w:tbl") {
      const table = tables.count++;
      const collected = rowsOf(element, new Set(), () => {}).map(
        ({ element: row, cells: held }) => {
          const drawings: XmlElement[] = [];
          const charts: string[] = [];
          const marks: RunMarks = { references: [], starts: [], drawings, charts };
          const trPr = child(row, "w:trPr");
          const deleted = trPr !== undefined && child(trPr, "w:del") !== undefined;
          const skipped = (name: string) =>
            Array.from({ length: gridCount(trPr && child(trPr, name), 0) }, () => "");
          // A merged cell keeps its grid's columns (#448): the cells right of one spanning two
          // columns stay under their own headings, and a row starting further along the grid
          // starts there.
          const cells: string[] = [];
          const covered: boolean[] = [];
          const continued: boolean[] = [];
          const hiddenBefore = styles.hidden.length;
          for (const cell of held) {
            const tcPr = child(cell, "w:tcPr");
            const cellDeleted =
              deleted || (tcPr !== undefined && child(tcPr, "w:cellDel") !== undefined);
            if (cellDeleted && !deleted) continue;
            const inner: Paragraph[] = [];
            if (!cellDeleted) readBlocks(cell, styles, inner);
            for (const paragraph of inner) {
              marks.references.push(...paragraph.references);
              marks.starts.push(...paragraph.starts);
              drawings.push(...(paragraph.drawings ?? []));
              charts.push(...(paragraph.charts ?? []));
            }
            const vMerge = tcPr && child(tcPr, "w:vMerge");
            const continues =
              vMerge !== undefined &&
              (vMerge.attrs["w:val"] === undefined || vMerge.attrs["w:val"] === "continue");
            const span = spanOf(cell);
            cells.push(cellDeleted ? "" : cellText(inner));
            covered.push(false);
            continued.push(continues);
            for (let at = 1; at < span; at++) {
              cells.push("");
              covered.push(true);
              continued.push(false);
            }
          }
          if (styles.hidden.length > hiddenBefore)
            styles.hidden.push(
              descendants(row, "w:p")
                .map((each) => shownWhole(each, styles))
                .join(" "),
            );
          const before = skipped("w:gridBefore");
          cells.unshift(...before);
          covered.unshift(...before.map(() => false));
          continued.unshift(...before.map(() => false));
          const after = skipped("w:gridAfter");
          cells.push(...after);
          covered.push(...after.map(() => false));
          continued.push(...after.map(() => false));
          return { marks, cells, covered, continued, deleted };
        },
      );
      // A merge repeats the text it continues down the body's rows, not into another heading row,
      // and never a figure, which would count twice.
      const starts: string[] = [];
      const startedAt: number[] = [];
      const headingRows = headingRowsOf(
        collected.map((row) => row.cells),
        { covered: collected.map((row) => row.covered) },
      );
      for (const [at, row] of collected.entries()) {
        for (let column = 0; column < row.cells.length; column++) {
          const start = starts[column];
          if (
            row.continued[column] &&
            !row.deleted &&
            start &&
            !isFigure(start) &&
            (startedAt[column] ?? -1) >= headingRows
          )
            row.cells[column] = start;
        }
        for (let column = 0; column < row.cells.length; column++) {
          if (!row.continued[column]) {
            starts[column] = row.cells[column] ?? "";
            startedAt[column] = at;
          }
        }
      }
      for (const { marks, cells, covered } of collected) {
        const filled = cells.some((cell) => cell !== "");
        const text = filled ? cells.join("\t") : "";
        if (filled) out.push({ text, level: null, ...marks, row: { table, cells, covered } });
        else if (holdsMarks(marks)) out.push({ text, level: null, ...marks });
      }
    } else if (element.name === "w:sdt") {
      const content = child(element, "w:sdtContent");
      if (content) readBlocks(content, styles, out, tables);
    } else if (element.name === "w:customXml") {
      readBlocks(element, styles, out, tables);
    }
  }
}

/** The Document's comments with text, by id, from its comments part. */
function readComments(xml: string | undefined, styles: Reading): Map<string, DocxComment> {
  const comments = new Map<string, DocxComment>();
  if (!xml) return comments;
  for (const comment of elements(parseXml(xml)).filter((each) => each.name === "w:comment")) {
    const id = comment.attrs["w:id"];
    const inner: Paragraph[] = [];
    readBlocks(comment, styles, inner);
    const text = textOf(inner, "\n");
    if (id === undefined || !text) continue;
    const author = comment.attrs["w:author"]?.trim();
    comments.set(id, { author: author || null, text });
  }
  return comments;
}

/**
 * The text of each Word section's headers and footers, in the order the sections run: the last
 * section's properties are the body's own. A section without a header or footer of a kind (first
 * page, even pages, the rest) keeps the one before it, as Word shows it. A header or footer
 * part that can't be parsed reads as empty: the body is read as without it.
 */
async function runningTexts(
  zip: ZipArchive,
  rels: Relationships,
  sections: readonly (XmlElement | undefined)[],
  styles: Reading,
): Promise<{ texts: string[]; headers: string[]; footers: string[] }> {
  const parts = new Map<string, string>();
  const headerParts = new Set<string>();
  const footerParts = new Set<string>();
  const textOfPart = async (part: string) => {
    let text = parts.get(part);
    if (text === undefined) {
      const inner: Paragraph[] = [];
      try {
        const xml = await zip.readText(part);
        if (xml) readBlocks(parseXml(xml), styles, inner);
      } catch {
        inner.length = 0;
      }
      text = textOf(inner, "\n");
      parts.set(part, text);
    }
    return text;
  };
  const current = new Map<string, string>();
  const texts: string[] = [];
  for (const section of sections) {
    for (const reference of section ? elements(section) : []) {
      const kind = local(reference.name);
      if (kind !== "headerReference" && kind !== "footerReference") continue;
      const target = rels.get(reference.attrs["r:id"] ?? "");
      if (target && !target.external) {
        current.set(`${kind} ${reference.attrs["w:type"] ?? "default"}`, target.target);
        if (kind === "headerReference") headerParts.add(target.target);
        else footerParts.add(target.target);
      }
    }
    const written = await Promise.all([...new Set(current.values())].map(textOfPart));
    texts.push([...new Set(written.filter(Boolean))].join("\n"));
  }
  const headers = [...headerParts].map((part) => parts.get(part) ?? "").filter(Boolean);
  const footers = [...footerParts].map((part) => parts.get(part) ?? "").filter(Boolean);
  return { texts, headers, footers };
}

function readTables(paragraphs: readonly Paragraph[]): Map<number, ReadTable> {
  const rows = new Map<number, NonNullable<Paragraph["row"]>[]>();
  for (const { row } of paragraphs) {
    if (!row) continue;
    const held = rows.get(row.table);
    if (held) held.push(row);
    else rows.set(row.table, [row]);
  }
  return new Map(
    [...rows].map(([table, held]) => [
      table,
      {
        count: held.length,
        read: cellTable(
          held.map((row) => row.cells),
          { covered: held.map((row) => row.covered ?? []) },
        ),
      },
    ]),
  );
}

/** A heading of the Document, for the viewer's outline. */
export interface DocxHeading {
  /** From 1. */
  level: number;
  text: string;
  /** The Unit the heading starts. */
  unit: number;
}

export interface DocxResult {
  units: TextUnit[];
  headings: DocxHeading[];
  /** How many paragraphs its body holds, the empty ones and those in tables among them. */
  paragraphs: number;
  /** The ids of the paragraph styles that are headings: the viewer finds headings by them. */
  headingStyles: string[];
  /** Relationships parts that couldn't be read; the rest was read without what they name. */
  unreadable: string[];
  /**
   * The files embedded in its text (a workbook, say), by name, which aren't read (#4032). A chart's
   * own workbook isn't one: its relationship is the chart's, not the text's.
   */
  embedded: string[];
  /** The paragraphs that hold hidden words, whole: no Unit has those words (#5198). */
  hidden: string[];
  /** The pictures its text shows, in order, each with the Unit it stands in. */
  pictures: (WordPicture & { unit: number })[];
  /** Whether any header holds text beyond page numbers, dates, or the title repeated. */
  unreadHeaders?: true;
  unreadFooters?: true;
}

/** The relationship types an object embedded in the text is kept under: another package, or OLE. */
const EMBEDDED_TYPES = ["/package", "/oleObject"];

export async function extractDocx(bytes: Uint8Array, fileName?: string): Promise<DocxResult> {
  const zip = openPackage(bytes);
  const pkg = new OfficePackage(zip);
  const main = await pkg.mainPart("word/document.xml");
  const document = mainRootOf(await zip.readText(main), main, "document", "Not a Word document");
  const rels = await pkg.relationships(main);
  const stylesXml = await zip.readText(partOfType(rels, "/styles", "word/styles.xml"));
  const styleTable = readStyleTable(stylesXml ? parseXml(stylesXml) : undefined);
  const styles: Reading = {
    ...docxStyles(styleTable),
    hides: hidesRuns(styleTable),
    hidden: [],
  };
  const body = child(document, "w:body");
  const paragraphs: Paragraph[] = [];
  if (body) {
    const xml = await zip.readText(partOfType(rels, "/numbering", "word/numbering.xml"));
    const numbers = xml ? drawnNumbers(body, parseXml(xml), styleTable) : undefined;
    readBlocks(body, { ...styles, numbers }, paragraphs);
  }
  const comments = readComments(
    await zip.readText(partOfType(rels, "/comments", "word/comments.xml")),
    styles,
  );
  const anchors = commentAnchors(paragraphs);
  const running = await runningTexts(
    zip,
    rels,
    [
      ...paragraphs.flatMap((paragraph) => (paragraph.sectionEnd ? [paragraph.sectionEnd] : [])),
      body && child(body, "w:sectPr"),
    ],
    styles,
  );
  const chartTexts = new Map<string, string>();
  for (const id of new Set(paragraphs.flatMap((paragraph) => paragraph.charts ?? []))) {
    const rel = rels.get(id);
    if (!rel || rel.external || !rel.type.endsWith("/chart")) continue;
    try {
      const xml = await zip.readText(rel.target);
      const text = xml ? readChartText(xml).trim() : "";
      if (text) chartTexts.set(id, text);
    } catch {
      // Unreadable chart part leaves the document's body text intact.
    }
  }

  const units: TextUnit[] = [];
  const headings: DocxHeading[] = [];
  const path: string[] = [];
  const headed = paragraphs.some(
    (paragraph) => paragraph.text && paragraph.level !== null && paragraph.level > 0,
  );
  const tables = readTables(paragraphs);
  let builder = new UnitBuilder();
  /** The table rows in the Unit being built: each its table and its place in it, from 0. */
  let tableRows: { table: number; index: number }[] = [];
  const rowCounts = new Map<number, number>();
  let part = 1;
  /** The comments anchored in the Unit being built, added after its text. */
  let pending: string[] = [];
  /** The Word sections the Unit being built is in. */
  let inSections = new Set<number>();
  let section = 0;
  const pictures: DocxResult["pictures"] = [];
  const flush = () => {
    const added = addComments(builder, pending, comments);
    const unitTables = tablesIn(tableRows, tables);
    if (!builder.empty) {
      const heading = path.filter(Boolean);
      const runningText = [...new Set([...inSections].map((each) => running.texts[each] ?? ""))]
        .filter(Boolean)
        .join("\n");
      units.push({
        page: units.length + 1,
        kind: "section",
        label: {
          path: heading,
          ...(part > 1 ? { part } : {}),
          ...(heading.length === 0 && headed ? { beforeHeading: true } : {}),
          ...(added.length > 0 ? { comments: added } : {}),
          ...(unitTables.length > 0 ? { tables: unitTables } : {}),
        },
        text: builder.text,
        anchors: builder.anchors,
        ...(runningText ? { runningText } : {}),
      });
    }
    builder = new UnitBuilder();
    tableRows = [];
    pending = [];
    inSections = new Set();
  };

  let read = 0;
  let chartCount = 0;
  // A long section is split where it was before numbers were read, so its Citations keep their part.
  let length = 0;
  paragraphs.forEach((paragraph, index) => {
    if (paragraph.text) {
      const text = paragraph.number
        ? withListNumber(paragraph.number, paragraph.text)
        : paragraph.text;
      if (paragraph.level !== null && paragraph.level > 0) {
        flush();
        path.length = paragraph.level - 1;
        path[paragraph.level - 1] = text;
        part = 1;
        length = 0;
        headings.push({
          level: paragraph.level,
          text: text.replace(LIST_NUMBER_END, " "),
          unit: units.length + 1,
        });
      } else if (length + paragraph.text.length > MAX_SECTION_CHARS && !builder.empty) {
        flush();
        part++;
        length = 0;
      }
      read++;
      length += paragraph.text.length + (builder.empty ? 0 : 1);
      builder.add(text, `p${read}`);
      if (paragraph.row) {
        const { table } = paragraph.row;
        const index = rowCounts.get(table) ?? 0;
        tableRows.push({ table, index });
        rowCounts.set(table, index + 1);
      }
      inSections.add(section);
    }
    for (const id of paragraph.charts ?? []) {
      const text = chartTexts.get(id);
      if (!text) continue;
      if (length + text.length > MAX_SECTION_CHARS && !builder.empty) {
        flush();
        part++;
        length = 0;
      }
      chartCount++;
      length += text.length + (builder.empty ? 0 : 1);
      builder.add(text, `chart${chartCount}`);
      inSections.add(section);
    }
    pending.push(...commentsAt(paragraph, index, anchors));
    for (const drawing of paragraph.drawings ?? []) {
      const unit = units.length + 1;
      pictures.push(...wordPicturesIn(drawing).map((picture) => ({ ...picture, unit })));
    }
    if (paragraph.sectionEnd) section++;
  });
  flush();
  const sections = units.length;

  // Footnotes and endnotes: one Unit at the end, each note anchored, then the comments in them.
  const notes = new UnitBuilder();
  const inNotes: Paragraph[] = [];
  for (const [type, usual, tag] of [
    ["/footnotes", "word/footnotes.xml", "w:footnote"],
    ["/endnotes", "word/endnotes.xml", "w:endnote"],
  ] as const) {
    const xml = await zip.readText(partOfType(rels, type, usual));
    if (!xml) continue;
    for (const note of elements(parseXml(xml)).filter((each) => each.name === tag)) {
      if (note.attrs["w:type"]) continue; // separators
      const inner: Paragraph[] = [];
      readBlocks(note, styles, inner);
      notes.add(textOf(inner, "\n"), `${local(tag)}${note.attrs["w:id"]}`);
      inNotes.push(...inner);
    }
  }
  const unanchored = [...new Set(inNotes.flatMap((each) => [...each.references, ...each.starts]))];
  const noteComments = addComments(
    notes,
    unanchored.filter((id) => !anchors.has(id)),
    comments,
  );
  if (!notes.empty) {
    units.push({
      page: units.length + 1,
      kind: "section",
      label: {
        path: [],
        notes: true,
        ...(noteComments.length > 0 ? { comments: noteComments } : {}),
      },
      text: notes.text,
      anchors: notes.anchors,
    });
  }
  const titleCandidates: string[] = [];
  for (const paragraph of paragraphs) {
    if (!paragraph.text) continue;
    if (paragraph.level === 0 || paragraph.level === 1) titleCandidates.push(paragraph.text);
    else if (titleCandidates.length === 0 && paragraph.text.length <= 200)
      titleCandidates.push(paragraph.text);
    if (titleCandidates.length >= 3) break;
  }
  if ((running.headers.length > 0 || running.footers.length > 0) && zip.has("docProps/core.xml")) {
    try {
      const coreXml = await zip.readText("docProps/core.xml");
      const coreTitle = coreXml ? descendants(parseXml(coreXml), "title")[0] : undefined;
      const titleText = coreTitle?.children
        .filter((each) => typeof each === "string")
        .join("")
        .trim();
      if (titleText) titleCandidates.push(titleText);
    } catch {
      // Unreadable or broken core properties leave header classification with body titles alone.
    }
  }
  const unreadHeaders = hasSubstantiveHeaders(running.headers, titleCandidates);
  if (fileName) titleCandidates.push(fileName, fileName.replace(/\.[^.]+$/u, ""));
  const unreadFooters = hasSubstantiveHeaders(running.footers, titleCandidates, true);
  return {
    units,
    headings,
    headingStyles: [...styles.levels].filter(([, level]) => level > 0).map(([id]) => id),
    unreadable: pkg.unreadable,
    hidden: styles.hidden,
    ...(unreadHeaders && { unreadHeaders: true as const }),
    ...(unreadFooters && { unreadFooters: true as const }),
    // One after the last of the text stands in the last section.
    paragraphs: body ? descendants(body, "w:p").length : 0,
    pictures: pictures.map((each) => ({ ...each, unit: Math.min(each.unit, sections) })),
    embedded: [...rels.values()].flatMap((rel) =>
      !rel.external && EMBEDDED_TYPES.some((type) => rel.type.endsWith(type))
        ? [rel.target.slice(rel.target.lastIndexOf("/") + 1)]
        : [],
    ),
  };
}
