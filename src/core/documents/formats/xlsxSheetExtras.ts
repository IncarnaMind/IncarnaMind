/**
 * Words over a workbook's sheets that don't live in cells: cell notes (legacy comments and
 * threaded comments), text boxes drawn on a sheet, and chart text on chart-only sheets.
 * Read in the same `OfficePackage` pass as the sheets so no file is opened twice.
 */
import { SAYS } from "../../../shared/inlineText";
import { type TextUnit, UnitBuilder, type UnitComment } from "../../../shared/units";
import { paragraphs } from "./drawingText";
import type { Sheet } from "./grid";
import { chartText as readChartText } from "./officeChart";
import type { OfficePackage, Relationships } from "./officePackage";
import { cellContextReader } from "./sheetHeadings";
import { child, descendants, elements, local, parseXml, textOf, type XmlElement } from "./xml";

export interface SheetNote {
  ref: string;
  author: string | null;
  text: string;
}

export interface SheetExtra {
  sheet: string;
  textBoxes: string[];
  notes: SheetNote[];
  chartText?: string;
}

export interface SheetExtraTarget {
  name: string;
  part: string;
  drawingId?: string;
  isChartSheet: boolean;
}

const stripAuthorPrefix = (body: string, author: string | null): string => {
  if (!author) return body;
  if (body.startsWith(`${author}:`) || body.startsWith(`${author}：`)) {
    return body.slice(author.length + 1).trim();
  }
  return body;
};

async function readLegacyNotes(
  pkg: OfficePackage,
  part: string,
  skipThreadedPlaceholders: boolean,
): Promise<SheetNote[]> {
  if (!pkg.zip.has(part)) return [];
  let root: XmlElement;
  try {
    root = parseXml((await pkg.zip.readText(part)) ?? "");
  } catch {
    return [];
  }
  const authors = descendants(root, "author").map((el) => textOf(el).trim());
  const notes: SheetNote[] = [];
  for (const comment of descendants(root, "comment")) {
    const ref = comment.attrs.ref ?? "";
    const textEl = child(comment, "text");
    if (!textEl) continue;
    const rawAuthor = authors[Number(comment.attrs.authorId ?? -1)] ?? "";
    if (skipThreadedPlaceholders && rawAuthor.startsWith("tc=")) continue;
    const author = rawAuthor && !rawAuthor.startsWith("tc=") ? rawAuthor : null;
    const body = stripAuthorPrefix(descendants(textEl, "t").map(textOf).join("").trim(), author);
    if (!body) continue;
    notes.push({ ref, author, text: body });
  }
  return notes;
}

async function readPersons(pkg: OfficePackage): Promise<Map<string, string>> {
  const people = new Map<string, string>();
  const part = "xl/persons/person.xml";
  if (!pkg.zip.has(part)) return people;
  try {
    const root = parseXml((await pkg.zip.readText(part)) ?? "");
    for (const person of descendants(root, "person")) {
      const id = person.attrs.id;
      const name = person.attrs.displayName?.trim();
      if (id && name) people.set(id, name);
    }
  } catch {
    // Missing or unreadable person list leaves comment authors anonymous.
  }
  return people;
}

async function readThreadedNotes(
  pkg: OfficePackage,
  part: string,
  people: ReadonlyMap<string, string>,
): Promise<SheetNote[]> {
  if (!pkg.zip.has(part)) return [];
  let root: XmlElement;
  try {
    root = parseXml((await pkg.zip.readText(part)) ?? "");
  } catch {
    return [];
  }
  const notes: SheetNote[] = [];
  for (const comment of descendants(root, "threadedComment")) {
    const ref = comment.attrs.ref ?? "";
    const textEl = child(comment, "text");
    const body = textEl ? textOf(textEl).trim() : "";
    if (!body) continue;
    const author = people.get(comment.attrs.personId ?? "") ?? null;
    notes.push({ ref, author, text: body });
  }
  return notes;
}

function collectShapes(
  content: XmlElement,
  rels: Relationships,
  textBoxes: string[],
  chartParts: string[],
  readCharts: boolean,
): void {
  switch (local(content.name)) {
    case "sp": {
      if (content.attrs.textlink) break;
      const body = child(content, "txBody");
      if (!body) break;
      const joined = paragraphs(body).join("\n").trim();
      if (joined && SAYS.test(joined)) textBoxes.push(joined);
      break;
    }
    case "grpSp":
      for (const each of elements(content))
        collectShapes(each, rels, textBoxes, chartParts, readCharts);
      break;
    case "AlternateContent": {
      const choice = child(content, "Choice");
      if (choice) {
        for (const each of elements(choice))
          collectShapes(each, rels, textBoxes, chartParts, readCharts);
      }
      break;
    }
    case "graphicFrame": {
      if (!readCharts) break;
      for (const chart of descendants(content, "chart")) {
        const part = rels.get(chart.attrs["r:id"] ?? "")?.target;
        if (part) chartParts.push(part);
      }
      break;
    }
  }
}

async function readDrawingText(
  pkg: OfficePackage,
  part: string,
  readCharts: boolean,
): Promise<{ textBoxes: string[]; chartParts: string[] }> {
  const textBoxes: string[] = [];
  const chartParts: string[] = [];
  if (!pkg.zip.has(part)) return { textBoxes, chartParts };
  let root: XmlElement;
  try {
    root = parseXml((await pkg.zip.readText(part)) ?? "");
  } catch {
    return { textBoxes, chartParts };
  }
  const rels = readCharts ? await pkg.internalRelationships(part) : new Map();
  for (const anchor of elements(root)) {
    if (!/Anchor$/u.test(anchor.name)) continue;
    for (const content of elements(anchor)) {
      collectShapes(content, rels, textBoxes, chartParts, readCharts);
    }
  }
  return { textBoxes, chartParts };
}

/**
 * Reads each sheet's cell notes and text boxes, and chart text on chart-only sheets, in the same
 * `OfficePackage` pass. Chart-only sheets from which nothing can be taken are returned by name.
 */
export async function readWorkbookExtras(
  pkg: OfficePackage,
  sheets: readonly SheetExtraTarget[],
): Promise<{ extras: SheetExtra[]; chartSheetsNotRead: string[] }> {
  const extras: SheetExtra[] = [];
  const chartSheetsNotRead: string[] = [];
  let people: Map<string, string> | null = null;
  for (const { name, part, drawingId, isChartSheet } of sheets) {
    const rels = await pkg.internalRelationships(part);
    const notes: SheetNote[] = [];
    const threadedRels = [...rels.values()].filter(
      (rel) => rel.type.endsWith("/threadedComment") || rel.type.endsWith("/threadedComments"),
    );
    if (threadedRels.length > 0) {
      people ??= await readPersons(pkg);
      for (const rel of threadedRels)
        notes.push(...(await readThreadedNotes(pkg, rel.target, people)));
    }
    for (const rel of rels.values()) {
      if (rel.type.endsWith("/comments")) {
        notes.push(...(await readLegacyNotes(pkg, rel.target, threadedRels.length > 0)));
      }
    }
    const drawingRel = drawingId
      ? rels.get(drawingId)
      : [...rels.values()].find((rel) => rel.type.endsWith("/drawing"));
    const { textBoxes, chartParts } = drawingRel
      ? await readDrawingText(pkg, drawingRel.target, isChartSheet)
      : { textBoxes: [], chartParts: [] };
    let chartText: string | undefined;
    if (isChartSheet && chartParts.length > 0) {
      const parts: string[] = [];
      for (const chartPart of chartParts) {
        try {
          const xml = await pkg.zip.readText(chartPart);
          const text = xml ? readChartText(xml).trim() : "";
          if (text) parts.push(text);
        } catch {
          // Unreadable chart part leaves this chart sheet with no extracted text.
        }
      }
      if (parts.length > 0) chartText = parts.join("\n\n");
    }
    if (textBoxes.length > 0 || notes.length > 0 || chartText) {
      extras.push({ sheet: name, textBoxes, notes, ...(chartText && { chartText }) });
    } else if (isChartSheet) {
      chartSheetsNotRead.push(name);
    }
  }
  return { extras, chartSheetsNotRead };
}

/**
 * Turns sheet extras (text boxes, cell notes, and chartsheet text) into `section` Units placed
 * after all `rows` Units, so existing `rows` Unit numbers and table/formula readers stay intact.
 */
export function sheetExtraUnits(
  extras: readonly SheetExtra[],
  firstUnit: number,
  sheets: readonly Sheet[] = [],
): TextUnit[] {
  const sheetByName = new Map(sheets.map((sheet) => [sheet.name, sheet]));
  const units: TextUnit[] = [];
  for (const extra of extras) {
    const builder = new UnitBuilder();
    if (extra.chartText) builder.add(extra.chartText, "chart1");
    for (const [index, box] of extra.textBoxes.entries()) builder.add(box, `box${index + 1}`);
    const comments: UnitComment[] = [];
    const sheet = extra.notes.length > 0 ? sheetByName.get(extra.sheet) : undefined;
    const contextOf = sheet ? cellContextReader(sheet) : undefined;
    extra.notes.forEach((note, index) => {
      const target = `comment${index + 1}`;
      builder.add(note.text, target, "\n\n");
      const cell = note.ref.replace(/\$/g, "").trim().toUpperCase();
      const cellLabel = cell && contextOf ? contextOf(cell) : undefined;
      comments.push({
        target,
        author: note.author,
        ...(cell && { cell }),
        ...(cellLabel && { cellLabel }),
      });
    });
    if (builder.empty) continue;
    units.push({
      page: firstUnit + units.length,
      kind: "section",
      label: {
        path: [extra.sheet],
        sheet: extra.sheet,
        ...(comments.length > 0 ? { comments } : {}),
      },
      text: builder.text,
      anchors: builder.anchors,
    });
  }
  return units;
}

/** Reads workbook extras for non-skipped sheets when indexing (never during layout or single-sheet reads). */
export async function readExtrasForSheets(
  pkg: OfficePackage,
  sheets: readonly { name: string }[],
  parts: readonly (string | undefined)[],
  drawingIds: readonly (string | undefined)[],
  chartSheetFlags: readonly boolean[],
  sheetsNotRead: readonly string[],
): Promise<{ extras?: SheetExtra[]; chartSheetsNotRead?: string[] }> {
  const skipped = new Set(sheetsNotRead);
  const targets = sheets.flatMap((sheet, index) => {
    const part = parts[index];
    return part && !skipped.has(sheet.name)
      ? [
          {
            name: sheet.name,
            part,
            drawingId: drawingIds[index],
            isChartSheet: chartSheetFlags[index] === true,
          },
        ]
      : [];
  });
  const { extras, chartSheetsNotRead } = await readWorkbookExtras(pkg, targets);
  return {
    ...(extras.length > 0 && { extras }),
    ...(chartSheetsNotRead.length > 0 && { chartSheetsNotRead }),
  };
}

/** Appends extra Units and records unworked formula counts on `workbook` after `putWorkedValues`. */
export function finishWorkbookExtras(
  units: TextUnit[],
  workbook: { sheets: readonly Sheet[]; extras?: SheetExtra[]; notWorkedFormulas?: number },
): void {
  const notWorked = units.reduce((sum, unit) => sum + (unit.label?.notWorked?.length ?? 0), 0);
  if (notWorked > 0) workbook.notWorkedFormulas = notWorked;
  const extraUnits = sheetExtraUnits(workbook.extras ?? [], units.length + 1, workbook.sheets);
  if (extraUnits.length > 0) units.push(...extraUnits);
}
